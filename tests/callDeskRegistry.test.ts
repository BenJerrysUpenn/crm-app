// The National Do Not Call Registry on the call desk: who is blocked, who is
// shown as not checked, and what a call records. Rows are as call_desk_queue
// (supabase/crm/022) returns them.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  callBlockReason,
  callRisk,
  registryStatus,
  registryWarning,
} from "@/lib/callDesk/compliance";
import { getFacet } from "@/lib/callDesk/filters";
import type { CallDeskRow } from "@/lib/callDesk/types";
import { fakeClient, makeFakeDb, type FakeDb } from "./support/fakeSupabase";

let db: FakeDb;
let signedIn = true;
const rpc = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createClient: () => ({
    ...fakeClient(db, () => (signedIn ? { id: "u1", email: "caller@example.org" } : null)),
    rpc: (...args: unknown[]) => {
      const answer = Promise.resolve(rpc(...args));
      return Object.assign(answer, { single: () => answer });
    },
  }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }), usePathname: () => "/call-desk/dnc-import" }));

const calls = await import("@/app/api/call-desk/prospects/[id]/calls/route");
const registry = await import("@/app/api/call-desk/dnc/registry/route");
const paList = await import("@/app/api/call-desk/dnc/import/route");
const { default: DncImportPage } = await import("@/app/call-desk/dnc-import/page");
const { ProspectCard, ProspectTableRow } = await import("@/components/callDesk/QueueRow");
const { default: RegistryImportForm } = await import("@/components/callDesk/RegistryImportForm");

// A Tuesday, 11 a.m. Eastern: inside calling hours.
const NOW = new Date("2026-12-01T16:00:00Z");

const row = (over: Partial<CallDeskRow> = {}) =>
  ({
    prospect_id: 1,
    phone: "215-555-0100",
    status: "sequenced",
    ebr_active: false,
    ebr_expires_on: null,
    purchase_expires_on: null,
    phone_suppressed: false,
    dnc_status: "unknown",
    dnc_checked_at: null,
    calls_count: 0,
    pending_disposition_event_id: null,
    registry_status: "not_listed",
    registry_obtained_on: "2026-11-20",
    ...over,
  }) as CallDeskRow;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  db = makeFakeDb();
  signedIn = true;
  rpc.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("the block", () => {
  it("blocks a listed number", () => {
    expect(callBlockReason(row({ registry_status: "listed" }), NOW)).toBe("dnc");
  });

  it("lets a listed number through on a booking inside 12 months, to its last day", () => {
    const listed = (purchase_expires_on: string) =>
      callBlockReason(row({ registry_status: "listed", purchase_expires_on }), NOW);
    expect(listed("2026-12-01")).toBeNull();
    expect(listed("2026-11-30")).toBe("dnc");
  });

  it("does not let a listed number through on a reply alone", () => {
    const replied = row({ registry_status: "listed", ebr_active: true, ebr_basis: "inquiry", ebr_expires_on: "2027-01-01" });
    expect(callBlockReason(replied, NOW)).toBe("dnc");
  });

  it("never lets a booking past our own do-not-call list", () => {
    const told = row({ registry_status: "listed", purchase_expires_on: "2027-06-01", dnc_status: "internal" });
    expect(callBlockReason(told, NOW)).toBe("dnc");
  });

  it("leaves a number we could not check callable", () => {
    for (const registry_status of ["stale", "not_covered", undefined] as const)
      expect(callBlockReason(row({ registry_status }), NOW)).toBeNull();
  });
});

describe("the cold-call stripes", () => {
  const paClear = { dnc_status: "clear", dnc_checked_at: "2026-11-20T12:00:00Z" } as const;
  it("come off an out-of-window number only when both lists were checked", () => {
    expect(callRisk(row(paClear), NOW)).toBeNull();
    expect(callRisk(row(), NOW)).toBe("outside_window");
    expect(callRisk(row({ ...paClear, registry_status: "stale" }), NOW)).toBe("outside_window");
    expect(callRisk(row({ ...paClear, registry_status: undefined }), NOW)).toBe("outside_window");
  });
});

