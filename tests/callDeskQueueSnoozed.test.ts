// GET /api/call-desk/queue marks the prospects whose every deal in progress
// is snoozed (withers-ventures-home #777). The signed-in client is a stand-in:
// the view read returns two prospects, the two deal reads say one is asleep.

import { describe, expect, it, vi } from "vitest";

const reads: string[] = [];
const results: Record<string, { data: unknown; error: null }[]> = {
  call_desk_queue: [
    {
      data: [
        { prospect_id: 1, email: "asleep@x.org" },
        { prospect_id: 2, email: "awake@x.org" },
      ],
      error: null,
    },
  ],
  deals: [
    { data: [{ contact_email: "asleep@x.org" }], error: null },
    {
      data: [{ contact_email: "asleep@x.org", stage: "Open", snoozed_until: "2099-01-01" }],
      error: null,
    },
  ],
};

function chain(table: string) {
  reads.push(table);
  const result = results[table].shift();
  const c: Record<string, unknown> = {};
  for (const m of ["select", "eq", "gt", "not", "or"]) c[m] = () => c;
  c.then = (resolve: (v: unknown) => void) => resolve(result);
  return c;
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { email: "alina@example.org" } } }) },
    from: chain,
  }),
}));

const { GET } = await import("@/app/api/call-desk/queue/route");

describe("GET /api/call-desk/queue", () => {
  it("marks the snoozed prospect and leaves the other awake", async () => {
    const res = await GET();
    const body = (await res.json()) as { rows: { prospect_id: number; snoozed: boolean }[] };
    expect(body.rows.map((r) => [r.prospect_id, r.snoozed])).toEqual([
      [1, true],
      [2, false],
    ]);
    expect(reads).toEqual(["call_desk_queue", "deals", "deals"]);
  });
});
