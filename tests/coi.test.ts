// COI logic — the pure half (bj-finance #343, withers-ventures-home #795).
//
// These are the rules a reviewer has to trust without running the app: what
// state a deal's COI is in, what Hartford's form is pre-filled with, what
// stops a request, and what the button and popup say about its progress. The status window is deliberately identical to the production
// conformance check `revive.coi_required_unsent` in Catering-Manager
// health/conformance.sql, so these tests also pin that agreement.

import { describe, expect, it } from "vitest";
import type { Deal } from "@/lib/types";
import {
  buildCoiAnswers,
  buildCoiSentPatch,
  canCancelCoiRequest,
  coiAddressFromDeal,
  coiAnswerProblems,
  coiButton,
  coiProgressLines,
  coiStatus,
  COI_URGENT_WINDOW_DAYS,
  CUSTOM_WORDING,
  daysUntil,
  finalizeCoiAnswers,
  isOpenCoiRequest,
  isUsState,
  JOB_DESCRIPTION_WORDING,
  normalizeZip,
  parseUsAddress,
  withHolderLine,
  withWording,
  wrapHolderName,
  type CoiAnswers,
  type CoiRequestRow,
} from "@/lib/coi";
import { easternTodayYmd } from "@/lib/dateFormat";

// A deal with everything nulled — override only what a test cares about.
function mkDeal(overrides: Partial<Deal> = {}): Deal {
  const base: Partial<Deal> = {
    id: 1,
    stage: "Booked Paid",
    company: null,
    contact_first_name: null,
    contact_last_name: null,
    contact_email: null,
    contact_phone: null,
    event_date: null,
    event_start_time: null,
    event_end_time: null,
    event_type: null,
    event_name: null,
    venue_name: null,
    venue_address: null,
    guest_count: null,
    tax_exempt: 0,
    is_outdoor: 0,
    coi_required: null,
    coi_sent_at: null,
    billing_street: null,
    billing_city: null,
    billing_state: null,
    billing_zip: null,
    notes: null,
    created_at: "2026-09-01T00:00:00Z",
    updated_at: "2026-09-01T00:00:00Z",
  };
  return { ...base, ...overrides } as Deal;
}

const TODAY = "2026-09-25";

describe("daysUntil", () => {
  it("counts whole days forward", () => {
    expect(daysUntil("2026-09-30", TODAY)).toBe(5);
  });
  it("is 0 on the event day", () => {
    expect(daysUntil("2026-09-25", TODAY)).toBe(0);
  });
  it("goes negative for past events", () => {
    expect(daysUntil("2026-09-20", TODAY)).toBe(-5);
  });
  it("returns null on an unparseable or missing date", () => {
    expect(daysUntil(null, TODAY)).toBeNull();
    expect(daysUntil("soon", TODAY)).toBeNull();
  });
  it("returns null when today itself is unparseable, not a day count", () => {
    expect(daysUntil("2026-09-30", "")).toBeNull();
    expect(daysUntil("2026-09-30", "not-a-date")).toBeNull();
  });
});

