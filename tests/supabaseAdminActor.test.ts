// The admin client names who its writes are for (withers-ventures-home #875).
//
// crm/018's deal trace stores the X-Bj-Actor header of a service-role request
// as row_audit.actor_tag. A route that has checked the sign-in builds its
// admin client with crmActor(user.email), so the hand-edit job can tell a
// change a person made through the CRM from an automation's and from raw SQL.

import { beforeEach, describe, expect, it, vi } from "vitest";

const made = vi.hoisted(() => [] as Array<{ url: string; key: string; options: Record<string, unknown> }>);

vi.mock("@supabase/supabase-js", () => ({
  createClient: (url: string, key: string, options: Record<string, unknown>) => {
    made.push({ url, key, options });
    return { url, key, options };
  },
}));

const { createAdminClient, crmActor } = await import("@/lib/supabase/admin");

beforeEach(() => {
  made.length = 0;
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.supabase.test");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-key");
});

describe("createAdminClient", () => {
  it("sends X-Bj-Actor on every request when given an actor", () => {
    createAdminClient("crm:manager@example.com");
    expect(made[0].key).toBe("service-role-key");
    expect(made[0].options).toEqual({
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { "X-Bj-Actor": "crm:manager@example.com" } },
    });
  });

  it("sends no header without one, as before", () => {
    createAdminClient();
    expect(made[0].options).toEqual({ auth: { persistSession: false, autoRefreshToken: false } });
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
