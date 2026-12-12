// /api/deals/:id/event-change end to end, through the service-role
// supabase-js store, against stand-in deals, shifts, profiles and
// pending_calendar_actions tables (tests/support/fakeSupabase.ts).
//
// What it pins: the deal's columns after each action, which shifts move or
// go (and that another deal's do not), the calendar delete queued for the
// imap_idle daemon to drain and the open create / patch rows it supersedes,
// and that a crew or deal that changed since the dialog read it is refused
// with nothing written.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeFakeDb, fakeClient, type FakeDb } from "./support/fakeSupabase";

const h = vi.hoisted(() => ({
  db: null as unknown as FakeDb,
  user: { id: "manager-1", email: "manager@example.com" } as { id: string; email?: string } | null,
}));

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
      return fakeClient(h.db, () => h.user);
    },
  };
});
vi.mock("@/lib/supabase/server", () => ({
  createClient: () => fakeClient(h.db, () => h.user),
}));

const { GET, POST } = await import("@/app/api/deals/[id]/event-change/route");
const { supabaseEventChangeStore } = await import("@/lib/eventChange");

const DEAL_ID = 30001;

function seed() {
  h.db = makeFakeDb();
  h.db.tables.deals = [
    {
      id: DEAL_ID,
      stage: "Booked Paid",
      payment_status: "Paid in Full",
      is_active: 1,
      event_date: "2026-10-29",
      event_start_time: "12:00",
      event_end_time: "13:30",
      calendar_event_id: "evt_old_123",
      calendar_event_payload_hash: "hash-old",
      amount_paid: 515.2,
      notes: "[2026-10-09] Earlier line.",
      picklist_docx_path: "/drive/Catering/picklists/Synthetic_10_29_26_Checklist.docx",
      day_before_draft_sent_at: "2026-10-28T14:00:00",
      coi_sent_at: null,
      departure_time: "10:45",
      departure_time_derived: "10:45",
      arrival_time: "11:15",
      arrival_time_derived: "11:15",
      updated_at: "2026-10-20T12:00:00",
    },
  ];
  h.db.tables.shifts = [
    { id: 601, deal_id: DEAL_ID, employee_id: null, starts_at: "2026-10-29T15:00:00+00:00", ends_at: "2026-10-29T18:30:00+00:00" },
    { id: 602, deal_id: DEAL_ID, employee_id: "user-a", starts_at: "2026-10-29T15:00:00+00:00", ends_at: "2026-10-29T18:30:00+00:00" },
    // Another deal's shift: never touched.
    { id: 700, deal_id: 30002, employee_id: null, starts_at: "2026-10-29T15:00:00+00:00", ends_at: "2026-10-29T18:30:00+00:00" },
  ];
  h.db.tables.profiles = [{ id: "user-a", full_name: "Crew Member A Fullname", preferred_name: "Crew Member A" }];
  h.db.tables.pending_calendar_actions = [
    // An open patch built from the old date's payload: superseded.
    { id: 10, deal_id: DEAL_ID, action: "patch", event_id: "evt_old_123", processed_at: null, source: "imap_idle" },
    // An open delete of an earlier event: left to run.
    { id: 11, deal_id: DEAL_ID, action: "delete", event_id: "evt_older", processed_at: null, source: "crm-app" },
    // Another deal's open row: untouched.
    { id: 12, deal_id: 30002, action: "create", event_id: null, processed_at: null, source: "imap_idle" },
  ];
}

function post(body: unknown) {
  return POST(
    new Request(`https://crm.test/api/deals/${DEAL_ID}/event-change`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: { id: String(DEAL_ID) } },
  );
}

const deal = () => h.db.tables.deals.find((d) => d.id === DEAL_ID)!;
const shift = (id: number) => h.db.tables.shifts.find((s) => s.id === id);
const queue = () => h.db.tables.pending_calendar_actions;
const queuedDeletes = () => queue().filter((r) => r.action === "delete" && r.source === "crm-app" && r.id !== 11);

beforeEach(() => {
  seed();
  h.user = { id: "manager-1", email: "manager@example.com" };
});

