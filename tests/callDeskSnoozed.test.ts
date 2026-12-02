// The call desk and snoozed deals (withers-ventures-home #777): a prospect
// leaves the call queue only when every deal they have in progress is
// snoozed. A search still finds them, greyed.

import type { SupabaseClient } from "@supabase/supabase-js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  loadSnoozedEmails,
  markSnoozed,
  queueRowShows,
  snoozedEmails,
  type InProgressDeal,
} from "@/lib/callDesk/snoozed";
import type { CallDeskRow } from "@/lib/callDesk/types";
import { ProspectCard, ProspectTableRow, type RowHandlers } from "@/components/callDesk/QueueRow";
import { fakeClient, makeFakeDb, type FakeDb } from "./support/fakeSupabase";

const TODAY = "2026-12-01";

const d = (email: string, stage: string, snoozed_until: string | null = null): InProgressDeal => ({
  contact_email: email,
  stage,
  snoozed_until,
});

describe("snoozedEmails", () => {
  it("names a customer whose only deal in progress is snoozed", () => {
    expect(snoozedEmails([d("a@x.org", "Open", "2026-12-10")], TODAY)).toEqual(
      new Set(["a@x.org"]),
    );
  });

  it("keeps a customer with another deal in progress awake (two Spin events)", () => {
    expect(
      snoozedEmails(
        [d("spin@x.org", "Open", "2027-03-01"), d("spin@x.org", "Sent Quote")],
        TODAY,
      ),
    ).toEqual(new Set());
  });

  it("keeps them awake whichever order their deals come in", () => {
    expect(
      snoozedEmails(
        [d("spin@x.org", "Sent Quote"), d("spin@x.org", "Open", "2027-03-01")],
        TODAY,
      ),
    ).toEqual(new Set());
  });

  it("keeps a customer whose snooze has reached its wake date", () => {
    expect(snoozedEmails([d("a@x.org", "Open", TODAY)], TODAY)).toEqual(new Set());
  });

  it("matches emails whatever their case and padding", () => {
    expect(
      snoozedEmails(
        [d(" A@X.org", "Open", "2026-12-10"), d("a@x.org", "Open", "2026-12-20")],
        TODAY,
      ),
    ).toEqual(new Set(["a@x.org"]));
    expect(
      snoozedEmails([d("A@x.org", "Open", "2026-12-10"), d("a@x.org ", "Quote Review")], TODAY),
    ).toEqual(new Set());
  });

  it("ignores deals with no email", () => {
    expect(snoozedEmails([d("", "Open", "2026-12-10")], TODAY)).toEqual(new Set());
    expect(
      snoozedEmails([{ contact_email: null, stage: "Open", snoozed_until: "2026-12-10" }], TODAY),
    ).toEqual(new Set());
  });
});

const row = (prospect_id: number, email: string | null, name = "Synthetic") =>
  ({ prospect_id, email, name, company: null, phone: "2155550100" }) as CallDeskRow;

describe("markSnoozed", () => {
  it("marks the rows whose email is snoozed, by normalised email", () => {
    const out = markSnoozed([row(1, "A@x.org"), row(2, "b@x.org"), row(3, null)], new Set(["a@x.org"]));
    expect(out.map((r) => r.snoozed)).toEqual([true, false, false]);
  });
});

describe("queueRowShows", () => {
  it("hides a snoozed row with no search, shows it with one", () => {
    const r = { ...row(1, "a@x.org"), snoozed: true };
    expect(queueRowShows(r, "")).toBe(false);
    expect(queueRowShows(r, "  ")).toBe(false);
    expect(queueRowShows(r, "syn")).toBe(true);
  });

  it("always shows an awake row", () => {
    expect(queueRowShows(row(1, "a@x.org"), "")).toBe(true);
  });
});

// The deals table the two reads run against: the in-memory supabase fake,
// which applies each filter to the rows the way PostgREST would.
type DealRow = InProgressDeal & { id: number; archived: number };

let nextId = 0;
const dealRow = (
  contact_email: string | null,
  stage: string,
  snoozed_until: string | null = null,
  archived = 0,
): DealRow => ({ id: ++nextId, contact_email, stage, snoozed_until, archived });

function dealsDb(rows: DealRow[]): FakeDb {
  const db = makeFakeDb();
  db.tables.deals = rows;
  return db;
}

const load = (db: FakeDb) =>
  loadSnoozedEmails(fakeClient(db, () => null) as unknown as SupabaseClient, TODAY);

