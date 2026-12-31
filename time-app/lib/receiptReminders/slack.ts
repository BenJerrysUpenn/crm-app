// The Slack calls the receipt reminders make, with the "Receipts" app's bot
// token (Vault slack_receipts_bot_token). Scopes: chat:write (post),
// channels:history (read the threads), files:read (open a photo posted in one),
// users:read and users:read.email (match staff to Slack users).
//
// The posting and reading calls are the cake order client's; this adds files.

import { SlackUnreachable, slackClient, type SlackMessage } from "../cakeOrders/slack";

export type SlackFile = { id: string; name?: string; mimetype?: string; size?: number; mode?: string; url_private_download?: string };
export type ThreadMessage = SlackMessage & { files?: SlackFile[] };

/** Under Gmail's 25 MB, base64 included. */
export const MAX_FILE_BYTES = 17 * 1024 * 1024;

/** The bytes, or that this file can never be sent on (deleted, too big, not a photo or PDF). */
export type Download = { ok: true; bytes: Uint8Array } | { ok: false };

export function receiptSlack(token: string) {
  return {
    ...slackClient(token),

    /** Throws when Slack did not hand the file over but might next time. */
    async download(file: SlackFile): Promise<Download> {
      const type = file.mimetype ?? "";
      if (!file.url_private_download || !(type.startsWith("image/") || type === "application/pdf")) return { ok: false };
      if ((file.size ?? 0) > MAX_FILE_BYTES) return { ok: false };
      let res: Response;
      try {
        res = await fetch(file.url_private_download, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
          signal: AbortSignal.timeout(30_000),
        });
      } catch (e) {
        throw new SlackUnreachable(`file ${file.id}: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (res.status === 404 || res.status === 410) return { ok: false };
      // Without files:read Slack answers 200 with its sign-in page.
      if (!res.ok || (res.headers.get("content-type") ?? "").startsWith("text/html"))
        throw new SlackUnreachable(`file ${file.id}: Slack would not hand it over (HTTP ${res.status}); check the files:read scope`);
      return { ok: true, bytes: new Uint8Array(await res.arrayBuffer()) };
    },
  };
}

export type ReceiptSlack = ReturnType<typeof receiptSlack>;