describe("GET: what the dialog shows", () => {
  it("reads through an admin client that names the signed-in person", async () => {
    adminActors.length = 0;
    const res = await GET(new Request("https://crm.test"), { params: { id: String(DEAL_ID) } });
    expect(res.status).toBe(200);
    expect([...new Set(adminActors)]).toEqual(["crm:manager@example.com"]);
  });

  it("returns the event, the amount paid and every crew shift with the person's name", async () => {
    const res = await GET(new Request("https://crm.test"), { params: { id: String(DEAL_ID) } });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.deal).toMatchObject({
      id: DEAL_ID,
      can_change: true,
      event_date: "2026-10-29",
      amount_paid: 515.2,
      has_calendar_event: true,
    });
    expect(body.shifts.map((s: { id: number; person: string | null }) => [s.id, s.person])).toEqual([
      [601, null],
      [602, "Crew Member A"],
    ]);
  });

  it("names a staffed shift by full name when no preferred name is set, and as Unnamed person with no profile", async () => {
    h.db.tables.profiles = [{ id: "user-a", full_name: "Crew Member A Fullname", preferred_name: "  " }];
    h.db.tables.shifts.push({ id: 603, deal_id: DEAL_ID, employee_id: "user-z", starts_at: "2026-10-29T16:00:00+00:00", ends_at: "2026-10-29T18:30:00+00:00" });
    const res = await GET(new Request("https://crm.test"), { params: { id: String(DEAL_ID) } });
    const body = await res.json();
    expect(body.shifts.map((s: { id: number; person: string | null }) => [s.id, s.person])).toEqual([
      [601, null],
      [602, "Crew Member A Fullname"],
      [603, "Unnamed person"],
    ]);
  });

  it("lists the crew earliest shift first, whatever order the rows are stored in", async () => {
    // Stored last, starts first: 10:00 EDT, an hour before the others.
    h.db.tables.shifts.push({ id: 604, deal_id: DEAL_ID, employee_id: null, starts_at: "2026-10-29T14:00:00+00:00", ends_at: "2026-10-29T18:30:00+00:00" });
    const res = await GET(new Request("https://crm.test"), { params: { id: String(DEAL_ID) } });
    const body = await res.json();
    expect(body.shifts.map((s: { starts_at: string }) => s.starts_at)).toEqual([
      "2026-10-29T14:00:00+00:00",
      "2026-10-29T15:00:00+00:00",
      "2026-10-29T15:00:00+00:00",
    ]);
  });

  it("answers 401 signed out", async () => {
    h.user = null;
    const res = await GET(new Request("https://crm.test"), { params: { id: String(DEAL_ID) } });
    expect(res.status).toBe(401);
  });

  it("answers 404 for a deal that does not exist", async () => {
    const res = await GET(new Request("https://crm.test"), { params: { id: "99999" } });
    expect(res.status).toBe(404);
  });

  it("answers 400 for a deal id that is not a number", async () => {
    const res = await GET(new Request("https://crm.test"), { params: { id: "abc" } });
    expect(res.status).toBe(400);
  });

  it("answers 500 with the database's message when the crew cannot be read", async () => {
    h.db.failReads.shifts = "permission denied for table shifts";
    const res = await GET(new Request("https://crm.test"), { params: { id: String(DEAL_ID) } });
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("permission denied for table shifts");
  });

  it("answers 500 with the database's message, not 404, when the deal cannot be read", async () => {
    h.db.failReads.deals = "permission denied for table deals";
    const res = await GET(new Request("https://crm.test"), { params: { id: String(DEAL_ID) } });
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("permission denied for table deals");
  });

  it("answers 500 rather than showing the crew unnamed when their names cannot be read", async () => {
    h.db.failReads.profiles = "permission denied for table profiles";
    const res = await GET(new Request("https://crm.test"), { params: { id: String(DEAL_ID) } });
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("permission denied for table profiles");
  });
});

