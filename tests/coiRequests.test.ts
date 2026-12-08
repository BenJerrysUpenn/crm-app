// The COI popup's reads and writes on coi_requests (withers-ventures-home #795),
// run against the in-memory Supabase stand-in. Row security itself is the
// migration's job (supabase/crm/015_coi_requests_verify.sql); these pin what the
// popup asks for and how it reads each answer, including a database that does
// not have the table yet.

import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { CoiAnswers } from "@/lib/coi";
import {
  cancelCoiRequest,
  isCoiTableMissing,
  loadLatestCoiRequest,
  requestCoi,
} from "@/lib/coiRequests";
import { fakeClient, makeFakeDb, type FakeDb } from "./support/fakeSupabase";

const ANSWERS: CoiAnswers = {
  written_contract: true,
  holder_type: "Other",
  wording: ["Additional Insured"],
  job_description: null,
  custom_wording: null,
  holder_name: ["Fernbrook Gardens"],
  street: "400 Sample Mill Road Suite 210",
  city: "Fernbrook",
  state: "PA",
  zip: "18999",
};

function client(db: FakeDb): SupabaseClient {
  return fakeClient(db, () => ({ id: "u1", email: "staff@example.com" })) as unknown as SupabaseClient;
}

describe("isCoiTableMissing", () => {
  it("knows Postgres's and PostgREST's missing-table codes and nothing else", () => {
    expect(isCoiTableMissing(null)).toBe(false);
    expect(isCoiTableMissing({ code: "42P01", message: "x" })).toBe(true);
    expect(isCoiTableMissing({ code: "PGRST205", message: "x" })).toBe(true);
    expect(isCoiTableMissing({ code: "42501", message: "x" })).toBe(false);
    expect(isCoiTableMissing({ message: "x" })).toBe(false);
  });
});

describe("loadLatestCoiRequest", () => {
  it("reads the deal's newest request only", async () => {
    // Another deal's request is the newest in the table, so the read must
    // filter by deal as well as order by id.
    const db = makeFakeDb();
    db.tables.coi_requests = [
      { id: 1001, deal_id: 5, status: "failed" },
      { id: 1003, deal_id: 5, status: "pending" },
      { id: 1004, deal_id: 6, status: "pending" },
    ];
    const out = await loadLatestCoiRequest(client(db), 5);
    expect(out).toEqual({ state: "ready", latest: { id: 1003, deal_id: 5, status: "pending" } });
  });

  it("answers null when the deal has no request", async () => {
    expect(await loadLatestCoiRequest(client(makeFakeDb()), 5)).toEqual({ state: "ready", latest: null });
  });

  it("answers not_set_up before migration 015, and passes other errors on", async () => {
    const db = makeFakeDb();
    db.missingTables = ["coi_requests"];
    expect(await loadLatestCoiRequest(client(db), 5)).toEqual({ state: "not_set_up" });
    const db2 = makeFakeDb();
    db2.failReads.coi_requests = "permission denied";
    expect(await loadLatestCoiRequest(client(db2), 5)).toEqual({ state: "error", message: "permission denied" });
  });
});

describe("requestCoi", () => {
  it("inserts a pending row with the deal and the answers, nothing else", async () => {
    const db = makeFakeDb();
    expect(await requestCoi(client(db), 5, ANSWERS)).toEqual({ state: "done" });
    expect(db.tables.coi_requests).toEqual([
      { id: 1001, deal_id: 5, status: "pending", answers: ANSWERS },
    ]);
  });

  it("says a request is already in progress when the one-open-per-deal index refuses it", async () => {
    const db = makeFakeDb();
    db.failInsertCodes = { coi_requests: "23505" };
    expect(await requestCoi(client(db), 5, ANSWERS)).toEqual({
      state: "error",
      message: "This deal already has a request in progress. Cancel it first to send a new one.",
    });
  });

  it("answers not_set_up before migration 015, and passes other errors on", async () => {
    const db = makeFakeDb();
    db.missingTables = ["coi_requests"];
    expect(await requestCoi(client(db), 5, ANSWERS)).toEqual({ state: "not_set_up" });
    const db2 = makeFakeDb();
    db2.failWrites.coi_requests = "new row violates row-level security policy";
    expect(await requestCoi(client(db2), 5, ANSWERS)).toEqual({
      state: "error",
      message: "new row violates row-level security policy",
    });
  });
});

describe("cancelCoiRequest", () => {
  it("cancels a pending or waiting request, stamping updated_at", async () => {
    const db = makeFakeDb();
    db.tables.coi_requests = [
      { id: 1, deal_id: 5, status: "pending", updated_at: "old" },
      { id: 2, deal_id: 6, status: "waiting_certificate", updated_at: "old" },
    ];
    expect(await cancelCoiRequest(client(db), 1, "2026-12-08T16:00:00Z")).toEqual({ state: "done" });
    expect(await cancelCoiRequest(client(db), 2, "2026-12-08T16:01:00Z")).toEqual({ state: "done" });
    expect(db.tables.coi_requests).toEqual([
      { id: 1, deal_id: 5, status: "cancelled", updated_at: "2026-12-08T16:00:00Z" },
      { id: 2, deal_id: 6, status: "cancelled", updated_at: "2026-12-08T16:01:00Z" },
    ]);
  });

  it("leaves a request the Dell has moved on alone, and says so", async () => {
    const db = makeFakeDb();
    db.tables.coi_requests = [{ id: 1, deal_id: 5, status: "submitting", updated_at: "old" }];
    expect(await cancelCoiRequest(client(db), 1, "now")).toEqual({
      state: "error",
      message: "The request moved on before it could be cancelled. Its progress is shown below.",
    });
    expect(db.tables.coi_requests[0].status).toBe("submitting");
  });

  it("answers not_set_up before migration 015, and passes other errors on", async () => {
    const db = makeFakeDb();
    db.missingTables = ["coi_requests"];
    expect(await cancelCoiRequest(client(db), 1, "now")).toEqual({ state: "not_set_up" });
    const db2 = makeFakeDb();
    db2.failWrites.coi_requests = "boom";
    expect(await cancelCoiRequest(client(db2), 1, "now")).toEqual({ state: "error", message: "boom" });
  });
});
