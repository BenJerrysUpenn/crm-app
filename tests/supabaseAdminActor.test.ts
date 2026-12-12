// The admin client names who its writes are for (withers-ventures-home #875).
//
// crm/018's deal trace stores the X-Bj-Actor header of a service-role request
// as row_audit.actor_tag. A route that has checked the sign-in builds its
// admin client with crmActor(user.email), so the hand-edit job can tell a
// change a person made through the CRM from an automation's and from raw SQL.
//
// The real supabase-js client runs; only the network (fetch) is stubbed, so
// these assert the header on the request that leaves the server.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { createAdminClient, crmActor } = await import("@/lib/supabase/admin");

const sent: Headers[] = [];

beforeEach(() => {
  sent.length = 0;
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.supabase.test");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-key");
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      sent.push(new Headers(input instanceof Request ? input.headers : init?.headers));
      return new Response("[]", {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("createAdminClient", () => {
  it("sends X-Bj-Actor on a read and on a write when given an actor", async () => {
    const admin = createAdminClient("crm:manager@example.com");
    await admin.from("deals").select("id").eq("id", 1);
    await admin.from("deals").update({ notes: "x" }).eq("id", 1);
    expect(sent).toHaveLength(2);
    for (const headers of sent) {
      expect(headers.get("X-Bj-Actor")).toBe("crm:manager@example.com");
      expect(headers.get("apikey")).toBe("service-role-key");
    }
  });

  it("sends no X-Bj-Actor without one, as before", async () => {
    await createAdminClient().from("deals").select("id");
    expect(sent).toHaveLength(1);
    expect(sent[0].get("X-Bj-Actor")).toBeNull();
    expect(sent[0].get("apikey")).toBe("service-role-key");
  });
});

describe("crmActor", () => {
  it("is crm: and the signed-in person's email", () => {
    expect(crmActor("manager@example.com")).toBe("crm:manager@example.com");
    expect(crmActor("  manager@example.com ")).toBe("crm:manager@example.com");
  });

  it("is crm:unknown when the session carries no email, so it still reads as a person", () => {
    expect(crmActor(undefined)).toBe("crm:unknown");
    expect(crmActor(null)).toBe("crm:unknown");
    expect(crmActor("  ")).toBe("crm:unknown");
  });
});
