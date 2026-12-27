// POST /api/enquiries/:id/dismiss (withers-ventures-home #251 CH-22), end to
// end against the stand-in Supabase: the auth gate, the id guard, and what the
// route does to `non_form_candidates`. Only the two Supabase client factories
// (the database boundary) are replaced; the route's own data layer is real.
//
// The signed-in session and the service-role admin client are given separate
// stand-in databases, so a test can tell which one the write reached: the table
// has no RLS policy, and the route must write through the admin client.

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeDb } from "./support/fakeSupabase";

const h = vi.hoisted(() => ({
  user: { id: "u1", email: "mgr@example.com" } as { id: string; email: string } | null,
  sessionDb: null as unknown as FakeDb,
  adminDb: null as unknown as FakeDb,
}));

vi.mock("@/lib/supabase/server", async () => {
  const { fakeClient } = await import("./support/fakeSupabase");
  return { createClient: () => fakeClient(h.sessionDb, () => h.user) };
});

// The admin client is the real lib/supabase/admin; only supabase-js (the
// database boundary) is replaced. Each client built records the X-Bj-Actor
// header it would send, so a test reads who the deal trace would name.
const adminActors = vi.hoisted(() => [] as Array<string | undefined>);
vi.mock("@supabase/supabase-js", async () => {
  const { fakeClient } = await import("./support/fakeSupabase");
  return {
    createClient: (
      _url: string,
      _key: string,
      options?: { global?: { headers?: Record<string, string> } },
    ) => {
      adminActors.push(options?.global?.headers?.["X-Bj-Actor"]);
      return fakeClient(h.adminDb, () => null);
    },
  };
});

const { makeFakeDb } = await import("./support/fakeSupabase");
const { POST } = await import("@/app/api/enquiries/[id]/dismiss/route");

function candidate(id: number, status: "new" | "blessed" | "dismissed") {
  return {
    id,
    thread_id: `t${id}`,
    sender: `s${id}@corp.test`,
    subject: `Subject ${id}`,
    snippet: null,
    message_id: `m${id}`,
    first_seen_at: "2026-12-01T09:00:00",
    classifier_verdict: null,
    status,
  };
}

function seeded(): FakeDb {
  const db = makeFakeDb();
  db.tables.non_form_candidates = [candidate(7, "new"), candidate(8, "blessed")];
  return db;
}

function statusOf(db: FakeDb, id: number): unknown {
  return db.tables.non_form_candidates?.find((r) => r.id === id)?.status;
}

function call(id: string) {
  return POST(new Request("http://localhost/api/enquiries/x/dismiss", { method: "POST" }), {
    params: { id },
  });
}

beforeEach(() => {
  h.user = { id: "u1", email: "mgr@example.com" };
  h.adminDb = seeded();
  h.sessionDb = seeded();
});

describe("POST /api/enquiries/:id/dismiss", () => {
  it("401s when nobody is signed in, and leaves the candidate waiting", async () => {
    h.user = null;
    const res = await call("7");
    expect(res.status).toBe(401);
    expect(statusOf(h.adminDb, 7)).toBe("new");
  });

  it("400s on a non-numeric or non-positive id, and changes nothing", async () => {
    expect((await call("abc")).status).toBe(400);
    expect((await call("0")).status).toBe(400);
    expect((await call("-3")).status).toBe(400);
    expect((await call("7.5")).status).toBe(400);
    expect(statusOf(h.adminDb, 7)).toBe("new");
  });

  it("marks a waiting candidate dismissed through the admin client", async () => {
    const res = await call("7");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, id: 7, changed: true });
    expect(statusOf(h.adminDb, 7)).toBe("dismissed");
    // The session client's view of the table is untouched.
    expect(statusOf(h.sessionDb, 7)).toBe("new");
  });

  it("dismisses as the signed-in person, for the deal trace (withers-ventures-home #875)", async () => {
    adminActors.length = 0;
    expect((await call("7")).status).toBe(200);
    expect([...new Set(adminActors)]).toEqual(["crm:mgr@example.com"]);
  });

  it("answers changed=false and keeps a blessed candidate blessed", async () => {
    const res = await call("8");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, id: 8, changed: false });
    expect(statusOf(h.adminDb, 8)).toBe("blessed");
  });

  it("500s with the database's words when the write fails", async () => {
    h.adminDb.failWrites.non_form_candidates = "db down";
    const res = await call("7");
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "db down" });
    expect(statusOf(h.adminDb, 7)).toBe("new");
  });
});