describe("people on shifts with no deal at the event's time", () => {
  const get = () => GET(new Request("https://crm.test"), { params: { id: String(DEAL_ID) } });
  // 12:30-14:00 EDT against the seeded 12:00-13:30 event.
  const scheduled = (overrides: Record<string, unknown> = {}) => ({
    id: 801,
    deal_id: null,
    employee_id: "user-b",
    position: "Catering",
    published: true,
    starts_at: "2026-10-29T16:30:00+00:00",
    ends_at: "2026-10-29T18:00:00+00:00",
    ...overrides,
  });
  const profileB = { id: "user-b", full_name: "Crew Member B Fullname", preferred_name: "Crew Member B" };

  beforeEach(() => {
    h.db.tables.profiles.push(profileB);
  });

  it("GET answers an empty list when nobody else is there", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect((await res.json()).also_on_schedule).toEqual([]);
  });

  it("GET names them through the same helper as the crew, and keeps them out of the crew", async () => {
    h.db.tables.shifts.push(scheduled());
    const body = await (await get()).json();
    expect(body.also_on_schedule).toEqual([
      {
        id: 801,
        employee_id: "user-b",
        person: "Crew Member B",
        starts_at: "2026-10-29T16:30:00+00:00",
        ends_at: "2026-10-29T18:00:00+00:00",
      },
    ]);
    expect(body.shifts.map((s: { id: number }) => s.id)).toEqual([601, 602]);
  });

  it("GET leaves out linked, open, unpublished, other-position and non-overlapping shifts", async () => {
    h.db.tables.shifts.push(
      scheduled({ id: 802, deal_id: 30002 }),
      scheduled({ id: 803, employee_id: null }),
      scheduled({ id: 804, published: false }),
      scheduled({ id: 805, position: "Catering Lead" }),
      scheduled({ id: 806, position: "Scooper" }),
      scheduled({ id: 807, starts_at: "2026-10-29T20:00:00+00:00", ends_at: "2026-10-29T21:00:00+00:00" }),
      scheduled({ id: 808, position: " Catering " }),
    );
    const body = await (await get()).json();
    expect(body.also_on_schedule.map((s: { id: number }) => s.id)).toEqual([808]);
  });

  it("GET lists an unlinked Marketing shift beside a Catering one, through the real read", async () => {
    h.db.tables.shifts.push(
      scheduled({ id: 801, position: "Catering" }),
      scheduled({ id: 802, position: "Marketing" }),
      scheduled({ id: 803, position: " Marketing " }),
    );
    const body = await (await get()).json();
    expect(body.also_on_schedule.map((s: { id: number }) => s.id)).toEqual([801, 802, 803]);
  });

  it.each([
    ["Booked Paid", "Corporate Event"],
    ["Closed Marketing Event", "Marketing Event"],
  ])("GET shows both positions whatever the event: %s, %s", async (stage, event_type) => {
    Object.assign(deal(), { stage, event_type });
    h.db.tables.shifts.push(scheduled({ id: 801, position: "Catering" }), scheduled({ id: 802, position: "Marketing" }));
    const body = await (await get()).json();
    expect(body.also_on_schedule.map((s: { id: number }) => s.id)).toEqual([801, 802]);
  });

  it("GET leaves out linked, open, unpublished and near-miss Marketing shifts", async () => {
    h.db.tables.shifts.push(
      scheduled({ id: 802, position: "Marketing", deal_id: 30002 }),
      scheduled({ id: 803, position: "Marketing", employee_id: null }),
      scheduled({ id: 804, position: "Marketing", published: false }),
      scheduled({ id: 805, position: "Marketing Lead" }),
      scheduled({ id: 806, position: "marketing" }),
    );
    expect((await (await get()).json()).also_on_schedule).toEqual([]);
  });

  it("GET finds a shift that crosses midnight into the event's day", async () => {
    deal().event_start_time = "00:30";
    deal().event_end_time = "02:00";
    h.db.tables.shifts.push(scheduled({ starts_at: "2026-10-29T02:00:00+00:00", ends_at: "2026-10-29T05:00:00+00:00" }));
    const body = await (await get()).json();
    expect(body.also_on_schedule.map((s: { id: number }) => s.id)).toEqual([801]);
  });

  it("GET shows nothing for a deal with no date", async () => {
    deal().event_date = null;
    h.db.tables.shifts.push(scheduled());
    expect((await (await get()).json()).also_on_schedule).toEqual([]);
  });

  it("GET answers 500, not an empty list, when these shifts cannot be read", async () => {
    h.db.tables.shifts.push(scheduled());
    // The first read of shifts is the crew's; the second is this one.
    h.db.failReadsAfter.shifts = 1;
    h.db.failReads.shifts = "permission denied for table shifts";
    const res = await get();
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("permission denied for table shifts");
  });

  it("GET answers 500 rather than showing them unnamed when their names cannot be read", async () => {
    h.db.tables.shifts.push(scheduled());
    // The first read of profiles names the crew; the second names these people.
    h.db.failReadsAfter.profiles = 1;
    h.db.failReads.profiles = "permission denied for table profiles";
    const res = await get();
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("permission denied for table profiles");
  });

  it("POST cancel leaves them where they are and out of the note, and the crew check does not count them", async () => {
    h.db.tables.shifts.push(scheduled());
    const res = await post({ action: "cancel", staffed_shift_ids: [602] });
    expect(res.status).toBe(200);
    expect(shift(801)).toMatchObject(scheduled());
    expect(shift(602)).toBeUndefined();
    expect(String(deal().notes)).not.toContain("Crew Member B");
  });

  it("POST cancel leaves an unlinked Marketing shift where it is and out of the note", async () => {
    const marketing = scheduled({ position: "Marketing" });
    h.db.tables.shifts.push({ ...marketing });
    const res = await post({ action: "cancel", staffed_shift_ids: [602] });
    expect(res.status).toBe(200);
    expect(shift(801)).toMatchObject(marketing);
    expect(String(deal().notes)).not.toContain("Crew Member B");
  });

  it("POST reschedule leaves them where they are and out of the note", async () => {
    h.db.tables.shifts.push(scheduled());
    const res = await post({
      action: "reschedule",
      event_date: "2026-11-05",
      event_start_time: "13:00",
      event_end_time: "14:30",
      staffed_shift_ids: [602],
    });
    expect(res.status).toBe(200);
    expect(shift(801)).toMatchObject(scheduled());
    expect(String(deal().notes)).not.toContain("Crew Member B");
  });
});

