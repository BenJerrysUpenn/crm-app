// POST /api/enquiries/:id/dismiss (withers-ventures-home #251 CH-22): the auth
// gate, the id guard, and how it maps the dismiss result to a response. The
// database behaviour of dismissCandidate itself is covered in
// nonFormCandidates.test.ts, so here it is mocked to keep the route in focus.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  user: { email: "mgr@example.com" } as { email: string } | null,
  adminSentinel: { tag: "admin" },
  dismiss: {
    calls: [] as Array<{ client: unknown; id: number }>,
    result: { ok: true, changed: true, error: null as string | null },
  },
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: h.user } }) },
  }),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => h.adminSentinel,
}));

vi.mock("@/lib/nonFormCandidates", () => ({
  dismissCandidate: async (client: unknown, id: number) => {
    h.dismiss.calls.push({ client, id });
    return h.dismiss.result;
  },
}));

import { POST } from "@/app/api/enquiries/[id]/dismiss/route";

function call(id: string) {
  return POST(new Request("http://localhost/api/enquiries/x/dismiss", { method: "POST" }), {
    params: { id },
  });
}

beforeEach(() => {
  h.user = { email: "mgr@example.com" };
  h.dismiss.calls = [];
  h.dismiss.result = { ok: true, changed: true, error: null };
});
afterEach(() => vi.clearAllMocks());

describe("POST /api/enquiries/:id/dismiss", () => {
  it("401s when nobody is signed in, and touches nothing", async () => {
    h.user = null;
    const res = await call("1");
    expect(res.status).toBe(401);
    expect(h.dismiss.calls).toHaveLength(0);
  });

  it("400s on a non-numeric or non-positive id", async () => {
    expect((await call("abc")).status).toBe(400);
    expect((await call("0")).status).toBe(400);
    expect((await call("-3")).status).toBe(400);
    expect(h.dismiss.calls).toHaveLength(0);
  });

  it("dismisses with the admin client and reports the change", async () => {
    const res = await call("7");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, id: 7, changed: true });
    expect(h.dismiss.calls).toEqual([{ client: h.adminSentinel, id: 7 }]);
  });

  it("returns changed=false for a guarded no-op", async () => {
    h.dismiss.result = { ok: true, changed: false, error: null };
    const res = await call("7");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, id: 7, changed: false });
  });

  it("500s when the write fails", async () => {
    h.dismiss.result = { ok: false, changed: false, error: "db down" };
    const res = await call("7");
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "db down" });
  });
});