describe("coiStatus", () => {
  it("is not_required when the flag is unset", () => {
    expect(coiStatus(mkDeal({ coi_required: null }), TODAY)).toBe("not_required");
    expect(coiStatus(mkDeal({ coi_required: 0 }), TODAY)).toBe("not_required");
  });

  it("counts only coi_required = 1 as required, as the prod check does", () => {
    // The prod check reads `coi_required = 1`; any other stored value is not a
    // requirement there, so it must not raise a badge here either.
    const d = mkDeal({ coi_required: 2, event_date: "2026-09-26" });
    expect(coiStatus(d, TODAY)).toBe("not_required");
  });

  it("is sent once coi_sent_at is stamped, whatever the date", () => {
    const d = mkDeal({
      coi_required: 1,
      coi_sent_at: "2026-09-24T15:00:00Z",
      event_date: "2026-09-26",
    });
    expect(coiStatus(d, TODAY)).toBe("sent");
  });

  it("treats a blank coi_sent_at as unsent", () => {
    const d = mkDeal({ coi_required: 1, coi_sent_at: "   ", event_date: "2026-12-01" });
    expect(coiStatus(d, TODAY)).toBe("needed");
  });

  it("is needed_urgent inside the 14-day window (matches the prod check)", () => {
    // The prod check's window is 14 days, written here as the spec's literal:
    // comparing against COI_URGENT_WINDOW_DAYS would move with the constant
    // and could never catch the CRM drifting from the instrument.
    expect(COI_URGENT_WINDOW_DAYS).toBe(14);
    const edge = mkDeal({ coi_required: 1, event_date: "2026-10-09" }); // +14d
    expect(coiStatus(edge, TODAY)).toBe("needed_urgent");
    const today = mkDeal({ coi_required: 1, event_date: TODAY });
    expect(coiStatus(today, TODAY)).toBe("needed_urgent");
  });

  it("is needed (not urgent) beyond 14 days or in the past", () => {
    const far = mkDeal({ coi_required: 1, event_date: "2026-10-10" }); // +15d
    expect(coiStatus(far, TODAY)).toBe("needed");
    const past = mkDeal({ coi_required: 1, event_date: "2026-09-20" });
    expect(coiStatus(past, TODAY)).toBe("needed");
    const undated = mkDeal({ coi_required: 1, event_date: null });
    expect(coiStatus(undated, TODAY)).toBe("needed");
  });
});

describe("easternTodayYmd, the today COI status is measured from", () => {
  it("is still yesterday in Philadelphia late in the evening (UTC already tomorrow)", () => {
    // 02:30 UTC on Sep 26 is 10:30 PM EDT on Sep 25.
    expect(easternTodayYmd(new Date("2026-09-26T02:30:00Z"))).toBe("2026-09-25");
  });
  it("rolls over at Eastern midnight, not UTC midnight", () => {
    // 04:30 UTC on Sep 26 is 12:30 AM EDT on Sep 26.
    expect(easternTodayYmd(new Date("2026-09-26T04:30:00Z"))).toBe("2026-09-26");
  });
});

describe("coiStatus window edges", () => {
  it("drops out of urgent the day after the event", () => {
    const yesterday = mkDeal({ coi_required: 1, event_date: "2026-09-24" });
    expect(coiStatus(yesterday, TODAY)).toBe("needed");
  });
});

describe("buildCoiSentPatch — the write contract the panel applies", () => {
  it("stamps coi_sent_at with the sent time and updated_at with the write time", () => {
    // Distinct instants, so a patch that swapped the two arguments fails.
    expect(
      buildCoiSentPatch("2026-10-04T15:30:00.000Z", "2026-10-04T15:31:07.000Z"),
    ).toEqual({
      coi_sent_at: "2026-10-04T15:30:00.000Z",
      updated_at: "2026-10-04T15:31:07.000Z",
    });
  });

  it("clears coi_sent_at to null on Undo while still stamping updated_at", () => {
    expect(buildCoiSentPatch(null, "2026-10-04T16:00:00.000Z")).toEqual({
      coi_sent_at: null,
      updated_at: "2026-10-04T16:00:00.000Z",
    });
  });
});

