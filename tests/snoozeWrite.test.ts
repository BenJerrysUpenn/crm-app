// The board's two snooze writes call Catering-Manager migration 032's RPCs,
// which check the rules (Open only, wake date after today) and write the
// deal's history in the same transaction. These tests pin the call shape and the error path.

import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { snoozeDeal, wakeDeal } from "@/lib/snoozeWrite";

function rpcStub(result: { data: unknown; error: { message: string } | null }) {
  const calls: { fn: string; args: unknown }[] = [];
  const client = {
    rpc: (fn: string, args: unknown) => {
      calls.push({ fn, args });
      return Promise.resolve(result);
    },
  } as unknown as SupabaseClient;
  return { client, calls };
}

describe("snoozeDeal", () => {
  it("calls snooze_deal and returns the row's snooze columns", async () => {
    const { client, calls } = rpcStub({
      data: [{ snoozed_until: "2026-12-15", snoozed_at: "2026-12-01T16:00:00+00:00" }],
      error: null,
    });
    const out = await snoozeDeal(client, 42, "2026-12-15");
    expect(calls).toEqual([
      { fn: "snooze_deal", args: { p_deal_id: 42, p_wake_date: "2026-12-15" } },
    ]);
    expect(out).toEqual({
      snoozed_until: "2026-12-15",
      snoozed_at: "2026-12-01T16:00:00+00:00",
      error: null,
    });
  });

  it("passes the database's refusal through", async () => {
    const { client } = rpcStub({
      data: null,
      error: { message: "Only an Open deal can be snoozed" },
    });
    expect(await snoozeDeal(client, 42, "2026-12-15")).toEqual({
      snoozed_until: null,
      snoozed_at: null,
      error: "Only an Open deal can be snoozed",
    });
  });
});

describe("wakeDeal", () => {
  it("calls wake_deal and returns the cleared columns", async () => {
    const { client, calls } = rpcStub({
      data: [{ snoozed_until: null, snoozed_at: null }],
      error: null,
    });
    expect(await wakeDeal(client, 7)).toEqual({
      snoozed_until: null,
      snoozed_at: null,
      error: null,
    });
    expect(calls).toEqual([{ fn: "wake_deal", args: { p_deal_id: 7 } }]);
  });

  it("reads a single-object reply as well as a one-row set", async () => {
    const { client } = rpcStub({
      data: { snoozed_until: null, snoozed_at: null },
      error: null,
    });
    expect((await wakeDeal(client, 7)).error).toBeNull();
  });

  it("says so when the deal was not found", async () => {
    const { client } = rpcStub({ data: [], error: null });
    expect((await wakeDeal(client, 7)).error).toBe("Deal not found");
  });
});