describe("POST refusals before any write", () => {
  it("answers 401 signed out, writing nothing", async () => {
    h.user = null;
    const before = JSON.stringify(h.db.tables);
    const res = await post({ action: "cancel", staffed_shift_ids: [602] });
    expect(res.status).toBe(401);
    expect(JSON.stringify(h.db.tables)).toBe(before);
  });

  it("answers 400 with the reason for a body it cannot read, writing nothing", async () => {
    const before = JSON.stringify(h.db.tables);
    const res = await post({ action: "reschedule", event_date: "2026-02-30", event_start_time: "12:00", event_end_time: "13:30", staffed_shift_ids: [602] });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Pick the new date, or tick Date not set yet.");
    expect(JSON.stringify(h.db.tables)).toBe(before);
  });

  it("answers 400 Bad JSON for a body that is not JSON, writing nothing", async () => {
    const before = JSON.stringify(h.db.tables);
    const res = await POST(
      new Request(`https://crm.test/api/deals/${DEAL_ID}/event-change`, { method: "POST", body: "{not json" }),
      { params: { id: String(DEAL_ID) } },
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Bad JSON");
    expect(JSON.stringify(h.db.tables)).toBe(before);
  });

  it("answers 400 for a deal id that is not a number, writing nothing", async () => {
    const before = JSON.stringify(h.db.tables);
    const res = await POST(
      new Request("https://crm.test/api/deals/abc/event-change", {
        method: "POST",
        body: JSON.stringify({ action: "cancel", staffed_shift_ids: [602] }),
      }),
      { params: { id: "abc" } },
    );
    expect(res.status).toBe(400);
    expect(JSON.stringify(h.db.tables)).toBe(before);
  });

  it("answers 500 with the database's message, not 404, when the deal cannot be read, writing nothing", async () => {
    h.db.failReads.deals = "permission denied for table deals";
    const before = JSON.stringify(h.db.tables);
    const res = await post({ action: "cancel", staffed_shift_ids: [602] });
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("permission denied for table deals");
    expect(JSON.stringify(h.db.tables)).toBe(before);
  });

  it("answers 404 for a deal that does not exist", async () => {
    const res = await POST(
      new Request("https://crm.test/api/deals/99999/event-change", {
        method: "POST",
        body: JSON.stringify({ action: "cancel", staffed_shift_ids: [] }),
      }),
      { params: { id: "99999" } },
    );
    expect(res.status).toBe(404);
  });
});

describe("POST reschedule to a new date", () => {
  const body = {
    action: "reschedule",
    event_date: "2026-11-05",
    event_start_time: "13:00",
    event_end_time: "14:30",
    staffed_shift_ids: [602],
  };

  it("writes the deal through an admin client that names the signed-in person, for the deal trace", async () => {
    adminActors.length = 0;
    expect((await post(body)).status).toBe(200);
    expect([...new Set(adminActors)]).toEqual(["crm:manager@example.com"]);
  });

  it("writes the deal, moves the deal's shifts, queues the old event's delete and supersedes stale calendar writes", async () => {
    const res = await post(body);
    expect(res.status).toBe(200);
    const out = await res.json();
    expect(out).toMatchObject({ ok: true, moved: 2, removed: 0 });

    expect(deal()).toMatchObject({
      stage: "Booked Paid",
      event_date: "2026-11-05",
      event_start_time: "13:00",
      event_end_time: "14:30",
      calendar_event_id: null,
      calendar_event_payload_hash: null,
      picklist_docx_path: null,
      day_before_draft_sent_at: null,
      coi_sent_at: null,
      // The start moved from 12:00 to 13:00: the times derived from it go.
      departure_time: null,
      departure_time_derived: null,
      arrival_time: null,
      arrival_time_derived: null,
    });
    expect(String(deal().notes)).toBe(`[2026-10-09] Earlier line.\n${out.noteLine}`);
    expect(out.noteLine).toContain("Logistics times cleared (were departure 10:45, arrival 11:15)");
    expect(out.noteLine).toContain("Thu 2026-10-29 12:00-13:30 to Thu 2026-11-05 13:00-14:30");

    // An hour before 1 PM EST on Nov 5, both of them.
    for (const id of [601, 602]) {
      expect(shift(id)).toMatchObject({
        starts_at: "2026-11-05T17:00:00.000Z",
        ends_at: "2026-11-05T20:30:00.000Z",
      });
    }
    expect(shift(602)!.employee_id).toBe("user-a");
    expect(shift(700)!.starts_at).toBe("2026-10-29T15:00:00+00:00");

    expect(queuedDeletes()).toEqual([
      expect.objectContaining({
        deal_id: DEAL_ID,
        action: "delete",
        event_id: "evt_old_123",
        payload: {},
        new_hash: null,
      }),
    ]);
    const row = (id: number) => queue().find((r) => r.id === id)!;
    expect(row(10).processed_at).toBeTruthy();
    expect(row(10).source).toBe("imap_idle (superseded)");
    expect(row(11).processed_at).toBeNull();
    expect(row(12).processed_at).toBeNull();
  });

  it("supersedes the deal's open create too, and leaves a row the daemon already processed as it was", async () => {
    queue().push(
      // A create queued from the old date's payload: it would recreate the old event.
      { id: 13, deal_id: DEAL_ID, action: "create", event_id: null, processed_at: null, source: "sweep" },
      // A patch the daemon already ran: not re-stamped.
      { id: 14, deal_id: DEAL_ID, action: "patch", event_id: "evt_old_123", processed_at: "2026-10-01T09:00:00", source: "imap_idle" },
    );
    const res = await post(body);
    expect(res.status).toBe(200);
    const row = (id: number) => queue().find((r) => r.id === id)!;
    expect(row(13).processed_at).not.toBeNull();
    expect(row(13).source).toBe("sweep (superseded)");
    expect(row(14)).toMatchObject({ processed_at: "2026-10-01T09:00:00", source: "imap_idle" });
  });

  it("stamps the deal, the shifts it moves and the rows it supersedes with the change's time", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-27T16:00:00Z"));
    try {
      const res = await post(body);
      expect(res.status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
    expect(deal().updated_at).toBe("2026-10-27T16:00:00.000Z");
    expect(shift(601)!.updated_at).toBe("2026-10-27T16:00:00.000Z");
    expect(shift(602)!.updated_at).toBe("2026-10-27T16:00:00.000Z");
    // Naive UTC, the way the daemon stamps a row it processes.
    expect(queue().find((r) => r.id === 10)!.processed_at).toBe("2026-10-27T16:00:00");
    expect(String(deal().notes)).toContain("[2026-10-27] Rescheduled (manager@example.com)");
  });

  it("keeps the logistics times on a date-only change", async () => {
    const res = await post({ ...body, event_start_time: "12:00", event_end_time: "13:30" });
    expect(res.status).toBe(200);
    expect(deal()).toMatchObject({
      event_date: "2026-11-05",
      departure_time: "10:45",
      departure_time_derived: "10:45",
      arrival_time: "11:15",
      arrival_time_derived: "11:15",
    });
  });

  it("clears the live times and still moves the shifts on a database without migration 016's twins", async () => {
    delete deal().departure_time_derived;
    delete deal().arrival_time_derived;
    h.db.missingColumns.deals = ["departure_time_derived", "arrival_time_derived"];
    const res = await post(body);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, moved: 2 });
    expect(deal()).toMatchObject({ event_start_time: "13:00", departure_time: null, arrival_time: null });
    expect(deal()).not.toHaveProperty("departure_time_derived");
    expect(shift(601)!.starts_at).toBe("2026-11-05T17:00:00.000Z");
  });

  it("answers 500, writing nothing, when the retry without the twins fails too", async () => {
    h.db.missingColumns.deals = ["departure_time_derived", "arrival_time_derived"];
    h.db.failWrites.deals = "permission denied for table deals";
    const before = JSON.stringify(h.db.tables);
    const res = await post(body);
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("permission denied for table deals");
    expect(JSON.stringify(h.db.tables)).toBe(before);
  });

  it("queues no calendar delete when the deal had no event", async () => {
    deal().calendar_event_id = null;
    const res = await post(body);
    expect(res.status).toBe(200);
    expect(queuedDeletes()).toEqual([]);
  });

  it("refuses, writing nothing, when the crew changed since the dialog read it", async () => {
    shift(601)!.employee_id = "user-b";
    const before = JSON.stringify(h.db.tables);
    const res = await post(body);
    expect(res.status).toBe(409);
    expect(JSON.stringify(h.db.tables)).toBe(before);
  });

  it("answers 500 with the database's message, writing nothing, when the deal update itself fails", async () => {
    // Not a "The deal was saved" answer: the dialog stays open on it.
    h.db.failWrites.deals = "permission denied for table deals";
    const before = JSON.stringify(h.db.tables);
    const res = await post(body);
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("permission denied for table deals");
    expect(JSON.stringify(h.db.tables)).toBe(before);
  });

  it("refuses a deal at any other stage, writing nothing", async () => {
    deal().stage = "Sent Quote";
    const before = JSON.stringify(h.db.tables);
    const res = await post(body);
    expect(res.status).toBe(409);
    expect(JSON.stringify(h.db.tables)).toBe(before);
  });

  it("says what is left to do by hand when the calendar delete cannot be queued", async () => {
    h.db.failWrites.pending_calendar_actions = "permission denied";
    // The supersede update is the first write to the queue; let it through
    // by removing the open patch, so the failure lands on the insert.
    h.db.tables.pending_calendar_actions = [];
    const res = await post(body);
    expect(res.status).toBe(500);
    const out = await res.json();
    expect(out.error).toContain("The deal was saved, but the old calendar event (evt_old_123) could not be queued for deletion");
    expect(deal().event_date).toBe("2026-11-05");
    expect(shift(601)!.starts_at).toBe("2026-11-05T17:00:00.000Z");
  });

  it("saves the deal and says the old date's queued calendar writes must be cleared by hand when superseding them fails", async () => {
    // The open patch (row 10) is there; superseding runs after the deal is
    // saved, so its failure is reported, not fatal, and the deal is already
    // written (the source of truth).
    h.db.failWrites.pending_calendar_actions = "permission denied";
    const res = await post(body);
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe(
      "The deal was saved, but the old date's queued calendar writes could not be superseded (permission denied); they may recreate the old event — mark them done in pending_calendar_actions by hand.",
    );
    expect(deal()).toMatchObject({ event_date: "2026-11-05", event_start_time: "13:00", calendar_event_id: null });
    expect(shift(601)!.starts_at).toBe("2026-11-05T17:00:00.000Z");
    // The supersede UPDATE failed, so the open patch is left unprocessed.
    expect(queue().find((r) => r.id === 10)!.processed_at).toBeNull();
  });

  it("saves the deal and says the old date's queued calendar writes must be cleared by hand when they cannot be read", async () => {
    h.db.failReads.pending_calendar_actions = "permission denied";
    const res = await post(body);
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe(
      "The deal was saved, but the old date's queued calendar writes could not be superseded (permission denied); they may recreate the old event — mark them done in pending_calendar_actions by hand.",
    );
    expect(deal().event_date).toBe("2026-11-05");
    expect(queue().find((r) => r.id === 10)!.processed_at).toBeNull();
  });

  it("says which shift to move by hand when one cannot be moved, and still moves the rest", async () => {
    // The first write to shifts is the move of 601.
    h.db.failWrites.shifts = "permission denied";
    const res = await post(body);
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe(
      "The deal was saved, but shift 601 did not move (permission denied); move it on the Schedule page.",
    );
    expect(deal().event_date).toBe("2026-11-05");
    expect(shift(601)!.starts_at).toBe("2026-10-29T15:00:00+00:00");
    expect(shift(602)!.starts_at).toBe("2026-11-05T17:00:00.000Z");
  });
});

