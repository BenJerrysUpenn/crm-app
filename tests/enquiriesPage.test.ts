// The /enquiries page (withers-ventures-home #251 CH-22), end to end against
// the stand-in Supabase: a signed-out visitor is sent to /login, a manager sees
// every candidate still waiting (oldest first, none already blessed or
// dismissed) under an active "Enquiries" tab, and a failed read says so rather
// than showing an empty queue. Only the Supabase client factories (the
// database boundary) and Next's router hook are replaced.
//
// The session and the service-role admin client get separate stand-in
// databases: the table has no RLS policy, so the page must read it through the
// admin client.

import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getURLFromRedirectError, isRedirectError } from "next/dist/client/components/redirect";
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

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  usePathname: () => "/enquiries",
}));

const { makeFakeDb } = await import("./support/fakeSupabase");
const { default: EnquiriesPage } = await import("@/app/enquiries/page");

function row(id: number, subject: string, firstSeen: string, status: string) {
  return {
    id,
    thread_id: `t${id}`,
    sender: `s${id}@corp.test`,
    subject,
    snippet: null,
    message_id: `m${id}`,
    first_seen_at: firstSeen,
    classifier_verdict: null,
    status,
  };
}

beforeEach(() => {
  h.user = { id: "u1", email: "mgr@example.com" };
  h.sessionDb = makeFakeDb();
  h.sessionDb.tables.non_form_candidates = [];
  h.adminDb = makeFakeDb();
  h.adminDb.tables.non_form_candidates = [
    row(1, "Party in May", "2026-12-02T10:00:00", "new"),
    row(2, "Office social", "2026-12-01T09:00:00", "new"),
    row(3, "Already a deal", "2026-11-30T08:00:00", "blessed"),
    row(4, "Newsletter", "2026-11-29T07:00:00", "dismissed"),
  ];
});

async function renderPage(): Promise<string> {
  return renderToStaticMarkup((await EnquiriesPage()) as ReactElement);
}

describe("/enquiries", () => {
  it("sends a signed-out visitor to /login", async () => {
    h.user = null;
    const landed = await EnquiriesPage().then(
      () => "no redirect",
      (e) => (isRedirectError(e) ? getURLFromRedirectError(e) : `threw ${e}`),
    );
    expect(landed).toBe("/login");
  });

  it("lists the waiting candidates, oldest first, under the active Enquiries tab", async () => {
    const html = await renderPage();
    expect(html).toContain("2 enquiries waiting");
    expect(html).not.toContain("Already a deal");
    expect(html).not.toContain("Newsletter");
    const office = html.indexOf("Office social");
    const party = html.indexOf("Party in May");
    expect(office).toBeGreaterThan(-1);
    expect(party).toBeGreaterThan(office);
    expect(html).toMatch(/<a class="[^"]*bg-slate-800[^"]*" href="\/enquiries">Enquiries<\/a>/);
  });

  it("reads the queue through an admin client that names the signed-in person (withers-ventures-home #875)", async () => {
    adminActors.length = 0;
    expect(await renderPage()).toContain("2 enquiries waiting");
    expect([...new Set(adminActors)]).toEqual(["crm:mgr@example.com"]);
  });

  it("says the read failed instead of showing an empty queue", async () => {
    h.adminDb.failReads.non_form_candidates = "relation is locked";
    const html = await renderPage();
    expect(html).toContain("Could not load enquiries: relation is locked");
    expect(html).not.toContain("No enquiries waiting");
  });
});