describe("parseUsAddress — venue addresses as staff type them", () => {
  // Synthetic addresses in the shapes staff type into venue_address.
  it("moves a suite typed after the state onto the street line", () => {
    expect(parseUsAddress("400 Sample Mill Road, Fernbrook, PA Suite 210 18999")).toEqual({
      street: "400 Sample Mill Road Suite 210",
      city: "Fernbrook",
      state: "PA",
      zip: "18999",
    });
  });

  it("keeps a floor written as its own part on the street line", () => {
    expect(parseUsAddress("77 Example Blvd, Floor 12, Philadelphia, PA 19100")).toEqual({
      street: "77 Example Blvd, Floor 12",
      city: "Philadelphia",
      state: "PA",
      zip: "19100",
    });
    expect(parseUsAddress("52 Test Pike Road, 3rd Floor, Maple Hill, NJ 08000")).toEqual({
      street: "52 Test Pike Road, 3rd Floor",
      city: "Maple Hill",
      state: "NJ",
      zip: "08000",
    });
  });

  it("ignores leading space", () => {
    expect(parseUsAddress(" 18 North 90th Street, Philadelphia, PA 19100")).toEqual({
      street: "18 North 90th Street",
      city: "Philadelphia",
      state: "PA",
      zip: "19100",
    });
  });

  it("reads a ZIP+4 written as its own part", () => {
    expect(parseUsAddress("6 St Example Rd, Lindenvale, PA, 19000-1234")).toEqual({
      street: "6 St Example Rd",
      city: "Lindenvale",
      state: "PA",
      zip: "19000-1234",
    });
  });

  it("reads a state typed after the city with no comma", () => {
    expect(parseUsAddress("1200 Sample St, Philadelphia PA 191009876")).toEqual({
      street: "1200 Sample St",
      city: "Philadelphia",
      state: "PA",
      zip: "19100-9876",
    });
  });

  it("leaves the city empty when it cannot be told from the street", () => {
    expect(parseUsAddress("1200 Sample St Philadelphia, PA 19100")).toEqual({
      street: "1200 Sample St Philadelphia",
      city: "",
      state: "PA",
      zip: "19100",
    });
  });

  it("leaves city and state empty when there is no state code", () => {
    expect(parseUsAddress("Example Hall, 900 Sample St")).toEqual({
      street: "Example Hall, 900 Sample St",
      city: "",
      state: "",
      zip: "",
    });
    // A lower-case "in" or a street word is not a state.
    expect(parseUsAddress("1 Main St, Meet in Lobby")).toEqual({
      street: "1 Main St, Meet in Lobby",
      city: "",
      state: "",
      zip: "",
    });
  });

  it("does not take a lone house number for a ZIP", () => {
    expect(parseUsAddress("12345")).toEqual({ street: "12345", city: "", state: "", zip: "" });
    expect(parseUsAddress("")).toEqual({ street: "", city: "", state: "", zip: "" });
  });
});

describe("normalizeZip and isUsState", () => {
  it("writes a 9-digit ZIP as 5-4 and leaves anything else as typed", () => {
    expect(normalizeZip("190032405")).toBe("19003-2405");
    expect(normalizeZip(" 19003-2405 ")).toBe("19003-2405");
    expect(normalizeZip("18999")).toBe("18999");
    expect(normalizeZip("1890")).toBe("1890");
  });
  it("knows the states and DC, in any case", () => {
    expect(isUsState("pa")).toBe(true);
    expect(isUsState("DC")).toBe(true);
    expect(isUsState("PR")).toBe(false);
    expect(isUsState("")).toBe(false);
  });
});

describe("wrapHolderName — Hartford's three lines of 39", () => {
  it("keeps a short name on one line", () => {
    expect(wrapHolderName("Fernbrook Gardens")).toEqual(["Fernbrook Gardens"]);
    expect(wrapHolderName("")).toEqual([""]);
  });

  it("breaks at word boundaries, filling a line to exactly 39 and no further", () => {
    // Line 1 is exactly 39 characters; line 2 with " Vale" would be 40.
    const name = "Board of Trustees of the Example Guilds of Gardening and Allied Arts, Maple Vale";
    expect(wrapHolderName(name)).toEqual([
      "Board of Trustees of the Example Guilds",
      "of Gardening and Allied Arts, Maple",
      "Vale",
    ]);
  });

  it("cuts a single word longer than a line", () => {
    const word = "A".repeat(45);
    expect(wrapHolderName(`Hall ${word} B`)).toEqual(["Hall", "A".repeat(39), "AAAAAA B"]);
  });

  it("keeps text past three lines on the third, over length, for the popup to flag", () => {
    const words = Array.from({ length: 16 }, (_, i) => `Word${String(i).padStart(3, "0")}`);
    const lines = wrapHolderName(words.join(" "));
    expect(lines).toHaveLength(3);
    expect(lines[2].length).toBeGreaterThan(39);
    expect(lines.join(" ")).toBe(words.join(" "));
  });
});