describe("loadSnoozedEmails", () => {
  it("names a customer whose only deal in progress is snoozed, not one with another in progress", async () => {
    const db = dealsDb([
      dealRow("a@x.org", "Open", "2026-12-10"),
      dealRow("b@x.org", "Open", "2026-12-10"),
      dealRow("b@x.org", "Sent Quote"),
      dealRow("c@x.org", "Open"),
    ]);
    expect(await load(db)).toEqual(new Set(["a@x.org"]));
  });

  it("counts a snoozed Sent Quote deal as snoozed (#783)", async () => {
    const db = dealsDb([
      dealRow("a@x.org", "Sent Quote", "2026-12-10"),
      dealRow("b@x.org", "Sent Quote", "2026-12-10"),
      dealRow("b@x.org", "Open", "2026-12-20"),
      dealRow("c@x.org", "Sent Quote", "2026-12-10"),
      dealRow("c@x.org", "Open"),
    ]);
    expect(await load(db)).toEqual(new Set(["a@x.org", "b@x.org"]));
  });

  it("does not count archived or closed deals as in progress", async () => {
    const db = dealsDb([
      dealRow("a@x.org", "Open", "2026-12-10"),
      dealRow("a@x.org", "Sent Quote", null, 1),
      dealRow("a@x.org", "Closed Lost"),
      dealRow("a@x.org", "Event Complete"),
    ]);
    expect(await load(db)).toEqual(new Set(["a@x.org"]));
  });

  it("does not take a customer off the desk for an archived snoozed deal", async () => {
    const db = dealsDb([dealRow("a@x.org", "Open", "2026-12-10", 1)]);
    expect(await load(db)).toEqual(new Set());
  });

  it("finds the customer's other deals whatever the case of their email", async () => {
    const db = dealsDb([
      dealRow("a@x.org", "Open", "2026-12-10"),
      dealRow("A@X.ORG", "Sent Quote"),
    ]);
    expect(await load(db)).toEqual(new Set());
  });

  it("finds the customer's other deals with a padded email", async () => {
    const db = dealsDb([
      dealRow("a@x.org", "Open", "2026-12-10"),
      dealRow(" a@x.org ", "Sent Quote"),
    ]);
    expect(await load(db)).toEqual(new Set());
  });

  it("does not keep a customer on the desk for another email the wider match finds", async () => {
    const db = dealsDb([
      dealRow("a@x.org", "Open", "2026-12-10"),
      dealRow("ba@x.org", "Sent Quote"),
    ]);
    expect(await load(db)).toEqual(new Set(["a@x.org"]));
  });

  it("leaves a quoted email the wider match finds awake, naming only the emails asked about", async () => {
    // x"a@x.org cannot be asked about (see the double-quote case below), but
    // the %a@x.org% match still brings back its asleep deal.
    const db = dealsDb([
      dealRow("a@x.org", "Open", "2026-12-10"),
      dealRow('x"a@x.org', "Open", "2026-12-10"),
    ]);
    expect(await load(db)).toEqual(new Set(["a@x.org"]));
  });

  it("names nobody when nothing is asleep today", async () => {
    const db = dealsDb([dealRow("a@x.org", "Open", TODAY), dealRow("b@x.org", "Open", "2026-11-01")]);
    expect(await load(db)).toEqual(new Set());
  });

  it("names nobody when the first read fails, so no one vanishes from the desk", async () => {
    const db = dealsDb([dealRow("a@x.org", "Open", "2026-12-10")]);
    db.failReads.deals = "boom";
    expect(await load(db)).toEqual(new Set());
  });

  it("names nobody when the second read fails", async () => {
    const db = dealsDb([dealRow("a@x.org", "Open", "2026-12-10")]);
    db.failReads.deals = "boom";
    db.failReadsAfter.deals = 1;
    expect(await load(db)).toEqual(new Set());
  });

  it("leaves a blank email or one holding a double quote awake, and still names the rest", async () => {
    const db = dealsDb([
      dealRow(" ", "Open", "2026-12-10"),
      dealRow(null, "Open", "2026-12-10"),
      dealRow('odd"@x.org', "Open", "2026-12-10"),
      dealRow("a@x.org", "Open", "2026-12-10"),
    ]);
    expect(await load(db)).toEqual(new Set(["a@x.org"]));
  });
});

// How a snoozed prospect looks when a search brings them back on the desk:
// greyed, with a title saying why. Rendered to static markup.
describe("a snoozed prospect's row on the desk", () => {
  const handlers: RowHandlers = {
    callerEmail: "caller@example.org",
    onCall: () => {},
    onLogOutcome: () => {},
    onNote: () => {},
    onRefresh: () => {},
    onFacetTap: () => {},
    onRecordingUploaded: () => {},
    onReopen: () => {},
  };
  const props = (snoozed: boolean) => ({
    row: { ...row(1, "a@x.org"), snoozed },
    pendingEventId: null,
    blockReason: null,
    risk: null,
    recordingEventId: null,
    expanded: false,
    onToggle: () => {},
    handlers,
  });
  const WHY = 'title="Every deal in progress for this prospect is snoozed"';

  it.each([
    ["card", ProspectCard],
    ["table row", ProspectTableRow],
  ] as const)("the %s is greyed and says why", (_name, Row) => {
    const asleep = renderToStaticMarkup(createElement(Row, props(true)));
    expect(asleep).toMatch(new RegExp(`^<[a-z]+ class="[^"]*opacity-50"[^>]*${WHY}`));
    const awake = renderToStaticMarkup(createElement(Row, props(false)));
    expect(awake).not.toContain("opacity-50");
    expect(awake).not.toContain(WHY);
  });
});
