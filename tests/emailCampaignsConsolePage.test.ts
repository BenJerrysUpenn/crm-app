// The /email-campaigns page's "What we sent by hand" panel, end to end: the
// loop's emails and the sales numbers read from the database, then drawn. Only
// the Supabase client factory (the database boundary) and Next's router hooks
// are replaced. Invented figures; crm-app is public.

import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({ tables: {} as Record<string, Record<string, unknown>[]> }));

/** A row with the selected columns only, as PostgREST answers: `name`, `alias:name` or `alias:name->>key`. */
function pick(row: Row, columns: string): Row {
  if (columns === "*") return row;
  return Object.fromEntries(
    columns.split(",").map((column) => {
      const [, alias, name, key] = /^\s*(?:(\w+):)?(\w+)(?:->>(\w+))?\s*$/.exec(column)!;
      return [alias ?? name, (key ? (row[name] as Row | undefined)?.[key] : row[name]) ?? null];
    }),
  );
}

function read(table: string) {
  let all: Row[] = h.tables[table] ?? [];
  let columns = "*";
  let [from, to] = [0, 999];
  const q: Record<string, unknown> = {
    select: (c: string) => ((columns = c), q),
    eq: (column: string, value: unknown) => ((all = all.filter((row) => row[column] === value)), q),
    in: (column: string, values: unknown[]) => ((all = all.filter((row) => values.includes(row[column]))), q),
    range: (a: number, b: number) => (([from, to] = [a, b]), q),
    then: (ok: (x: unknown) => unknown) => Promise.resolve({ data: all.slice(from, to + 1).map((row) => pick(row, columns)), count: all.length, error: null }).then(ok),
  };
  for (const call of ["order", "limit", "gte", "gt", "or", "like", "is"]) q[call] = () => q;
  return q;
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: "u1", email: "mgr@example.test" } } }) }, from: read }),
}));

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  usePathname: () => "/email-campaigns",
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  useSearchParams: () => new URLSearchParams("panel=history"),
}));

const { default: EmailCampaignsPage } = await import("@/app/email-campaigns/page");

const sent = (id: number, done_at: string, offer: string | null = null): Row => ({
  id,
  sequence_id: id,
  prospect_id: id,
  touch: 1,
  send_on: done_at.slice(0, 10),
  customer_type: "warm:past_booker",
  approach_id: "holiday_letter",
  subject: "Hi",
  body: "Hello",
  status: "sent",
  event_id: 900 + id,
  done_at,
  send_slot: "before_lunch",
  offer,
});

beforeEach(() => {
  // Tuesday 17 Nov 2026, 3pm in New York; the sales numbers are from 8am.
  vi.useFakeTimers({ now: new Date("2026-11-17T20:00:00Z"), toFake: ["Date"] });
  const lane = (name: string, count: number) => ({ lane: name, since_start: { sent: count, replied: 0, deals: 0, booked: 0 } });
  h.tables = {
    outreach_loop_runs: [{ week_start: "2026-11-16", created_at: "2026-11-16T04:15:00Z", memo: "First week.", decisions: {}, score: {}, digest_sent_at: null, limits: null, occasions: null }],
    outreach_loop_drafts: [
      sent(1, "2026-11-16T15:30:00Z"),
      sent(2, "2026-11-16T15:30:00Z", "holiday_gift_2026"),
      sent(3, "2026-11-16T15:30:00Z", "holiday_gift_2026"),
      sent(4, "2026-11-17T15:30:00Z"),
    ],
    metrics_snapshots: [
      {
        kind: "sales_lanes",
        period: "2026-11-17",
        built_at: "2026-11-17T13:05:00Z",
        payload: { schema: 1, as_of: "2026-11-17T13:00:00Z", period: "2026-11-17", since: "2026-08-01", lanes: [lane("warm", 801), lane("holiday gift", 502)], mailboxes: [], offers: [], alerts: [], sources: {} },
      },
    ],
  };
});

afterEach(() => {
  vi.useRealTimers();
});

describe("/email-campaigns, What we sent by hand", () => {
  it("shows each lane less the loop's own emails that the sales numbers had counted", async () => {
    const html = renderToStaticMarkup((await EmailCampaignsPage({ searchParams: {} })) as ReactElement);
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    // One loop email in the warm lane's 801 (the other went out after them), two in the gift's 502.
    expect([...text.matchAll(/([\d,]+) sent ·/g)].map((m) => m[1])).toEqual(["800", "500"]);
  });
});