describe("buildCoiAnswers — the form pre-filled from a deal", () => {
  it("takes the holder from the venue and the address from venue_address, with #795's defaults", () => {
    const a = buildCoiAnswers(
      mkDeal({
        coi_required: 1,
        venue_name: "Fernbrook Gardens",
        company: "Other Co",
        venue_address: "400 Sample Mill Road, Fernbrook, PA Suite 210 18999",
        billing_street: "99 Other St",
        billing_city: "Camden",
        billing_state: "NJ",
        billing_zip: "08101",
      }),
    );
    expect(a).toEqual({
      written_contract: true,
      holder_type: "Other",
      wording: ["Additional Insured"],
      job_description: null,
      custom_wording: null,
      holder_name: ["Fernbrook Gardens"],
      street: "400 Sample Mill Road Suite 210",
      city: "Fernbrook",
      state: "PA",
      zip: "18999",
    });
    expect(coiAnswerProblems(a)).toEqual([]);
  });

  it("falls back to the company and the billing address, never mixing the two addresses", () => {
    const a = buildCoiAnswers(
      mkDeal({
        coi_required: 1,
        venue_name: "  ",
        company: " Example Alumni Office ",
        billing_street: " 500 Sample Ave ",
        billing_city: "Philadelphia",
        billing_state: "pa",
        billing_zip: "191009876",
      }),
    );
    expect(a.holder_name).toEqual(["Example Alumni Office"]);
    expect(coiAddressFromDeal(mkDeal({ billing_state: "Pennsylvania" })).state).toBe("Pennsylvania");
    expect([a.street, a.city, a.state, a.zip]).toEqual(["500 Sample Ave", "Philadelphia", "PA", "19100-9876"]);
  });

  it("leaves everything empty on a deal with no holder or address, and says what is missing", () => {
    const a = buildCoiAnswers(mkDeal({ coi_required: 1 }));
    expect(a.holder_name).toEqual([""]);
    expect([a.street, a.city, a.state, a.zip]).toEqual(["", "", "", ""]);
    expect(coiAnswerProblems(a)).toEqual([
      "Holder name: the first line is empty.",
      "Street address is empty.",
      "City is empty.",
      "State: pick the two-letter state.",
      "ZIP: 5 digits, or 5 and 4 like 19003-2405.",
    ]);
  });
});

const READY: CoiAnswers = {
  written_contract: true,
  holder_type: "Other",
  wording: ["Additional Insured"],
  job_description: null,
  custom_wording: null,
  holder_name: ["Fernbrook Gardens"],
  street: "400 Sample Mill Road Suite 210",
  city: "Fernbrook",
  state: "PA",
  zip: "18999",
};

describe("coiAnswerProblems — what stops Request COI", () => {
  it("flags a name line over 39 characters and more than three lines", () => {
    expect(coiAnswerProblems({ ...READY, holder_name: ["A".repeat(40)] })).toEqual([
      "Holder name line 1 has 40 characters; Hartford takes 39.",
    ]);
    expect(coiAnswerProblems({ ...READY, holder_name: ["a", "b", "c", "d"] })).toEqual([
      "Holder name: Hartford takes at most 3 lines.",
    ]);
    expect(coiAnswerProblems({ ...READY, holder_name: [] })).toEqual([
      "Holder name: the first line is empty.",
    ]);
  });

  it("flags a bad ZIP and an unknown holder type or wording", () => {
    expect(coiAnswerProblems({ ...READY, zip: "1890" })).toEqual([
      "ZIP: 5 digits, or 5 and 4 like 19003-2405.",
    ]);
    expect(coiAnswerProblems({ ...READY, zip: "19003-2405" })).toEqual([]);
    expect(
      coiAnswerProblems({ ...READY, holder_type: "Landlord" as never, wording: ["Something" as never] }),
    ).toEqual([
      "Pick who the certificate holder is.",
      "Wording: one of the ticked choices is not one Hartford offers.",
    ]);
  });

  it("needs the text of a ticked job description or custom wording", () => {
    expect(
      coiAnswerProblems({ ...READY, wording: [JOB_DESCRIPTION_WORDING, CUSTOM_WORDING], custom_wording: "  " }),
    ).toEqual([
      "Job description / contract number is ticked but empty.",
      "Custom wording is ticked but empty.",
    ]);
    expect(coiAnswerProblems({ ...READY, wording: [CUSTOM_WORDING], custom_wording: null })).toEqual([
      "Custom wording is ticked but empty.",
    ]);
    expect(
      coiAnswerProblems({
        ...READY,
        wording: [JOB_DESCRIPTION_WORDING, CUSTOM_WORDING],
        job_description: "PO 4471",
        custom_wording: "Fernbrook Gardens is additional insured.",
      }),
    ).toEqual([]);
  });

  it("accepts no wording at all (the holder asked for none)", () => {
    expect(coiAnswerProblems({ ...READY, wording: [] })).toEqual([]);
  });
});