describe("POST reschedule of a deal whose date was not set", () => {
  it("gives it the new date and leaves its shifts where they were", async () => {
    deal().event_date = null;
    deal().calendar_event_id = null;
    const res = await post({
      action: "reschedule",
      event_date: "2026-11-05",
      event_start_time: "13:00",
      event_end_time: "14:30",
      staffed_shift_ids: [602],
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, moved: 0, removed: 0 });
    expect(deal()).toMatchObject({ event_date: "2026-11-05", event_start_time: "13:00", event_end_time: "14:30" });
    expect(String(deal().notes)).toContain("2 crew shifts left where they were: the deal had no date to move them from.");
    expect(shift(601)!.starts_at).toBe("2026-10-29T15:00:00+00:00");
    expect(queuedDeletes()).toEqual([]);
  });
});

describe("POST reschedule, date not set yet", () => {
  it("clears the date, keeps the times, removes the deal's shifts and queues the old event's delete", async () => {
    const res = await post({ action: "reschedule", date_not_set: true, staffed_shift_ids: [602] });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, moved: 0, removed: 2 });
    expect(deal()).toMatchObject({
      stage: "Booked Paid",
      event_date: null,
      event_start_time: "12:00",
      event_end_time: "13:30",
      calendar_event_id: null,
      calendar_event_payload_hash: null,
      picklist_docx_path: null,
      day_before_draft_sent_at: null,
      departure_time: null,
      departure_time_derived: null,
      arrival_time: null,
      arrival_time_derived: null,
    });
    expect(String(deal().notes)).toContain("Rescheduled, new date not set (manager@example.com). Was Thu 2026-10-29 12:00-13:30.");
    expect(h.db.tables.shifts.map((s) => s.id)).toEqual([700]);
    expect(queuedDeletes()).toHaveLength(1);
    expect(queuedDeletes()[0].event_id).toBe("evt_old_123");
  });

  it("supersedes the deal's open calendar patch, so the old date's payload cannot recreate the event", async () => {
    const res = await post({ action: "reschedule", date_not_set: true, staffed_shift_ids: [602] });
    expect(res.status).toBe(200);
    const row = (id: number) => queue().find((r) => r.id === id)!;
    expect(row(10)).toMatchObject({ source: "imap_idle (superseded)" });
    expect(row(10).processed_at).not.toBeNull();
    expect(row(11).processed_at).toBeNull();
  });
});

