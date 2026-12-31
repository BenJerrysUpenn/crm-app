import postgres from "postgres";
import type { CardPerson, ChargeRow, EventRow, EventForm, Person, ReceiptReminderStore, ReminderRow } from "../time-app/lib/receiptReminders/store";
import type { CrewShift } from "../time-app/lib/handPlacedCrew";
import type { OpenReceiptReminderStore } from "../time-app/lib/receiptReminders/cli";

// The direct-Postgres store for the receipt reminders (withers-ventures-home
// #994), used by scripts/receipt-reminders.ts on bj-box. It holds no rules: who
// is asked and when is time-app/lib/receiptReminders/plan.ts and run.ts.
//
// It reads deals, shifts, profiles, the reimbursements and the charges the
// daily bookkeeping pass publishes. It writes only migration 67's
// receipt_reminders and receipt_reminder_files, and receipt_charges.reminder_id.
//
// Every row comes back through to_json(), so a bigint is a number and a
// timestamptz an ISO string, as in lib/cakeOrdersPg.ts.

/** Events with a crew whose mileage counts: booked, done, or a marketing event. */
const EVENT_STAGES = ["Booked Unpaid", "Booked Paid", "Event Complete", "Closed Marketing Event"];

async function jsonRows<T>(query: Promise<{ row: T }[]>): Promise<T[]> {
  return (await query).map((r) => r.row);
}

