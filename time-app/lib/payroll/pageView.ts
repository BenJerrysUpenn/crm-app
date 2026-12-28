// What the payroll page shows, in what order and in what words.
//
// The page is read top to bottom: what holds the run, then who is paid what,
// then Submit, then the notes nobody has to act on. The rulebook (verify.ts)
// decides every finding; this file only sorts them and names them in plain
// words. It decides no pay and holds no rule. Pure, so `node --test` runs it.

import { addDays, payWindowEnding, PERIOD_DAYS, type PayWindow } from "./window.ts";
import { isAnswered, type CheckGroup, type Finding } from "./verify.ts";
import { PAY_TABLE_COLUMNS, inFlight, payTableBlocker, qboCell, type PaySheetJson, type PaySheetState, type PayTableColumn } from "./paySheet.ts";

// ---------- which part of the page a finding goes in ---------------------------

export type PageGroups = {
  /** Holds the run: a fix, or a choice with nobody named. */
  fix: CheckGroup[];
  /** A choice that already stands on its default or a recorded answer. */
  choices: CheckGroup[];
  /** Nothing to do. */
  notes: CheckGroup[];
};

/** Every finding goes in exactly one part, so nothing the rulebook found is dropped. */
export function pageGroups(groups: CheckGroup[]): PageGroups {
  const take = (wanted: (f: Finding) => boolean): CheckGroup[] =>
    groups.map((g) => ({ ...g, findings: g.findings.filter(wanted) })).filter((g) => g.findings.length > 0);
  const holds = (f: Finding) => f.status === "needs_fix" || (f.status === "needs_ruling" && !isAnswered(f));
  return {
    fix: take(holds),
    choices: take((f) => f.status === "needs_ruling" && isAnswered(f)),
    notes: take((f) => f.status === "auto_resolved"),
  };
}

export function countFindings(groups: CheckGroup[]): number {
  return groups.reduce((n, g) => n + g.findings.length, 0);
}

// ---------- plain words for each check -------------------------------------------

export type CheckWords = {
  title: string;
  /** What to do about it, or why there is nothing to do. */
  help: string;
  /** The finding's own resolution line only repeats `help`, so it moves into Details. */
  helpReplacesResolution?: boolean;
};

const FIX_WORDS: Record<string, CheckWords> = {
  "1.1": { title: "No clock-out", help: "Enter the time they left." },
  "1.4": {
    title: "Clock-out is missing or far too late",
    help: "There is no shift to cut this punch back to, so enter the real times.",
  },
  "1.5": {
    title: "Punch is much shorter than the shift",
    help: "Enter the times they really worked.",
  },
  "1.7": {
    title: "Two punches overlap",
    help: "The same person is clocked in twice at once. Correct one of the punches on the Timesheets page.",
  },
  "3.5": {
    title: "Catering crew didn't clock in",
    help: "Add the punch for whoever worked it. If they didn't work it, take them off the Catering shift on the schedule. If the event didn't happen, change its stage in the CRM.",
  },
  "3.7": {
    title: "No bake shift on record",
    help: "Put the bake shift that was worked on the schedule, with the person's punch.",
  },
};

const CHOICE_WORDS: Record<string, CheckWords> = {
  "1.9": { title: "Nobody clocked out at closing", help: "Choose who, if anyone, gets the $30 solo-close bonus." },
  "3.5": { title: "Catering tip with no crew", help: "Choose who is paid this event's tip." },
  "3.7": { title: "Olo tips with no bake shift", help: "Choose who is paid these tips." },
};