describe("finalizeCoiAnswers — the answers exactly as stored", () => {
  it("trims, drops empty name lines, orders wording as Hartford does, and nulls unticked texts", () => {
    expect(
      finalizeCoiAnswers({
        ...READY,
        wording: [CUSTOM_WORDING, "Additional Insured"],
        job_description: "left over from an untick",
        custom_wording: "  Exact words.  ",
        holder_name: [" Fernbrook Gardens ", "", "  "],
        street: " 1 Main St ",
        city: " Fernbrook ",
        state: "pa",
        zip: "189991234",
      }),
    ).toEqual({
      written_contract: true,
      holder_type: "Other",
      wording: ["Additional Insured", CUSTOM_WORDING],
      job_description: null,
      custom_wording: "Exact words.",
      holder_name: ["Fernbrook Gardens"],
      street: "1 Main St",
      city: "Fernbrook",
      state: "PA",
      zip: "18999-1234",
    });
  });

  it("puts the job description on one line and drops custom text when unticked", () => {
    const out = finalizeCoiAnswers({
      ...READY,
      wording: [JOB_DESCRIPTION_WORDING],
      job_description: " Contract\n4471 ",
      custom_wording: "unticked",
    });
    expect(out.job_description).toBe("Contract 4471");
    expect(out.custom_wording).toBeNull();
    expect(finalizeCoiAnswers({ ...READY, job_description: null }).job_description).toBeNull();
  });
});

