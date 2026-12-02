// Snoozing an Open or Sent Quote deal (withers-ventures-home #777, #783):
// which stages can snooze, which deals are asleep, the low-precision "Wakes …"
// countdown, the earliest wake date, and what a snoozable column shows.

import { describe, expect, it } from "vitest";
import {
  isSnoozeStage,
  earliestWakeDate,
  isSnoozed,
  snoozeColumnDeals,
  wakeCountdown,
} from "@/lib/snooze";
import { STAGES } from "@/lib/stages";
import type { Deal } from "@/lib/types";

const TODAY = "2026-12-01";

function deal(id: number, over: Partial<Deal> = {}): Deal {
  return { id, stage: "Open", snoozed_until: null, ...over } as Deal;
}

describe("isSnoozed", () => {
  it("is asleep when Open with a wake date after today", () => {
    expect(isSnoozed(deal(1, { snoozed_until: "2026-12-02" }), TODAY)).toBe(true);
  });

  it("is awake from its wake date on", () => {
    expect(isSnoozed(deal(1, { snoozed_until: TODAY }), TODAY)).toBe(false);
    expect(isSnoozed(deal(1, { snoozed_until: "2026-11-20" }), TODAY)).toBe(false);
  });

  it("is awake with no wake date", () => {
    expect(isSnoozed(deal(1), TODAY)).toBe(false);
  });

  it("sleeps in Sent Quote as in Open (#783)", () => {
    expect(isSnoozed(deal(1, { stage: "Sent Quote", snoozed_until: "2027-01-01" }), TODAY)).toBe(
      true,
    );
  });

  it("is awake outside the snoozable stages, whatever the column says", () => {
    expect(
      isSnoozed(deal(1, { stage: "Quote Review", snoozed_until: "2027-01-01" }), TODAY),
    ).toBe(false);
  });
});

describe("wakeCountdown", () => {
  it.each([
    ["2026-12-02", "Wakes 1 day"],
    ["2026-12-04", "Wakes 3 days"],
    ["2026-12-14", "Wakes 13 days"],
    ["2026-12-15", "Wakes 2 weeks"],
    ["2027-01-29", "Wakes 8 weeks"],
    ["2027-01-30", "Wakes 2 months"],
    ["2027-10-01", "Wakes 10 months"],
    ["2027-11-01", "Wakes 1 year"],
    ["2028-12-01", "Wakes 2 years"],
  ])("%s reads %s", (wake, text) => {
    expect(wakeCountdown(wake, TODAY)).toBe(text);
  });

  it("reads today for a date already reached", () => {
    expect(wakeCountdown(TODAY, TODAY)).toBe("Wakes today");
  });
});

describe("earliestWakeDate", () => {
  it("is tomorrow", () => {
    expect(earliestWakeDate(TODAY)).toBe("2026-12-02");
  });

  it("crosses a month and a year", () => {
    expect(earliestWakeDate("2026-12-31")).toBe("2027-01-01");
  });
});

describe("snoozeColumnDeals", () => {
  const awake = deal(1);
  const asleep = deal(2, { snoozed_until: "2026-12-10" });
  const woke = deal(3, { snoozed_until: "2026-11-30" });

  it("leaves snoozed deals out and counts them", () => {
    expect(snoozeColumnDeals([awake, asleep, woke], TODAY, false, false)).toEqual({
      shown: [awake, woke],
      snoozedCount: 1,
      awakeCount: 2,
    });
  });

  it("shows snoozed deals when the toggle is on, counting only the awake one", () => {
    expect(snoozeColumnDeals([awake, asleep], TODAY, true, false)).toEqual({
      shown: [awake, asleep],
      snoozedCount: 1,
      awakeCount: 1,
    });
  });

  it("shows snoozed deals that match a search, toggle off, counting only the awake one", () => {
    expect(snoozeColumnDeals([awake, asleep], TODAY, false, true)).toEqual({
      shown: [awake, asleep],
      snoozedCount: 1,
      awakeCount: 1,
    });
  });
});

describe("isSnoozeStage", () => {
  it("lets a deal be snoozed in Open and Sent Quote and in no other stage (#783)", () => {
    expect(STAGES.filter((stage) => isSnoozeStage(stage))).toEqual(["Open", "Sent Quote"]);
  });
});