describe("POST cancel", () => {
  it("moves the deal to Closed Lost, removes the deal's shifts and queues the old event's delete", async () => {
    const res = await post({ action: "cancel", staffed_shift_ids: [602] });
    expect(res.status).toBe(200);
    expect(deal()).toMatchObject({
      stage: "Closed Lost",
      is_active: 0,
      payment_status: "Paid in Full",
      event_date: "2026-10-29",
      calendar_event_id: null,
      calendar_event_payload_hash: null,
    });
    expect(String(deal().notes)).toContain("Paid $515.20; any refund is done by hand in Square.");
    expect(h.db.tables.shifts.map((s) => s.id)).toEqual([700]);
    expect(queuedDeletes()).toHaveLength(1);
  });

  it("logs the move under the signed-in login, as every other stage move is", async () => {
    const res = await post({ action: "cancel", staffed_shift_ids: [602] });
    expect(res.status).toBe(200);
    const rows = h.db.tables.deal_events.map((e) => [e.field, e.old_value, e.new_value, e.actor, e.source]);
    expect(rows).toEqual([
      ["stage", "Booked Paid", "Closed Lost", "crm:manager@example.com", "crm-app"],
      ["is_active", "1", "0", "crm:manager@example.com", "crm-app"],
    ]);
  });

  it("says the history is missing and still finishes the cancel when the log cannot be written", async () => {
    h.db.failWrites.deal_events = "permission denied";
    const res = await post({ action: "cancel", staffed_shift_ids: [602] });
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe(
      "The deal was saved, but the stage change is not in the deal's history (permission denied).",
    );
    expect(deal()).toMatchObject({ stage: "Closed Lost", calendar_event_id: null });
    expect(h.db.tables.shifts.map((s) => s.id)).toEqual([700]);
    expect(queuedDeletes()).toHaveLength(1);
  });

  it("writes nothing else when the stage cannot be moved", async () => {
    h.db.failWrites.deals = "permission denied";
    const res = await post({ action: "cancel", staffed_shift_ids: [602] });
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("permission denied");
    expect(deal()).toMatchObject({ stage: "Booked Paid", calendar_event_id: "evt_old_123" });
    expect(h.db.tables.shifts).toHaveLength(3);
    expect(queuedDeletes()).toHaveLength(0);
  });

  it("says what is left when the stage moved and the rest of the deal could not be written", async () => {
    const realFrom = h.db;
    const store = supabaseEventChangeStore(
      fakeClient(realFrom, () => h.user) as never,
      fakeClient(realFrom, () => h.user) as never,
    );
    const failing = { ...store, updateDealIfUnchanged: async () => false };
    const { applyEventChange } = await import("@/lib/eventChange");
    const result = await applyEventChange(
      failing,
      DEAL_ID,
      { ok: true, request: { kind: "cancel" }, staffedShiftIds: [602] } as never,
      { now: new Date("2026-10-27T15:00:00Z"), actor: "manager@example.com" },
    );
    expect(result).toMatchObject({ ok: false, status: 500 });
    const error = (result as { error: string }).error;
    expect(error).toContain("The deal was saved at Closed Lost, but nothing else was done (the deal changed at the same moment).");
    expect(error).toContain("Remove the calendar event (evt_old_123), the crew shifts (601, 602), and add the note by hand: ");
    expect(deal().stage).toBe("Closed Lost");
    expect(h.db.tables.shifts).toHaveLength(3);
  });

  it("supersedes the deal's open calendar create, so a cancelled event is not recreated", async () => {
    queue().push({ id: 13, deal_id: DEAL_ID, action: "create", event_id: null, processed_at: null, source: "sweep" });
    const res = await post({ action: "cancel", staffed_shift_ids: [602] });
    expect(res.status).toBe(200);
    const row = (id: number) => queue().find((r) => r.id === id)!;
    expect(row(13)).toMatchObject({ source: "sweep (superseded)" });
    expect(row(13).processed_at).not.toBeNull();
    expect(row(10)).toMatchObject({ source: "imap_idle (superseded)" });
    // Another deal's open create is not touched.
    expect(row(12)).toMatchObject({ processed_at: null, source: "imap_idle" });
  });

  it("names the actor as unknown in the note when the signed-in user has no email", async () => {
    h.user = { id: "manager-1" };
    const res = await post({ action: "cancel", staffed_shift_ids: [602] });
    expect(res.status).toBe(200);
    expect(String(deal().notes)).toContain("Event cancelled (unknown): Thu 2026-10-29 12:00-13:30");
  });

  it("says which shifts to remove by hand when they cannot be removed", async () => {
    h.db.failWrites.shifts = "permission denied";
    const res = await post({ action: "cancel", staffed_shift_ids: [602] });
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe(
      "The deal was saved, but the crew shifts (601, 602) were not removed (permission denied); remove them on the Schedule page.",
    );
    expect(deal().stage).toBe("Closed Lost");
    expect(h.db.tables.shifts.map((s) => s.id)).toEqual([601, 602, 700]);
  });

  it("refuses when someone was put on the crew after the dialog opened", async () => {
    const res = await post({ action: "cancel", staffed_shift_ids: [] });
    expect(res.status).toBe(409);
    expect(deal().stage).toBe("Booked Paid");
    expect(h.db.tables.shifts).toHaveLength(3);
  });
});