const NOTE_WORDS: Record<string, CheckWords> = {
  "0.6": { title: "Store hours were edited during this period", help: "Coverage gaps are judged against the new hours." },
  "1.1": { title: "No clock-out", help: "Nothing was scheduled to end it at, so it is a fix at the top of the page." },
  "1.2": { title: "Punch over 15 hours", help: "Almost always a missed clock-out." },
  "1.3": { title: "Missed clock-out", help: "The punch was closed by the same person's next clock-in." },
  "1.4": { title: "Cut back to the scheduled end", help: "A missed clock-out is paid to the end of the shift." },
  "1.6": { title: "Test punches", help: "Under five minutes with nothing scheduled. Paid as zero hours." },
  "1.8": {
    title: "Nobody clocked in during opening hours",
    help: "If somebody worked then, add their punch so they are paid for it. Otherwise leave it.",
    helpReplacesResolution: true,
  },
  "1.11": { title: "Catering shift not linked to an event", help: "Link it on the schedule so its tip finds its crew." },
  "1.12": { title: "Fewer crew than planned", help: "Only people who clocked in count as crew." },
  "1.15": {
    title: "Changed after an earlier run was paid",
    help: "That run was paid as it stood. Act on one of these only if it changes what somebody is owed.",
    helpReplacesResolution: true,
  },
  "3.4": { title: "Tip with no event", help: "Not paid in this run. Fix the event and a later run pays it." },
};

/**
 * A check's words for the part of the page it is in. A check this file does not
 * know still shows, under the rulebook's own title. A choice that names nobody
 * sits with the fixes and keeps the choice's words: it needs a pick, not a punch.
 */
export function checkWords(group: Pick<CheckGroup, "check" | "title" | "findings">, part: keyof PageGroups): CheckWords {
  const choice = part === "choices" || (part === "fix" && group.findings.some((f) => f.status === "needs_ruling"));
  const table = choice ? CHOICE_WORDS : part === "fix" ? FIX_WORDS : NOTE_WORDS;
  return table[group.check] ?? { title: group.title, help: "" };
}

// ---------- dates ------------------------------------------------------------------

/** "2026-12-30" → "Wed, Dec 30", read as a calendar day, never shifted by a zone. */
export function dayText(day: string): string {
  return new Date(`${day.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

function shortDay(day: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
}

/** "Dec 14 to Dec 27". */
export function periodText(window: Pick<PayWindow, "start" | "end">): string {
  return `${shortDay(window.start)} to ${shortDay(window.end)}`;
}

/** Periods offered besides the last one that ended: the running one, and this many before. */
const EARLIER_PERIODS = 12;

export type PeriodOption = { end: string; label: string };

/** The period picker: the running period, the last one that ended, then earlier ones. */
export function periodOptions(lastEnded: string): PeriodOption[] {
  const out: PeriodOption[] = [];
  for (let i = 1; i >= -EARLIER_PERIODS; i--) {
    const built = payWindowEnding(addDays(lastEnded, i * PERIOD_DAYS));
    if (!built.ok) continue;
    const { window } = built;
    out.push({
      end: window.end,
      label: `${periodText(window)}, ${window.end.slice(0, 4)}${i === 1 ? " (not over yet)" : ""}`,
    });
  }
  return out;
}

// ---------- the pay table's columns ----------------------------------------------------

/** Shown even when empty: every run is checked against them. */
const ALWAYS_SHOWN: ReadonlySet<PayTableColumn["key"]> = new Set(["regular", "tips"]);

/**
 * The columns with something in them this period, and the names of the empty
 * ones, which the page lists under the table. Hiding them keeps the wages on
 * screen without a sideways scroll. A column with a figure in any row is always
 * shown, and so is overtime when only the total has it: a salaried row's
 * overtime cell is blank, but its hours are in the total.
 */
export function payTableColumns(sheet: Pick<PaySheetJson, "rows" | "totals">): { shown: PayTableColumn[]; empty: string[] } {
  const used = (c: PayTableColumn) =>
    ALWAYS_SHOWN.has(c.key) ||
    sheet.rows.some((row) => qboCell(row, c.key) !== "") ||
    (c.key === "overtime" && sheet.totals.overtime_hours > 0);
  return {
    shown: PAY_TABLE_COLUMNS.filter(used),
    empty: PAY_TABLE_COLUMNS.filter((c) => !used(c)).map((c) => c.label),
  };
}

// ---------- the three steps at the top ---------------------------------------------------

export type Step = { label: string; state: "done" | "now" | "waiting"; text: string; href: string };

export function payrollSteps(input: {
  toFix: number;
  sheet: PaySheetState | null;
  submitBlocker: string | null;
  submitted: boolean;
}): Step[] {
  const { toFix, sheet, submitBlocker, submitted } = input;
  const tableReady = !!sheet && payTableBlocker(sheet) === null;
  const tableText = !sheet
    ? "loading"
    : inFlight(sheet)
      ? "building"
      : tableReady
        ? "ready to check"
        : sheet.available && sheet.built
          ? "needs a rebuild"
          : "not built yet";
  const done = { state: "done", text: "done" } as const;
  return [
    {
      label: "Fix timesheets",
      href: "#fix",
      ...(submitted || toFix === 0 ? done : { state: "now", text: `${toFix} left` }),
    },
    {
      label: "Check the pay",
      href: "#pay-table",
      ...(submitted ? done : { state: toFix > 0 ? "waiting" : "now", text: tableText }),
    },
    {
      label: "Submit",
      href: "#submit",
      ...(submitted
        ? { state: "done", text: "submitted" }
        : submitBlocker
          ? { state: "waiting", text: "not yet" }
          : { state: "now", text: "ready" }),
    },
  ];
}

// ---------- what Submit does, and what happened after it --------------------------------------

/**
 * What pressing Submit does, said before it is pressed. bj-finance's submit
 * chain (modules/qbo_payroll_submit.py) runs the payroll in QuickBooks from
 * this press, and starts no run after 8 PM New York the day before the pay date.
 */
export function submitWarning(window: PayWindow): string {
  return (
    `This pays people. The office Mac runs the payroll for ${periodText(window)} in QuickBooks for you, for pay date ` +
    `${dayText(window.payDate)}. Don't run it in QuickBooks as well. The Mac starts no run after 8 PM on ` +
    `${dayText(addDays(window.payDate, -1))}; after that you run it in QuickBooks yourself.`
  );
}

