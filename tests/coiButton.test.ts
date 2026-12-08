// What the deal page shows for a COI (withers-ventures-home #795): one
// Certificate of Insurance button in place of the old panel, and the popup it
// opens. Rendered to static markup (no DOM in this test environment), so
// effects and handlers do not run; the Supabase browser client is stubbed and
// nothing in a first render calls it. The rules behind every line are unit
// tested in tests/coi.test.ts and tests/coiRequests.test.ts.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import CoiButton, { CoiDialog } from "@/components/CoiButton";
import DealDetailDrawer from "@/components/DealDetailDrawer";
import type { CoiLoad } from "@/lib/coiRequests";
import type { CoiRequestRow } from "@/lib/coi";
import type { Deal } from "@/lib/types";

vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({}) }));

function mkDeal(overrides: Partial<Deal> = {}): Deal {
  const base: Partial<Deal> = {
    id: 1,
    stage: "Booked Paid",
    company: "Synthetic Co",
    contact_first_name: "Test",
    contact_last_name: "Person",
    event_date: "2099-06-01",
    venue_name: "Fernbrook Gardens",
    venue_address: "400 Sample Mill Road, Fernbrook, PA Suite 210 18999",
    coi_required: 1,
    coi_sent_at: null,
  };
  return { ...base, ...overrides } as Deal;
}

function button(deal: Deal, open = false): string {
  return renderToStaticMarkup(
    createElement(CoiButton, { deal, open, onOpenChange: () => {} }),
  );
}

function dialog(deal: Deal, load: CoiLoad | null): string {
  return renderToStaticMarkup(
    createElement(CoiDialog, { deal, load, onClose: () => {}, onChanged: async () => {} }),
  );
}

function row(overrides: Partial<CoiRequestRow> = {}): CoiRequestRow {
  return {
    id: 7,
    deal_id: 1,
    status: "pending",
    answers: {} as CoiRequestRow["answers"],
    requested_by: "staff@example.com",
    requested_at: "2026-12-08T15:00:00Z",
    claimed_at: null,
    submitted_at: null,
    hartford_outcome: null,
    certificate_message_id: null,
    certificate_received_at: null,
    draft_message_id: null,
    drafted_at: null,
    error: null,
    attempts: 0,
    updated_at: "2026-12-08T15:00:00Z",
    ...overrides,
  };
}

describe("the deal drawer's COI button", () => {
  it("replaces the old panel with one button on a deal that needs a certificate", () => {
    const html = renderToStaticMarkup(
      createElement(DealDetailDrawer, { deal: mkDeal(), onClose: () => {} }),
    );
    expect(html).toContain(">Certificate of Insurance</button>");
    expect(html).not.toContain("Copy whole request");
    expect(html).not.toContain("Open Hartford portal");
  });

  it("is absent when the deal needs no certificate", () => {
    expect(button(mkDeal({ coi_required: 0 }))).toBe("");
  });

  it("is red while needed and green once sent", () => {
    expect(button(mkDeal())).toContain("bg-rose-500/20");
    const sent = button(mkDeal({ coi_sent_at: "2026-12-01T15:00:00Z" }));
    expect(sent).toContain("bg-emerald-500/20");
    expect(sent).toContain("Certificate of Insurance: sent");
  });

  it("opens the popup only when the drawer says so", () => {
    expect(button(mkDeal())).not.toContain('role="dialog"');
    expect(button(mkDeal(), true)).toContain('role="dialog"');
  });
});