export function pgReceiptReminderStore(sql: postgres.Sql): ReceiptReminderStore {
  return {
    async migrated() {
      const [{ ready }] = await sql<{ ready: boolean }[]>`select to_regclass('public.receipt_reminders') is not null as ready`;
      return ready;
    },

    open: () =>
      jsonRows<ReminderRow>(sql`
        select to_json(r) as row from (
          select id, kind, subject_key, event_date, deal_ids, label, profile_ids, slack_user_ids, channel_id,
                 post_ts, claimed_at, posted_at, followup_outcome, replied_at
          from public.receipt_reminders where closed_at is null order by id
        ) r`),

    events: (from, to) =>
      jsonRows<EventRow>(sql`
        select to_json(e) as row from (
          select id as deal_id, event_date, event_start_time as start_time, event_end_time as end_time,
                 coalesce(nullif(btrim(company), ''), nullif(btrim(venue_name), '')) as name
          from public.deals
          where event_date >= ${from} and event_date <= ${to}
            and stage = any(${sql.array(EVENT_STAGES)}::text[]) and archived = 0
          order by id
        ) e`),

    carShifts: (fromIso, toIso) =>
      jsonRows<CrewShift>(sql`
        select to_json(s) as row from (
          select s.employee_id, s.starts_at, s.ends_at, s.position, s.published, s.deal_id
          from public.shifts s join public.profiles p on p.id = s.employee_id
          where s.starts_at >= ${fromIso}::timestamptz and s.starts_at < ${toIso}::timestamptz
            and p.has_car and p.active
          order by s.id
        ) s`),

    async forms(dealIds) {
      if (dealIds.length === 0) return [];
      const ids = sql.array(dealIds.map(String));
      return jsonRows<EventForm>(sql`
        select to_json(f) as row from (
          select deal_id, profile_id from public.travel_reimbursements where deal_id = any(${ids}::bigint[])
          union
          select deal_id, profile_id from public.lyft_ride_reports where deal_id = any(${ids}::bigint[])
        ) f`);
    },

    async asked(subjectKeys) {
      if (subjectKeys.length === 0) return [];
      const got = await sql<{ subject_key: string }[]>`
        select subject_key from public.receipt_reminders where subject_key = any(${sql.array(subjectKeys)}::text[])`;
      return got.map((r) => r.subject_key);
    },

    async chargesOf(reminderIds) {
      if (reminderIds.length === 0) return [];
      return jsonRows<ChargeRow>(sql`
        select to_json(c) as row from (
          select charge_key, card4, charged_on, merchant, amount_cents, resolved_at, reminder_id
          from public.receipt_charges where reminder_id = any(${sql.array(reminderIds.map(String))}::bigint[])
          order by charged_on, charge_key
        ) c`);
    },

    newCharges: (since) =>
      jsonRows<ChargeRow>(sql`
        select to_json(c) as row from (
          select charge_key, card4, charged_on, merchant, amount_cents, resolved_at, reminder_id
          from public.receipt_charges
          where resolved_at is null and reminder_id is null and charged_on >= ${since}::date
          order by charged_on, charge_key
        ) c`),

    cardPeople: () =>
      jsonRows<CardPerson>(sql`
        select to_json(p) as row from (
          select id, company_card4, role = 'manager' and active as manager
          from public.profiles
          where company_card4 is not null or (role = 'manager' and active)
          order by created_at, id
        ) p`),

    async people(ids) {
      if (ids.length === 0) return [];
      return jsonRows<Person>(sql`
        select to_json(p) as row from (
          select p.id, p.full_name, p.preferred_name, u.email
          from public.profiles p left join auth.users u on u.id = p.id
          where p.id = any(${sql.array(ids)}::uuid[])
        ) p`);
    },

    async claim(row, chargeKeys) {
      const raced = new Error("raced");
      try {
        return await sql.begin(async (tx) => {
          const got = await tx<{ id: string }[]>`
            insert into public.receipt_reminders
              (kind, subject_key, event_date, deal_ids, label, profile_ids, slack_user_ids, channel_id)
            values (${row.kind}, ${row.subject_key}, ${row.event_date}::date, ${tx.array(row.deal_ids.map(String))}::bigint[],
                    ${row.label}, ${tx.array(row.profile_ids)}::uuid[], ${tx.array(row.slack_user_ids)}::text[], ${row.channel_id})
            on conflict (subject_key) do nothing
            returning id::text`;
          if (got.length === 0) return null;
          if (chargeKeys.length > 0) {
            const tied = await tx`
              update public.receipt_charges set reminder_id = ${got[0].id}::bigint
              where charge_key = any(${tx.array(chargeKeys)}::text[]) and reminder_id is null and resolved_at is null
              returning charge_key`;
            if (tied.length !== chargeKeys.length) throw raced; // rolls the reminder back
          }
          return Number(got[0].id);
        });
      } catch (e) {
        if (e === raced) return null;
        throw e;
      }
    },

    async markPosted(id, posted) {
      await sql`update public.receipt_reminders set post_ts = ${posted.post_ts}, posted_at = ${posted.posted_at}::timestamptz where id = ${id}`;
    },

    async drop(id) {
      await sql`delete from public.receipt_reminders where id = ${id}`;
    },

    async claimFollowup(id, outcome, at) {
      const got = await sql`
        update public.receipt_reminders set followup_outcome = ${outcome}, followup_at = ${at}::timestamptz
        where id = ${id} and followup_outcome is null
        returning id`;
      return got.length === 1;
    },

    async settleFollowup(id, patch) {
      await sql`
        update public.receipt_reminders
        set followup_outcome = ${patch.followup_outcome}, followup_ts = ${patch.followup_ts ?? null}
        where id = ${id}`;
    },

    async recordReply(id, reply) {
      await sql`
        update public.receipt_reminders
        set replied_at = ${reply.replied_at}::timestamptz, reply_by = ${reply.reply_by}, reply_text = ${reply.reply_text}
        where id = ${id}`;
    },

    async close(id, how, at) {
      await sql`
        update public.receipt_reminders set closed_at = ${at}::timestamptz, closed_how = ${how}
        where id = ${id} and closed_at is null`;
    },

    async files(reminderIds) {
      if (reminderIds.length === 0) return [];
      const got = await sql<{ slack_file_id: string }[]>`
        select slack_file_id from public.receipt_reminder_files where reminder_id = any(${sql.array(reminderIds.map(String))}::bigint[])`;
      return got.map((r) => r.slack_file_id);
    },

    async claimFile(fileId, reminderId) {
      const got = await sql`
        insert into public.receipt_reminder_files (slack_file_id, reminder_id) values (${fileId}, ${reminderId})
        on conflict (slack_file_id) do nothing
        returning slack_file_id`;
      return got.length === 1;
    },

    async settleFile(fileId, outcome) {
      await sql`update public.receipt_reminder_files set outcome = ${outcome} where slack_file_id = ${fileId}`;
    },

    async dropFile(fileId) {
      await sql`delete from public.receipt_reminder_files where slack_file_id = ${fileId}`;
    },
  };
}

// One connection from a DSN, always closed. prepare: false because the Supabase
// transaction pooler (port 6543) does not support prepared statements.
export const withPgReceiptReminderStore: OpenReceiptReminderStore = async (dsn, fn) => {
  const sql = postgres(dsn, { prepare: false, max: 1, connect_timeout: 15, onnotice: () => {} });
  try {
    return await fn(pgReceiptReminderStore(sql), {
      async secret(name) {
        const got = await sql<{ value: string | null }[]>`
          select decrypted_secret as value from vault.decrypted_secrets where name = ${name} limit 1`;
        return got[0]?.value?.trim() || null;
      },
    });
  } finally {
    await sql.end({ timeout: 5 });
  }
};
