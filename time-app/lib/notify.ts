// Notification fan-out: writes an in-app row and best-effort email + SMS.
// Email (Resend) and SMS (Twilio) are no-ops when their env vars are unset,
// so the app runs day one and you wire in keys later.
//
// Shift notices (shift_published, schedule_change) put only the in-app row
// out at save time (inAppOnly); their email and text go in the 8pm summary,
// which sends through sendOnChannels below (lib/shiftNotice.ts). Availability
// changes do the same for the schedulers: the bell at save time, the email at
// 8pm (lib/availabilityNotice.ts).
import { createAdminClient } from "@/lib/supabase/admin";
import { emailConfigured, sendEmail } from "@/lib/email";
import { MANAGER_ROLES } from "@/lib/roles";

type NotifyArgs = {
  userId: string;
  type: string;
  title: string;
  body?: string;
  email?: string | null;
  phone?: string | null;
  // Write the in-app row and send nothing by email or text.
  inAppOnly?: boolean;
};

// A person's notif_prefs: alert types and channels ("email", "sms"), each on
// unless set to false (opt-out model). schedule_gaps, read only by the repo
// root's lib/coverageReminder.ts, is opt-in instead.
export type NotifPrefs = Record<string, boolean>;

export function wants(prefs: NotifPrefs, key: string): boolean {
  return prefs[key] !== false;
}

// The outbound channels a send can go out on, and fail on.
type Channel = "email" | "sms";

// Twilio's account, token and sending number, or null when any is unset.
function twilioConfig(): { sid: string; token: string; from: string } | null {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const from = process.env.TWILIO_FROM_NUMBER;
  return sid && token && from ? { sid, token, from } : null;
}

async function sendSms(to: string, body: string) {
  const twilio = twilioConfig();
  if (!twilio) return false;
  const { sid, token, from } = twilio;
  try {
    const res = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`,
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ To: to, From: from, Body: body }).toString(),
      },
    );
    return res.ok;
  } catch {
    return false;
  }
}

// Email and text one message, on the channels this person has left on.
export async function sendOnChannels(args: {
  prefs: NotifPrefs;
  title: string;
  body?: string;
  email?: string | null;
  phone?: string | null;
}): Promise<{ sent_email: boolean; sent_sms: boolean; failed: Channel[] }> {
  const { prefs, title, body, email, phone } = args;
  const text = body ? `${title}\n\n${body}` : title;
  // The address each channel is meant to reach: null when the person has no
  // address on it or has switched it off.
  const toEmail = email && wants(prefs, "email") ? email : null;
  const toPhone = phone && wants(prefs, "sms") ? phone : null;
  const sent_email = toEmail ? await sendEmail(toEmail, title, text) : false;
  const sent_sms = toPhone ? await sendSms(toPhone, text) : false;
  // A channel "failed" when a send was attempted on a configured provider and
  // it was refused or errored. A channel that is unconfigured, switched off by
  // the person, or has no address is not a failure: nothing was meant to go.
  const failed: Channel[] = [];
  if (toEmail && emailConfigured() && !sent_email) failed.push("email");
  if (toPhone && twilioConfig() && !sent_sms) failed.push("sms");
  return { sent_email, sent_sms, failed };
}

export async function notify(args: NotifyArgs) {
  const { userId, type, title, body, email, phone, inAppOnly } = args;

  const supabase = createAdminClient();

  // Respect the recipient's preferences. Absent key = on (opt-out model).
  let prefs: NotifPrefs = {};
  try {
    const { data } = await supabase
      .from("profiles")
      .select("notif_prefs")
      .eq("id", userId)
      .single();
    prefs = (data?.notif_prefs as NotifPrefs) ?? {};
  } catch {
    prefs = {};
  }
  // If this alert type is switched off, send nothing at all.
  if (!wants(prefs, type)) {
    return { sent_email: false, sent_sms: false, failed: [] as Channel[], skipped: true };
  }

  // Dedupe: skip if an identical alert reached this person in the last 90s
  // (guards against double-submits / double code paths firing the same event).
  try {
    const { data: dup } = await supabase
      .from("notifications")
      .select("id")
      .eq("user_id", userId)
      .eq("type", type)
      .eq("title", title)
      .eq("body", body ?? null)
      .gte("created_at", new Date(Date.now() - 90_000).toISOString())
      .limit(1)
      .maybeSingle();
    if (dup) return { sent_email: false, sent_sms: false, failed: [] as Channel[], deduped: true };
  } catch {
    // ignore dedupe failures and proceed
  }

  const { sent_email, sent_sms, failed } = inAppOnly
    ? { sent_email: false, sent_sms: false, failed: [] as Channel[] }
    : await sendOnChannels({ prefs, title, body, email, phone });

  await supabase.from("notifications").insert({
    user_id: userId,
    type,
    title,
    body: body ?? null,
    sent_email,
    sent_sms,
  });

  return { sent_email, sent_sms, failed };
}

// Notify every manager and owner, on or off the roster (respecting each one's preferences).
export async function notifyManagers(args: { type: string; title: string; body?: string }) {
  const supabase = createAdminClient();
  const { data: managers } = await supabase
    .from("profiles")
    .select("id, phone")
    .in("role", MANAGER_ROLES);
  for (const m of managers ?? []) {
    const email = await emailForUser(m.id);
    await notify({
      userId: m.id,
      type: args.type,
      title: args.title,
      body: args.body,
      phone: m.phone ?? null,
      email,
    }).catch(() => {});
  }
}

// Look up a user's email from auth.users (requires service role key).
export async function emailForUser(userId: string): Promise<string | null> {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
  try {
    const supabase = createAdminClient();
    const { data } = await supabase.auth.admin.getUserById(userId);
    return data.user?.email ?? null;
  } catch {
    return null;
  }
}