describe("the store's guards against a row that changed or is not the deal's", () => {
  it("writes nothing when the deal's date or calendar event changed since it was read", async () => {
    const store = supabaseEventChangeStore(fakeClient(h.db, () => h.user) as never, fakeClient(h.db, () => h.user) as never);
    const read = (await store.readDeal(DEAL_ID))!;
    deal().calendar_event_id = "evt_made_by_the_daemon";
    expect(await store.updateDealIfUnchanged(read, { event_date: null })).toBe(false);
    expect(deal().event_date).toBe("2026-10-29");

    deal().calendar_event_id = "evt_old_123";
    deal().event_date = "2026-10-30";
    expect(await store.updateDealIfUnchanged(read, { event_date: null })).toBe(false);

    deal().event_date = "2026-10-29";
    deal().stage = "Booked Unpaid";
    expect(await store.updateDealIfUnchanged(read, { event_date: null })).toBe(false);
    expect(deal().event_date).toBe("2026-10-29");

    deal().stage = "Booked Paid";
    expect(await store.updateDealIfUnchanged(read, { event_date: null })).toBe(true);
    expect(deal().event_date).toBeNull();
  });

  it("refuses to move a shift that is not on the deal, leaving it where it was", async () => {
    const store = supabaseEventChangeStore(fakeClient(h.db, () => h.user) as never, fakeClient(h.db, () => h.user) as never);
    await expect(
      store.moveShift(DEAL_ID, { id: 700, starts_at: "2026-11-05T17:00:00.000Z", ends_at: "2026-11-05T20:30:00.000Z" }, "2026-10-27T16:00:00.000Z"),
    ).rejects.toThrow("the shift is no longer on this deal");
    expect(shift(700)!.starts_at).toBe("2026-10-29T15:00:00+00:00");
  });

  it("leaves a calendar row the daemon processed after the read as the daemon stamped it", async () => {
    // The daemon drains row 10 between the store's read of the open rows and
    // its update of them: the daemon's stamp stands, not "(superseded)".
    const base = fakeClient(h.db, () => h.user);
    const racing = {
      ...base,
      from(table: string) {
        const b = base.from(table);
        if (table !== "pending_calendar_actions") return b;
        const update = b.update.bind(b);
        b.update = (p) => {
          Object.assign(queue().find((r) => r.id === 10)!, { processed_at: "2026-10-27T15:59:00" });
          return update(p);
        };
        return b;
      },
    };
    const store = supabaseEventChangeStore(racing as never, fakeClient(h.db, () => h.user) as never);
    await store.supersedeOpenCalendarWrites(DEAL_ID, "2026-10-27T16:00:00");
    expect(queue().find((r) => r.id === 10)).toMatchObject({ processed_at: "2026-10-27T15:59:00", source: "imap_idle" });
  });

  it("removes only the deal's own shifts, even when handed another deal's shift id", async () => {
    const store = supabaseEventChangeStore(fakeClient(h.db, () => h.user) as never, fakeClient(h.db, () => h.user) as never);
    await store.deleteShifts(DEAL_ID, [601, 700]);
    expect(h.db.tables.shifts.map((s) => s.id)).toEqual([602, 700]);
  });

  it("refuses with 409, removing no shifts and queuing no delete, when the deal changes between the read and the write", async () => {
    // A store whose read is stale: the row changes between the read and the write.
    const { applyEventChange } = await import("@/lib/eventChange");
    const store = supabaseEventChangeStore(fakeClient(h.db, () => h.user) as never, fakeClient(h.db, () => h.user) as never);
    const staleRead = store.readDeal.bind(store);
    store.readDeal = async (id) => {
      const d = await staleRead(id);
      deal().calendar_event_id = "evt_made_by_the_daemon";
      return d;
    };
    const r = await applyEventChange(store, DEAL_ID, { request: { kind: "reschedule_tbd" }, staffedShiftIds: [602] }, {
      now: new Date("2026-10-27T16:00:00Z"),
      actor: "manager@example.com",
    });
    expect(r).toMatchObject({ ok: false, status: 409 });
    expect(deal().event_date).toBe("2026-10-29");
    expect(h.db.tables.shifts).toHaveLength(3);
    expect(queuedDeletes()).toEqual([]);
    // Superseding runs only after a successful update, so a refused change
    // leaves the deal's open calendar patch (row 10) to run: the 409 is
    // write-free.
    expect(queue().find((r) => r.id === 10)!.processed_at).toBeNull();
  });
});
