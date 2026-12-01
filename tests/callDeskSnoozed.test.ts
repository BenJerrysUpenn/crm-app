// The call desk and snoozed deals (withers-ventures-home #777): a prospect
// leaves the call queue only when every deal they have in progress is
// snoozed. A search still finds them, greyed.

import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import {
  loadSnoozedEmails,
  markSnoozed,
  queueRowShows,
  snoozedEmails,
  type InProgressDeal,
} from "@/lib/callDesk/snoozed";
import type { CallDeskRow } from "@/lib/callDesk/types";

const TODAY = "2026-12-01";

const d = (email: string, stage: string, snoozed_until: string | null = null): InProgressDeal => ({
  contact_email: email,
  stage,
  snoozed_until,
});

describe("snoozedEmails", () => {
  it("names a customer whose only deal in progress is snoozed", () => {
    expect(snoozedEmails([d("a@x.org", "Open", "2026-12-10")], TODAY)).toEqual(
      new Set(["a@x.org"]),
    );
  });

  it("keeps a customer with another deal in progress awake (two Spin events)", () => {
    expect(
      snoozedEmails(
        [d("spin@x.org", "Open", "2027-03-01"), d("spin@x.org", "Sent Quote")],
        TODAY,
      ),
    ).toEqual(new Set());
  });

  it("keeps a customer whose snooze has reached its wake date", () => {
    expect(snoozedEmails([d("a@x.org", "Open", TODAY)], TODAY)).toEqual(new Set());
  });

  it("matches emails whatever their case and padding", () => {
    expect(
      snoozedEmails(
        [d(" A@X.org", "Open", "2026-12-10"), d("a@x.org", "Open", "2026-12-20")],
        TODAY,
      ),
    ).toEqual(new Set(["a@x.org"]));
    expect(
      snoozedEmails([d("A@x.org", "Open", "2026-12-10"), d("a@x.org ", "Quote Review")], TODAY),
    ).toEqual(new Set());
  });

  it("ignores deals with no email", () => {
    expect(snoozedEmails([d("", "Open", "2026-12-10")], TODAY)).toEqual(new Set());
    expect(
      snoozedEmails([{ contact_email: null, stage: "Open", snoozed_until: "2026-12-10" }], TODAY),
    ).toEqual(new Set());
  });
});

const row = (prospect_id: number, email: string | null, name = "Synthetic") =>
  ({ prospect_id, email, name, company: null, phone: "2155550100" }) as CallDeskRow;

describe("markSnoozed", () => {
  it("marks the rows whose email is snoozed, by normalised email", () => {
    const out = markSnoozed([row(1, "A@x.org"), row(2, "b@x.org"), row(3, null)], new Set(["a@x.org"]));
    expect(out.map((r) => r.snoozed)).toEqual([true, false, false]);
  });
});

describe("queueRowShows", () => {
  it("hides a snoozed row with no search, shows it with one", () => {
    const r = { ...row(1, "a@x.org"), snoozed: true };
    expect(queueRowShows(r, "")).toBe(false);
    expect(queueRowShows(r, "  ")).toBe(false);
    expect(queueRowShows(r, "syn")).toBe(true);
  });

  it("always shows an awake row", () => {
    expect(queueRowShows(row(1, "a@x.org"), "")).toBe(true);
  });
});

// A stand-in for the two deal reads: records each filter call and answers
// from a canned result per read, in order.
function stub(results: { data: unknown; error: { message: string } | null }[]) {
  const calls: string[][] = [];
  let n = 0;
  const client = {
    from(table: string) {
      const log = [`from ${table}`];
      calls.push(log);
      const result = results[n++];
      const chain: Record<string, unknown> = {};
      for (const m of ["select", "eq", "gt", "not", "or"]) {
        chain[m] = (...args: unknown[]) => {
          log.push(`${m} ${args.map((a) => JSON.stringify(a)).join(" ")}`);
          return chain;
        };
      }
      chain.then = (resolve: (v: unknown) => void) => resolve(result);
      return chain;
    },
  } as unknown as SupabaseClient;
  return { client, calls };
}

describe("loadSnoozedEmails", () => {
  it("reads the snoozed Open deals, then every deal in progress for those emails", async () => {
    const { client, calls } = stub([
      { data: [{ contact_email: "a@x.org" }, { contact_email: "b@x.org" }], error: null },
      {
        data: [d("a@x.org", "Open", "2026-12-10"), d("b@x.org", "Open", "2026-12-10"), d("b@x.org", "Sent Quote")],
        error: null,
      },
    ]);
    expect(await loadSnoozedEmails(client, TODAY)).toEqual(new Set(["a@x.org"]));
    expect(calls[0]).toEqual([
      "from deals",
      'select "contact_email"',
      'eq "archived" 0',
      'eq "stage" "Open"',
      'gt "snoozed_until" "2026-12-01"',
    ]);
    expect(calls[1]).toEqual([
      "from deals",
      'select "contact_email, stage, snoozed_until"',
      'eq "archived" 0',
      'not "stage" "in" "(\\"Event Complete\\",\\"Closed Lost\\",\\"Closed Below Min\\",\\"Closed Marketing Event\\")"',
      'or "contact_email.ilike.\\"a@x.org\\",contact_email.ilike.\\"b@x.org\\""',
    ]);
  });

  it("reads once when nothing is snoozed", async () => {
    const { client, calls } = stub([{ data: [], error: null }]);
    expect(await loadSnoozedEmails(client, TODAY)).toEqual(new Set());
    expect(calls).toHaveLength(1);
  });

  it("names nobody when either read fails, so no one vanishes from the desk", async () => {
    const first = stub([{ data: null, error: { message: "boom" } }]);
    expect(await loadSnoozedEmails(first.client, TODAY)).toEqual(new Set());
    const second = stub([
      { data: [{ contact_email: "a@x.org" }], error: null },
      { data: null, error: { message: "boom" } },
    ]);
    expect(await loadSnoozedEmails(second.client, TODAY)).toEqual(new Set());
  });

  it("skips blank emails and an email with a double quote in it", async () => {
    const { client, calls } = stub([
      { data: [{ contact_email: " " }, { contact_email: 'odd"@x.org' }, { contact_email: null }], error: null },
    ]);
    expect(await loadSnoozedEmails(client, TODAY)).toEqual(new Set());
    expect(calls).toHaveLength(1);
  });
});
