import type { OutgoingEmail } from "@/lib/coverageReminderCli";

// Send a plain-text email, with one attachment if given, through the Gmail API
// over HTTPS (bj-finance #709).
// DigitalOcean blocks SMTP, so the droplet sends this way. No library: a
// refresh-token exchange, then users/me/messages/send, the same two calls as
// bj-finance modules/gmail_api_send.py and Catering-Manager
// outreach/warm_sender.py.
//
// Credentials are the OUTREACH_GMAIL_* keys already in
// /etc/bj-finance/outreach.env on the droplet. The token's scope is
// gmail.send only.

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";
// Takes the message itself instead of JSON, up to 35 MB: a phone photo is too big for the other.
const UPLOAD_URL = "https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media";

function required(env: Record<string, string | undefined>, name: string): string {
  // Pasted tokens sometimes carry whitespace or a line break; Google rejects them.
  const value = (env[name] ?? "").replace(/\s+/g, "");
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

async function check(response: Response, what: string): Promise<unknown> {
  const text = await response.text();
  if (!response.ok) throw new Error(`Gmail ${what} failed: HTTP ${response.status} ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

type Attachment = { filename: string; mimetype: string; bytes: Uint8Array };

/** RFC 5322 message, body base64 so the en dash in a time range survives. */
function rawMessage(email: OutgoingEmail & { attachment?: Attachment }): Buffer {
  const headers = [
    ...(email.from ? [`From: ${email.from}`] : []),
    `To: ${email.to.join(", ")}`,
    `Subject: ${email.subject}`,
    "MIME-Version: 1.0",
  ];
  const text = [
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(email.body, "utf8").toString("base64"),
  ];
  const { attachment } = email;
  if (!attachment) return Buffer.from([...headers, ...text].join("\r\n"), "utf8");
  const boundary = "=_receipt_photo";
  const type = /^[\w.+-]+\/[\w.+-]+$/.test(attachment.mimetype) ? attachment.mimetype : "application/octet-stream";
  return Buffer.from(
    [
      ...headers,
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      "",
      `--${boundary}`,
      ...text,
      `--${boundary}`,
      `Content-Type: ${type}`,
      `Content-Disposition: attachment; filename="${attachment.filename.replace(/[^\w. -]/g, "_")}"`,
      "Content-Transfer-Encoding: base64",
      "",
      Buffer.from(attachment.bytes).toString("base64").replace(/.{76}/g, "$&\r\n"),
      `--${boundary}--`,
      "",
    ].join("\r\n"),
    "utf8",
  );
}

export function gmailApiSender(
  env: Record<string, string | undefined>,
  fetchFn: typeof fetch = fetch,
): (email: OutgoingEmail & { attachment?: Attachment }) => Promise<void> {
  return async (email) => {
    const form = new URLSearchParams({
      client_id: required(env, "OUTREACH_GMAIL_CLIENT_ID"),
      client_secret: required(env, "OUTREACH_GMAIL_CLIENT_SECRET"),
      refresh_token: required(env, "OUTREACH_GMAIL_REFRESH_TOKEN"),
      grant_type: "refresh_token",
    });
    const token = (await check(
      await fetchFn(TOKEN_URL, { method: "POST", body: form, signal: AbortSignal.timeout(30_000) }),
      "token exchange",
    )) as { access_token: string };

    const raw = rawMessage(email);
    const big = email.attachment !== undefined;
    await check(
      await fetchFn(big ? UPLOAD_URL : SEND_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${token.access_token}`, "Content-Type": big ? "message/rfc822" : "application/json" },
        body: big ? new Uint8Array(raw) : JSON.stringify({ raw: raw.toString("base64url") }),
        signal: AbortSignal.timeout(30_000),
      }),
      "send",
    );
  };
}
