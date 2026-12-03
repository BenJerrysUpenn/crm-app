// GET /api/call-desk/queue marks the prospects whose every deal in progress
// is snoozed (withers-ventures-home #777). The signed-in client is the
// in-memory supabase fake (tests/support/fakeSupabase.ts): the view holds two
// prospects, the deals table says one of them is asleep.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeClient, makeFakeDb, type FakeDb } from "./support/fakeSupabase";

let db: FakeDb;

vi.mock("@/lib/supabase/server", () => ({
  createClient: () => fakeClient(db, () => ({ id: "u1", email: "caller@example.org" })),
}));

const { GET } = await import("@/app/api/call-desk/queue/route");

// A wake date far enough out to be asleep whatever day the suite runs.
const FAR = "2099-01-01";

beforeEach(() => {
  db = makeFakeDb();
  db.tables.call_desk_queue = [
    { prospect_id: 1, email: "asleep@x.org" },
    { prospect_id: 2, email: "awake@x.org" },
  ];
  db.tables.deals = [
    { id: 10, contact_email: "asleep@x.org", stage: "Open", snoozed_until: FAR, archived: 0 },
    { id: 11, contact_email: "awake@x.org", stage: "Open", snoozed_until: FAR, archived: 0 },
    { id: 12, contact_email: "awake@x.org", stage: "Sent Quote", snoozed_until: null, archived: 0 },
  ];
});

async function rows() {
  const res = await GET();
  const body = (await res.json()) as { rows: { prospect_id: number; snoozed: boolean }[] };
  return body.rows.map((r) => [r.prospect_id, r.snoozed]);
}

describe("GET /api/call-desk/queue", () => {
  it("marks the prospect whose every deal in progress is snoozed, not one with another deal in progress", async () => {
    expect(await rows()).toEqual([
      [1, true],
      [2, false],
    ]);
  });

  it("still answers the queue, nobody marked, when the deals read fails", async () => {
    db.failReads.deals = "boom";
    expect(await rows()).toEqual([
      [1, false],
      [2, false],
    ]);
  });
});