describe("the warning over the desk", () => {
  it("counts the numbers a stale copy leaves unchecked", () => {
    const stale = row({ registry_status: "stale" });
    expect(registryWarning([stale, row()])).toMatch(/1 number is not checked/);
    expect(registryWarning([stale, stale, row()])).toMatch(/2 numbers are not checked/);
  });
  it("says so when no copy is loaded", () => {
    expect(registryWarning([row({ registry_status: "not_covered", registry_obtained_on: null })])).toMatch(/No copy/);
    expect(registryWarning([{}])).toMatch(/No copy/);
  });
  it("is silent on a current copy that lacks some area codes, and on an empty desk", () => {
    expect(registryWarning([row(), row({ registry_status: "not_covered", registry_obtained_on: null })])).toBeNull();
    expect(registryWarning([])).toBeNull();
  });
});

describe("the row", () => {
  const html = (r: CallDeskRow, Row: typeof ProspectCard | typeof ProspectTableRow = ProspectCard) =>
    renderToStaticMarkup(
      createElement(Row, {
        row: r,
        pendingEventId: null,
        blockReason: callBlockReason(r, new Date()),
        risk: callRisk(r, new Date()),
        recordingEventId: null,
        expanded: false,
        onToggle() {},
        handlers: { callerEmail: "", onCall() {}, onLogOutcome() {}, onNote() {}, onRefresh() {}, onFacetTap() {}, onRecordingUploaded() {}, onReopen() {} },
      }),
    );

  it("offers no call link for a listed number", () => {
    const listed = html(row({ registry_status: "listed" }));
    expect(listed).toContain("On DNC list");
    expect(listed).not.toContain("tel:");
  });

  it("says why a number was not checked, without opening the row, and still offers the call", () => {
    for (const Row of [ProspectCard, ProspectTableRow])
      expect(html(row({ registry_status: "stale" }), Row)).toContain("Not checked: our copy is too old");
    const uncovered = html(row({ registry_status: undefined, registry_obtained_on: null }));
    expect(uncovered).toContain("Not checked: area code not covered");
    expect(uncovered).toContain("tel:");
  });

  it("says what a checked number was checked against, and why a listed one may be called", () => {
    expect(html(row())).toContain("Not on the national list · Nov 20, 2026");
    expect(html(row({ registry_status: "listed", purchase_expires_on: "2027-06-01" }))).toContain("may call, booked with us");
  });

  it("never says a suppressed, do-not-call or lost number may be called, booking or not", () => {
    const booked = { registry_status: "listed", purchase_expires_on: "2027-06-01" } as const;
    for (const block of [{ dnc_status: "pa_list" }, { dnc_status: "national" }, { phone_suppressed: true }, { status: "called_lost" }] as Partial<CallDeskRow>[])
      for (const Row of [ProspectCard, ProspectTableRow]) {
        const said = html(row({ ...booked, ...block }), Row);
        expect(said).toContain("On the national list · Nov 20, 2026");
        expect(said).not.toContain("may call");
      }
  });

  it("still says a booked number may be called while the desk waits for an outcome or for opening time", () => {
    const booked = { registry_status: "listed", purchase_expires_on: "2027-06-01" } as const;
    const waiting = html(row({ ...booked, pending_disposition_event_id: 5 }));
    expect(waiting).toContain("Log outcome first");
    expect(waiting).toContain("may call, booked with us");
    vi.setSystemTime(new Date("2026-12-02T01:00:00Z")); // 8 p.m. Eastern
    const evening = html(row(booked));
    expect(evening).toContain("After hours");
    expect(evening).toContain("may call, booked with us");
  });

  it("filters by the registry's answer", () => {
    const facet = getFacet("registry_status");
    expect(facet.getValue(row({ registry_status: undefined }))).toBe("not_covered");
    expect(facet.valueLabel?.("stale")).toBe("Not checked: our copy is too old");
    expect(registryStatus(row())).toBe("not_listed");
  });
});

describe("POST /api/call-desk/prospects/:id/calls", () => {
  const post = () => calls.POST(new Request("http://x", { method: "POST" }), { params: { id: "1" } });

  it("refuses a listed number and logs nothing", async () => {
    db.tables.call_desk_queue = [row({ registry_status: "listed" })];
    const res = await post();
    expect([res.status, (await res.json()).block_reason]).toEqual([409, "dnc"]);
    expect(db.tables.outreach_events ?? []).toEqual([]);
  });

  it("keeps the registry's answer and the copy's date with the call", async () => {
    db.tables.call_desk_queue = [row()];
    await post();
    expect(db.tables.outreach_events[0].detail).toMatchObject({ registry_status: "not_listed", registry_obtained_on: "2026-11-20" });
  });

  it("records that a listed number was called on a booking", async () => {
    db.tables.call_desk_queue = [row({ registry_status: "listed", purchase_expires_on: "2027-06-01" })];
    expect((await post()).status).toBe(200);
    expect(db.tables.outreach_events[0].detail).toMatchObject({ registry_status: "listed", registry_obtained_on: "2026-11-20" });
  });

  it("records a call to a number nobody could check as unchecked", async () => {
    db.tables.call_desk_queue = [row({ registry_status: undefined, registry_obtained_on: undefined })];
    await post();
    const detail = db.tables.outreach_events[0].detail as Record<string, unknown>;
    expect(detail.registry_status).toBe("not_covered");
    expect(detail).not.toHaveProperty("registry_obtained_on");
  });
});

