// The non-form enquiry queue's data layer (withers-ventures-home #251 CH-22),
// end to end against the stand-in Supabase.
//
//   * loadNewCandidates reads only status='new' rows, oldest first, and
//     surfaces a read error instead of a half-list.
//   * dismissCandidate marks a 'new' row 'dismissed', is a guarded no-op on a
//     blessed/dismissed/absent row, and surfaces a write error.
//   * removeCandidate drops one row from the optimistic list, and
//     restoreCandidate puts it back in queue order after a failed Dismiss.

import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fakeClient, makeFakeDb, type FakeDb } from "./support/fakeSupabase";
import {
  dismissCandidate,
  loadNewCandidates,
  removeCandidate,
  restoreCandidate,
  type NonFormCandidate,
} from "@/lib/nonFormCandidates";

function client(db: FakeDb): SupabaseClient {
  return fakeClient(db, () => ({ id: "u1", email: "mgr@example.com" })) as unknown as SupabaseClient;
}

function seed(): FakeDb {
  const db = makeFakeDb();
  db.tables.non_form_candidates = [
    {
      id: 1,
      thread_id: "t-new-late",
      sender: "late@corp.test",
      subject: "Party in May",
      snippet: "Hi, do you cater...",
      message_id: "m1",
      first_seen_at: "2026-12-02T10:00:00",
      classifier_verdict: null,
      status: "new",
    },
    {
      id: 2,
      thread_id: "t-new-early",
      sender: "early@corp.test",
      subject: "Office social",
      snippet: "We'd love ice cream",
      message_id: "m2",
      first_seen_at: "2026-12-01T09:00:00",
      classifier_verdict: null,
      status: "new",
    },
    {
      id: 3,
      thread_id: "t-blessed",
      sender: "done@corp.test",
      subject: "Already a deal",
      snippet: null,
      message_id: "m3",
      first_seen_at: "2026-11-30T08:00:00",
      classifier_verdict: "enquiry",
      status: "blessed",
    },
    {
      id: 4,
      thread_id: "t-dismissed",
      sender: "noreply@bulk.test",
      subject: "Newsletter",
      snippet: null,
      message_id: "m4",
      first_seen_at: "2026-11-29T07:00:00",
      classifier_verdict: "not_enquiry",
      status: "dismissed",
    },
  ];
  return db;
}

describe("loadNewCandidates", () => {
  it("returns only 'new' rows, oldest first", async () => {
    const { candidates, error } = await loadNewCandidates(client(seed()));
    expect(error).toBeNull();
    expect(candidates.map((c) => c.id)).toEqual([2, 1]);
    expect(candidates.every((c) => c.status === "new")).toBe(true);
  });

  it("surfaces a read error with no rows", async () => {
    const db = seed();
    db.failReads.non_form_candidates = "boom";
    const { candidates, error } = await loadNewCandidates(client(db));
    expect(error).toBe("boom");
    expect(candidates).toEqual([]);
  });

  it("is empty, not an error, when nothing is waiting", async () => {
    const db = makeFakeDb();
    db.tables.non_form_candidates = [];
    const { candidates, error } = await loadNewCandidates(client(db));
    expect(error).toBeNull();
    expect(candidates).toEqual([]);
  });
});

describe("dismissCandidate", () => {
  it("moves a 'new' row to 'dismissed' and reports the change", async () => {
    const db = seed();
    const result = await dismissCandidate(client(db), 1);
    expect(result).toEqual({ ok: true, changed: true, error: null });
    const row = db.tables.non_form_candidates.find((r) => r.id === 1);
    expect(row?.status).toBe("dismissed");
  });

  it("is a no-op on a blessed row (never overwrites a bless)", async () => {
    const db = seed();
    const result = await dismissCandidate(client(db), 3);
    expect(result).toEqual({ ok: true, changed: false, error: null });
    expect(db.tables.non_form_candidates.find((r) => r.id === 3)?.status).toBe(
      "blessed",
    );
  });

  it("is a no-op on an absent row", async () => {
    const db = seed();
    const result = await dismissCandidate(client(db), 999);
    expect(result).toEqual({ ok: true, changed: false, error: null });
  });

  it("surfaces a write error", async () => {
    const db = seed();
    db.failWrites.non_form_candidates = "nope";
    const result = await dismissCandidate(client(db), 1);
    expect(result).toEqual({ ok: false, changed: false, error: "nope" });
    expect(db.tables.non_form_candidates.find((r) => r.id === 1)?.status).toBe(
      "new",
    );
  });
});

describe("removeCandidate", () => {
  const list: NonFormCandidate[] = [
    { id: 1 } as NonFormCandidate,
    { id: 2 } as NonFormCandidate,
  ];

  it("drops the named row and keeps the rest", () => {
    expect(removeCandidate(list, 1).map((c) => c.id)).toEqual([2]);
  });

  it("leaves the list alone when the id is not present", () => {
    expect(removeCandidate(list, 99).map((c) => c.id)).toEqual([1, 2]);
  });
});

describe("restoreCandidate", () => {
  const at = (id: number, first_seen_at: string) =>
    ({ id, first_seen_at }) as NonFormCandidate;

  it("puts a rolled-back row back in its oldest-first place", () => {
    const list = [at(1, "2026-12-01T09:00:00"), at(3, "2026-12-03T09:00:00")];
    expect(
      restoreCandidate(list, at(2, "2026-12-02T09:00:00")).map((c) => c.id),
    ).toEqual([1, 2, 3]);
  });

  it("puts back the oldest row at the top and the newest at the bottom", () => {
    const list = [at(2, "2026-12-02T09:00:00")];
    expect(
      restoreCandidate(list, at(1, "2026-12-01T09:00:00")).map((c) => c.id),
    ).toEqual([1, 2]);
    expect(
      restoreCandidate(list, at(3, "2026-12-03T09:00:00")).map((c) => c.id),
    ).toEqual([2, 3]);
  });

  it("restores into an emptied queue", () => {
    expect(
      restoreCandidate([], at(5, "2026-12-05T09:00:00")).map((c) => c.id),
    ).toEqual([5]);
  });
});