describe("the COI popup", () => {
  it("shows Hartford's fields pre-filled from the deal, and the short how-it-works line", () => {
    const html = dialog(mkDeal(), { state: "ready", latest: null });
    expect(html).toContain('value="Fernbrook Gardens"');
    expect(html).toContain('value="400 Sample Mill Road Suite 210"');
    expect(html).toContain('value="Fernbrook"');
    expect(html).toContain('<option value="PA" selected="">PA</option>');
    expect(html).toContain('value="18999"');
    expect(html).toContain("17/39");
    expect(html).toContain("the certificate comes back to admin@");
    expect(html).toContain("Nothing goes to the customer until you send the draft reply yourself.");
    expect(html).toContain("No certificate requested for this deal yet.");
    // Ready to go: Request COI is live, and Mark COI sent is offered.
    expect(html).toMatch(/<button type="button"[^>]*class="[^"]*sky[^"]*">Request COI<\/button>/);
    expect(html).not.toMatch(/disabled=""[^>]*>Request COI/);
    expect(html).toContain("Mark COI sent");
  });

  it("lists what is missing and keeps Request COI off when the deal has no address", () => {
    const html = dialog(mkDeal({ venue_address: null }), { state: "ready", latest: null });
    expect(html).toContain("Street address is empty.");
    expect(html).toMatch(/disabled=""[^>]*>Request COI/);
  });

  it("flags a holder name line over 39 characters", () => {
    // Ten 14-letter words need five lines; the last three stay on line 3.
    const name = Array(10).fill("Abcdefghijklmn").join(" ");
    const html = dialog(mkDeal({ venue_name: name }), { state: "ready", latest: null });
    expect(html).toContain('flex-1 border-rose-500"');
    expect(html).toContain("89/39");
    expect(html).toContain("Holder name line 3 has 89 characters; Hartford takes 39.");
    expect(html).toMatch(/disabled=""[^>]*>Request COI/);
  });

  it("still opens with the fields and Mark COI sent before migration 015, and says requesting is off", () => {
    const html = dialog(mkDeal(), { state: "not_set_up" });
    expect(html).toContain("Requesting from here is not switched on yet.");
    expect(html).toContain('value="Fernbrook Gardens"');
    expect(html).toContain("Mark COI sent");
    expect(html).toMatch(/disabled=""[^>]*>Request COI/);
  });

  it("says it is loading, and shows a read error", () => {
    expect(dialog(mkDeal(), null)).toContain("Loading the request…");
    expect(dialog(mkDeal(), { state: "error", message: "permission denied" })).toContain(
      "Couldn’t read the request: permission denied",
    );
  });

  it("shows an open request's progress with a Cancel, and keeps Request COI off", () => {
    const html = dialog(mkDeal(), {
      state: "ready",
      latest: row({ status: "waiting_certificate", submitted_at: "2026-12-08T15:01:00Z", hartford_outcome: "review" }),
    });
    expect(html).toContain("Hartford is reviewing the wording; this can take hours to days.");
    expect(html).toContain("Cancel this request");
    expect(html).toMatch(/disabled=""[^>]*>Request COI/);
  });

  it("offers no Cancel once the Dell has drafted the reply", () => {
    const html = dialog(mkDeal(), { state: "ready", latest: row({ status: "drafted" }) });
    expect(html).toContain("open Gmail Drafts, check it, send it");
    expect(html).not.toContain("Cancel this request");
  });

  it("warns when the event is close", () => {
    // Noon in Philadelphia on 2026-12-08: the clock is the boundary, pinned.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-08T17:00:00Z"));
    try {
      expect(dialog(mkDeal({ event_date: "2026-12-11" }), null)).toContain("The event is in 3 days:");
      expect(dialog(mkDeal({ event_date: "2026-12-09" }), null)).toContain("The event is in 1 day:");
      expect(dialog(mkDeal({ event_date: "2026-12-08" }), null)).toContain("The event is today:");
      expect(dialog(mkDeal({ event_date: "2026-12-23" }), null)).not.toContain("The event is");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the sent mark with Undo instead of Mark COI sent", () => {
    const html = dialog(mkDeal({ coi_sent_at: "2026-12-01T15:00:00Z" }), null);
    expect(html).toContain("Marked sent ");
    expect(html).toContain(">Undo</button>");
    expect(html).not.toContain("Mark COI sent");
    expect(dialog(mkDeal({ coi_sent_at: " " }), null)).toContain("Mark COI sent");
  });
});