function mkRequest(overrides: Partial<CoiRequestRow> = {}): CoiRequestRow {
  return {
    id: 7,
    deal_id: 1,
    status: "pending",
    answers: READY,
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

describe("coiButton — the deal page's one COI button", () => {
  it("is absent when the deal needs no certificate", () => {
    expect(coiButton("not_required", null)).toBeNull();
  });

  it("is red while needed and green once sent", () => {
    expect(coiButton("needed", null)).toEqual({ tone: "red", label: "Certificate of Insurance" });
    expect(coiButton("needed_urgent", null)?.tone).toBe("red");
    expect(coiButton("sent", mkRequest({ status: "drafted" }))).toEqual({
      tone: "green",
      label: "Certificate of Insurance: sent",
    });
  });

  it("carries the newest request's stage in plain words", () => {
    const label = (status: CoiRequestRow["status"]) =>
      coiButton("needed", mkRequest({ status }))?.label;
    expect(label("pending")).toBe("Certificate of Insurance: Requested");
    expect(label("submitting")).toBe("Certificate of Insurance: Sending to Hartford");
    expect(label("waiting_certificate")).toBe("Certificate of Insurance: Waiting for Hartford");
    expect(label("drafted")).toBe("Certificate of Insurance: Draft ready in Gmail");
    expect(label("failed")).toBe("Certificate of Insurance: Failed: open to retry");
    expect(label("cancelled")).toBe("Certificate of Insurance");
  });
});

describe("open and cancellable requests", () => {
  it("counts pending, submitting and waiting as open (the one-per-deal index)", () => {
    expect(isOpenCoiRequest(null)).toBe(false);
    expect(isOpenCoiRequest(mkRequest({ status: "pending" }))).toBe(true);
    expect(isOpenCoiRequest(mkRequest({ status: "submitting" }))).toBe(true);
    expect(isOpenCoiRequest(mkRequest({ status: "waiting_certificate" }))).toBe(true);
    expect(isOpenCoiRequest(mkRequest({ status: "drafted" }))).toBe(false);
  });

  it("lets a manager cancel only a pending or waiting request (the 015 policy)", () => {
    expect(canCancelCoiRequest(null)).toBe(false);
    expect(canCancelCoiRequest(mkRequest({ status: "pending" }))).toBe(true);
    expect(canCancelCoiRequest(mkRequest({ status: "waiting_certificate" }))).toBe(true);
    expect(canCancelCoiRequest(mkRequest({ status: "submitting" }))).toBe(false);
    expect(canCancelCoiRequest(mkRequest({ status: "failed" }))).toBe(false);
  });
});

describe("coiProgressLines — the popup's progress", () => {
  const fmt = (iso: string) => `<${iso}>`;

  it("says who asked and that the office computer has not picked it up", () => {
    expect(coiProgressLines(mkRequest(), fmt)).toEqual([
      "Requested <2026-12-08T15:00:00Z> by staff@example.com.",
      "Waiting for the office computer to pick it up.",
    ]);
    expect(coiProgressLines(mkRequest({ requested_by: null }), fmt)[0]).toBe(
      "Requested <2026-12-08T15:00:00Z>.",
    );
  });

  it("says the form is being filled while submitting", () => {
    expect(coiProgressLines(mkRequest({ status: "submitting" }), fmt)[1]).toBe(
      "The office computer is filling in Hartford's form.",
    );
  });

  it("says when Hartford is reviewing custom wording", () => {
    expect(
      coiProgressLines(
        mkRequest({ status: "waiting_certificate", submitted_at: "S", hartford_outcome: "review" }),
        fmt,
      ).slice(1),
    ).toEqual([
      "Sent to Hartford <S>. Hartford is reviewing the wording; this can take hours to days.",
      "Waiting for the certificate email from Hartford.",
    ]);
  });

  it("tells the human to open Gmail Drafts once the reply is drafted", () => {
    expect(
      coiProgressLines(
        mkRequest({
          status: "drafted",
          submitted_at: "S",
          hartford_outcome: "instant",
          certificate_received_at: "C",
          drafted_at: "D",
        }),
        fmt,
      ).slice(1),
    ).toEqual([
      "Sent to Hartford <S>.",
      "Certificate received <C>.",
      "Draft reply ready <D>: open Gmail Drafts, check it, send it, then press Mark COI sent.",
    ]);
    expect(coiProgressLines(mkRequest({ status: "drafted" }), fmt)[1]).toBe(
      "Draft reply ready: open Gmail Drafts, check it, send it, then press Mark COI sent.",
    );
  });

  it("shows the error of a failed request and how to retry", () => {
    expect(coiProgressLines(mkRequest({ status: "failed", error: "Hartford sign-in expired" }), fmt)[1]).toBe(
      "It failed: Hartford sign-in expired. Check the fields and press Request COI to try again.",
    );
    expect(coiProgressLines(mkRequest({ status: "failed" }), fmt)[1]).toBe(
      "It failed: no reason recorded. Check the fields and press Request COI to try again.",
    );
  });

  it("says when it was cancelled", () => {
    expect(coiProgressLines(mkRequest({ status: "cancelled", updated_at: "X" }), fmt)[1]).toBe(
      "Cancelled <X>.",
    );
  });
});

describe("withWording and withHolderLine — the popup's edits", () => {
  it("ticks a wording box once and unticks it", () => {
    const ticked = withWording(READY, CUSTOM_WORDING, true);
    expect(ticked.wording).toEqual(["Additional Insured", CUSTOM_WORDING]);
    expect(withWording(ticked, CUSTOM_WORDING, true).wording).toEqual(["Additional Insured", CUSTOM_WORDING]);
    expect(withWording(ticked, "Additional Insured", false).wording).toEqual([CUSTOM_WORDING]);
  });

  it("sets a holder-name line, adding empty lines before it", () => {
    expect(withHolderLine(READY, 2, "Attn: Events").holder_name).toEqual(["Fernbrook Gardens", "", "Attn: Events"]);
    expect(withHolderLine(READY, 0, "Fernbrook Hall").holder_name).toEqual(["Fernbrook Hall"]);
    expect(READY.holder_name).toEqual(["Fernbrook Gardens"]);
  });
});