describe("POST /api/call-desk/dnc/registry", () => {
  const post = (body: unknown) =>
    registry.POST(new Request("http://x", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));
  const good = { area_code: "215", obtained_on: "2026-12-01", bits: "AAAA" };

  it("hands the bitmap to the database and answers with its counts", async () => {
    rpc.mockResolvedValue({ data: { numbers: 5, our_matches: 2 }, error: null });
    const res = await post(good);
    expect(await res.json()).toEqual({ numbers: 5, our_matches: 2 });
    expect(rpc).toHaveBeenCalledWith("dnc_registry_import", { p_area_code: "215", p_obtained_on: "2026-12-01", p_bits: "AAAA" });
  });

  it("passes a refusal on in the database's words, and anything else as a failure", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "22023", message: "It looks cut off." } });
    let res = await post(good);
    expect([res.status, (await res.json()).error]).toEqual([422, "It looks cut off."]);
    rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "managers only" } });
    res = await post(good);
    expect(res.status).toBe(500);
  });

  it("refuses a bad body, and anyone signed out", async () => {
    for (const bad of ["{", { ...good, area_code: 215 }, { ...good, obtained_on: "yesterday" }, { ...good, bits: null }])
      expect((await post(bad)).status).toBe(400);
    signedIn = false;
    expect((await post(good)).status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("POST /api/call-desk/dnc/import", () => {
  it("stamps the pasted numbers as the Pennsylvania list, whatever list the body names", async () => {
    rpc.mockResolvedValue({ data: [{ numbers: 2, matched: 1, cleared: 0 }], error: null });
    const body = { csv: "(215) 555-0100\n+1-215-555-0101", source: "national" };
    const res = await paList.POST(new Request("http://x", { method: "POST", body: JSON.stringify(body) }));
    expect(await res.json()).toEqual({ ok: true, mark_clear: false, numbers: 2, matched: 1, cleared: 0 });
    expect(rpc).toHaveBeenCalledWith("call_desk_dnc_import", {
      p_phones: ["2155550100", "2155550101"],
      p_source: "pa_list",
      p_mark_clear: false,
    });
  });
});

describe("the load page", () => {
  const form = (copies: Parameters<typeof RegistryImportForm>[0]["copies"]) =>
    renderToStaticMarkup(createElement(RegistryImportForm, { copies }));
  const copy = { area_code: "215", numbers: 1200, our_matches: 3 };

  it("shows each copy's age against the 31 days", () => {
    expect(form([{ ...copy, obtained_on: "2026-11-20" }])).toContain("good for 20 more days");
    expect(form([{ ...copy, obtained_on: "2026-10-31" }])).toContain("good for 0 more days");
    expect(form([{ ...copy, obtained_on: "2026-10-30" }])).toContain("too old to use");
    expect(form([])).toContain("No copy loaded yet.");
  });

  it("lists the newest load of each area code, in order", async () => {
    db.tables.dnc_registry_imports = [
      { id: 11, ...copy, obtained_on: "2026-10-25" },
      { id: 12, ...copy, obtained_on: "2026-11-25" },
      { id: 13, ...copy, area_code: "267", obtained_on: "2026-11-20" },
    ];
    const items = renderToStaticMarkup(await DncImportPage()).match(/<li>.*?<\/li>/g);
    expect(items?.map((li) => li.replace(/<[^>]*>/g, ""))).toEqual([
      "215: 1,200 numbers, downloaded Nov 25, 2026, good for 25 more days",
      "267: 1,200 numbers, downloaded Nov 20, 2026, good for 20 more days",
    ]);
  });

  it("says the copies could not be read, never that there are none", async () => {
    db.failReads.dnc_registry_imports = "canceling statement due to statement timeout";
    const page = renderToStaticMarkup(await DncImportPage());
    expect(page).toContain("Could not read which copies we hold.");
    expect(page).not.toContain("No copy loaded yet.");
  });
});
