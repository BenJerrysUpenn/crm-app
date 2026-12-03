// The pipeline board reads only its open columns (lib/boardDeals.ts): a
// column's deals arrive when it opens, switching back to the window re-reads
// the open columns, and the "N hidden" figure is a count, not rows. Archived
// deals are never read. Supabase Free plan egress, withers-ventures-home
// docs/system-bom.md "Plan limits".

import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  countOpenDeals,
  loadStageDeals,
  replaceStageDeals,
  stagesToLoad,
  stillOpen,
} from "@/lib/boardDeals";
import type { Stage } from "@/lib/stages";
import type { Deal } from "@/lib/types";
import { fakeClient, makeFakeDb, type FakeDb } from "./support/fakeSupabase";

const deal = (id: number, stage: string, event_date: string, archived = 0) =>
  ({ id, stage, event_date, archived }) as unknown as Deal;

function seeded(): FakeDb {
  const db = makeFakeDb();
  db.tables.deals = [
    deal(1, "Open", "2026-12-10"),
    deal(2, "Booked Paid", "2026-12-04"),
    deal(3, "Closed Lost", "2026-11-01"),
    deal(4, "Event Complete", "2026-10-01"),
    deal(5, "Open", "2026-12-01", 1),
  ] as never;
  return db;
}
const client = (db: FakeDb) => fakeClient(db, () => null) as unknown as SupabaseClient;
const ids = (deals: Deal[]) => deals.map((d) => d.id);

describe("loadStageDeals", () => {
  it("reads only the open deals of the stages asked for, by event date", async () => {
    const got = await loadStageDeals(client(seeded()), ["Open", "Booked Paid"]);
    expect(got.error).toBeNull();
    expect(ids(got.deals)).toEqual([2, 1]);
  });

  it("reads nothing for no stages", async () => {
    const db = seeded();
    db.failReads.deals = "would have read";
    expect(await loadStageDeals(client(db), [])).toEqual({ deals: [], error: null });
  });

  it("hands back the read's error and no deals", async () => {
    const db = seeded();
    db.failReads.deals = "network down";
    expect(await loadStageDeals(client(db), ["Open"])).toEqual({ deals: [], error: "network down" });
  });
});

describe("countOpenDeals", () => {
  it("counts the open deals in every column", async () => {
    expect(await countOpenDeals(client(seeded()))).toBe(4);
  });

  it("is null when the count fails", async () => {
    const db = seeded();
    db.failReads.deals = "network down";
    expect(await countOpenDeals(client(db))).toBeNull();
  });
});

describe("replaceStageDeals", () => {
  const prev = [deal(1, "Open", "a"), deal(2, "Booked Paid", "b"), deal(3, "Closed Lost", "c")];

  it("replaces the re-read stages and keeps the rest", () => {
    const fresh = [deal(1, "Open", "a2"), deal(6, "Open", "f")];
    const next = replaceStageDeals(prev, ["Open"], fresh);
    expect(ids(next)).toEqual([2, 3, 1, 6]);
    expect(next.find((d) => d.id === 1)?.event_date).toBe("a2");
  });

  it("drops a deal that left a re-read stage", () => {
    // Deal 2 left Booked Paid elsewhere; Booked Paid is re-read and no longer has it.
    const next = replaceStageDeals(prev, ["Open", "Booked Paid"], [deal(1, "Open", "a")]);
    expect(ids(next)).toEqual([3, 1]);
  });

  it("holds a deal that arrived in a re-read stage once, in its new stage", () => {
    // Deal 2 moved Booked Paid -> Closed Lost elsewhere; Closed Lost is re-read.
    const arrived = replaceStageDeals(prev, ["Closed Lost"], [deal(2, "Closed Lost", "b"), deal(3, "Closed Lost", "c")]);
    expect(ids(arrived)).toEqual([1, 2, 3]);
    expect(arrived.find((d) => d.id === 2)?.stage).toBe("Closed Lost");
  });
});

describe("stagesToLoad", () => {
  const loaded = new Set<Stage>(["Open", "Booked Paid"]);

  it("loads the open columns the board does not hold yet", () => {
    expect(stagesToLoad(["Open", "Closed Lost", "Booked Paid", "Event Complete"], loaded).load).toEqual([
      "Closed Lost",
      "Event Complete",
    ]);
    expect(stagesToLoad(["Open"], loaded).load).toEqual([]);
  });

  it("keeps the loaded columns still open and forgets a closed one", () => {
    // Booked Paid was closed: it is no longer held, so reopening it reads it fresh.
    expect([...stagesToLoad(["Open", "Closed Lost"], loaded).kept]).toEqual(["Open"]);
  });
});

describe("stillOpen", () => {
  it("keeps only the read's columns that are still open", () => {
    // Closed Lost was closed while its read was in flight.
    expect(stillOpen(["Closed Lost", "Event Complete"], ["Open", "Event Complete"])).toEqual([
      "Event Complete",
    ]);
    expect(stillOpen(["Open"], [])).toEqual([]);
  });
});