export type SubmittedView = { tone: "busy" | "ok" | "warn"; title: string; text: string };

/**
 * Where a submitted run is, from the status the submit chain writes back
 * (migration 53). Two statuses cover more than one ending there: qbo_stopped
 * includes a stop because QuickBooks already showed a paycheck for the run, and
 * qbo_submitted stays when saving the pay stubs has stopped. Their words hold for both.
 */
export function submittedView(status: string | null | undefined): SubmittedView {
  switch (status) {
    case "qbo_previewed":
      return {
        tone: "warn",
        title: "Waiting for you in QuickBooks",
        text: "The run is open on QuickBooks' Preview screen on the office Mac. Press Submit payroll there.",
      };
    case "qbo_submitted":
      return { tone: "ok", title: "QuickBooks has the payroll", text: "The pay stubs are saved to the Drive next. An email says when they are, or if that stops." };
    case "qbo_paystubs_sent":
      return { tone: "ok", title: "Payroll is done", text: "QuickBooks has the payroll and the pay stubs are saved to the Drive." };
    case "qbo_outcome_unknown":
      return {
        tone: "warn",
        title: "Check QuickBooks before doing anything else",
        text: "Submit was pressed in QuickBooks, but it did not confirm the run. Look at its Paycheck list: if the paychecks are there, people are paid.",
      };
    case "qbo_stopped":
      return {
        tone: "warn",
        title: "The run stopped before the office Mac pressed Submit in QuickBooks",
        text: "The email about this run says why. Look at QuickBooks' Paycheck list first: if this run's paychecks are there, don't run it again.",
      };
    default:
      return {
        tone: "busy",
        title: "Submitted. The office Mac is running it in QuickBooks",
        text: "Don't run it in QuickBooks yourself. An email says when it is done, or if it stops.",
      };
  }
}
