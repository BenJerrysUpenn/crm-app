"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CheckGroup, Finding, Person } from "@/lib/payroll/verify";
import type { LoadedVerify } from "@/lib/payroll/loadVerify";
import { submittalBlocker, paysSubmitter } from "@/lib/payroll/choices";
import { inFlight, payTableBlocker, type PaySheetState } from "@/lib/payroll/paySheet";
import {
  checkWords,
  countFindings,
  dayText,
  pageGroups,
  payrollSteps,
  periodOptions,
  periodText,
  submitWarning,
  submittedView,
  type PageGroups,
  type Step,
} from "@/lib/payroll/pageView";
import { recordChoice, resetChoice } from "./choiceApi";
import SoloCloseNights from "@/components/SoloCloseNights";
import PunchFixForm from "./PunchFixForm";
import PayTable from "./PayTable";

// The payroll page (bj-finance #519, payroll spec §1).
//
// Read top to bottom: the pay period and three steps, what holds the run, the
// pay table, Submit, then the notes nobody has to act on, closed. The checks run
// when the page opens and when the period changes.
//
// The whole rulebook lives in lib/payroll/verify.ts and runs on the server, and
// the page's order and words in lib/payroll/pageView.ts. This component renders
// what came back, records a per-case choice, and submits the run. It computes no
// findings and decides nothing — if it did, the rules would have two homes and
// the tests would only cover one of them.
//
// Ruled 2026-09-22: every judgement call is a per-case choice with a PRESELECTED
// DEFAULT, and there is ONE submittal for the whole run, which any manager may
// give. The submittal is FINAL: offered only once the pay period has ended, never
// undone, and it locks every choice in the period. It also starts the payroll in
// QuickBooks: bj-finance's submit chain picks the row up within a minute, so the
// confirmation says so, and says not to run it there as well.
//
// A finding a punch can fix carries a fix form (PunchFixForm, 2026-10-05). Forms
// write through the Timesheets routes (or /api/payroll/event-punch) and the
// checks then run again, so the page never patches a finding itself.
//
// The pay table (PayTable.tsx) is read with every check, rebuilt on request, and
// looked at again every few seconds while a build is queued or running. Submit
// stays disabled until it is built, has no open items, and is newer than the
// latest change to the period (lib/payroll/paySheet.ts payTableBlocker).

type ApiResult = LoadedVerify;

/** How often the page looks again while a build is queued or running. */
const BUILD_POLL_MS = 8000;

const SEVERITY_DOT: Record<string, string> = {
  error: "bg-rose-500",
  warn: "bg-amber-500",
  info: "bg-slate-400",
};

export default function PayrollVerify({ defaultWindowEnd, meId }: { defaultWindowEnd: string; meId: string }) {
  const [windowEnd, setWindowEnd] = useState(defaultWindowEnd);
  const [result, setResult] = useState<ApiResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sheet, setSheet] = useState<PaySheetState | null>(null);
  // The period on screen. An answer about any other one arrived late and is dropped.
  const showing = useRef(defaultWindowEnd);

  const loadSheet = useCallback(async (end: string) => {
    const res = await fetch(`/api/payroll/sheet?window_end=${encodeURIComponent(end)}`);
    const body = await res.json().catch(() => ({}));
    if (showing.current !== end) return;
    setSheet(res.ok ? (body as PaySheetState) : { available: false, reason: body.error ?? `it could not be read (${res.status}).` });
  }, []);

  const verify = useCallback(
    async (end: string) => {
      setBusy(true);
      setError(null);
      const [res] = await Promise.all([
        fetch(`/api/payroll/verify?window_end=${encodeURIComponent(end)}`),
        loadSheet(end),
      ]);
      const body = await res.json().catch(() => ({}));
      if (showing.current !== end) return;
      setBusy(false);
      if (!res.ok) {
        setError(body.error ?? `The timesheets could not be checked (${res.status}).`);
        setResult(null);
        return;
      }
      setResult(body as ApiResult);
    },
    [loadSheet],
  );

  useEffect(() => {
    void verify(defaultWindowEnd);
  }, [verify, defaultWindowEnd]);

  function pickPeriod(end: string) {
    showing.current = end;
    setWindowEnd(end);
    setResult(null);
    setSheet(null);
    void verify(end);
  }

  async function rebuild() {
    const end = result?.window.end ?? windowEnd;
    setError(null);
    const res = await fetch("/api/payroll/sheet", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ window_end: end }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(body.error ?? `Could not ask for a rebuild (${res.status}).`);
      return;
    }
    setSheet(body as PaySheetState);
  }

  // While a build is queued or running, look again shortly; stop once it lands.
  const sheetEnd = result?.window.end;
  useEffect(() => {
    if (!sheet || !sheetEnd || !inFlight(sheet)) return;
    const timer = setTimeout(() => void loadSheet(sheetEnd), BUILD_POLL_MS);
    return () => clearTimeout(timer);
  }, [sheet, sheetEnd, loadSheet]);

  // A choice is recorded server-side and the whole window is then re-verified,
  // rather than the answer being patched into the findings here. Re-running is
  // the only way the button means what it says: it is the same rulebook, over
  // the same data, with the answer now in it.
  async function rule(finding: Finding, choice: string, payeeId: string | null, note: string) {
    const end = result?.window.end ?? windowEnd;
    setBusy(true);
    setError(null);
    const err = await recordChoice(end, finding, choice, payeeId, note);
    if (err) {
      setBusy(false);
      setError(err);
      return;
    }
    await verify(end);
  }

  async function unrule(finding: Finding) {
    const end = result?.window.end ?? windowEnd;
    setBusy(true);
    setError(null);
    const err = await resetChoice(end, finding);
    if (err) {
      setBusy(false);
      setError(err);
      return;
    }
    await verify(end);
  }

  async function submit() {
    const end = result?.window.end ?? windowEnd;
    setBusy(true);
    setError(null);
    const res = await fetch("/api/payroll/submit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ window_end: end }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      setBusy(false);
      setError(body.error ?? `Could not submit (${res.status}).`);
      return;
    }
    await verify(end);
  }

  const groups = result ? pageGroups(result.groups) : null;
  // (a) Nothing left to fix, and the calendar allows it; then (b)-(d), the pay
  // table. The first unmet condition is the one shown.
  const blocker = result
    ? submittalBlocker(result, result.migrations.submittals, result.today, result.otherSubmittals) ??
      (sheet ? payTableBlocker(sheet) : "Loading the pay table…")
    : null;
  const submitted = result?.submittalState === "submitted";

  return (
    <div className="space-y-5">
      <section className={`${CARD} p-4`}>
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm">
            <span className="block text-xs text-slate-500 mb-1">Pay period</span>
            <select
              value={windowEnd}
              onChange={(e) => pickPeriod(e.target.value)}
              className="bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded px-2 py-1.5 text-slate-900 dark:text-slate-100"
            >
              {periodOptions(defaultWindowEnd).map((p) => (
                <option key={p.end} value={p.end}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          {result && (
            <div className="text-sm py-1.5 text-slate-700 dark:text-slate-300">
              Pay date <span className="font-medium text-slate-900 dark:text-slate-100">{dayText(result.window.payDate)}</span>
            </div>
          )}
          <button
            type="button"
            onClick={() => verify(windowEnd)}
            disabled={busy}
            className="ml-auto rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-sm px-3 py-1.5 disabled:opacity-50"
          >
            {busy ? "Checking…" : "Check again"}
          </button>
        </div>
        {result && groups && (
          <Steps
            steps={payrollSteps({ toFix: countFindings(groups.fix), sheet, submitBlocker: blocker, submitted })}
          />
        )}
        {error && <div className="text-sm text-rose-500 mt-3">{error}</div>}
      </section>

      {result && groups && (
        <>
          <Setup result={result} />
          <div id="fix" className="space-y-5">
            {groups.fix.map((group) => (
              <GroupCard
                key={group.check}
                part="fix"
                group={group}
                busy={busy}
                staff={result.staff}
                onRule={rule}
                onClear={unrule}
                onFixed={() => verify(result.window.end)}
              />
            ))}
          </div>
          <SoloCloseNights
            from={result.window.start}
            to={result.window.end}
            onSaved={() => verify(result.window.end)}
          />
          {groups.choices.map((group) => (
            <GroupCard
              key={group.check}
              part="choices"
              group={group}
              busy={busy}
              staff={result.staff}
              onRule={rule}
              onClear={unrule}
              onFixed={() => verify(result.window.end)}
            />
          ))}
          <PayTable state={sheet} busy={busy} onRebuild={rebuild} />
          <SubmitPanel result={result} blocker={blocker} meId={meId} busy={busy} onSubmit={submit} />
          {groups.notes.length > 0 && (
            <section>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Nothing to do here</h2>
              <p className="text-xs text-slate-500 mt-0.5 mb-2">
                What the checks noticed or handled by themselves. None of it holds payroll.
              </p>
              <div className="space-y-2">
                {groups.notes.map((group) => (
                  <GroupCard
                    key={group.check}
                    part="notes"
                    group={group}
                    busy={busy}
                    staff={result.staff}
                    onRule={rule}
                    onClear={unrule}
                    onFixed={() => verify(result.window.end)}
                  />
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}

const CARD = "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg";

const STEP_TONE: Record<Step["state"], string> = {
  done: "border-emerald-500/50 text-emerald-700 dark:text-emerald-400",
  now: "border-amber-500 text-amber-700 dark:text-amber-400",
  waiting: "border-slate-300 dark:border-slate-700 text-slate-500",
};

/** Where the run is, in three steps. Each goes to its part of the page. */
function Steps({ steps }: { steps: Step[] }) {
  return (
    <ol className="mt-4 grid gap-2 sm:grid-cols-3">
      {steps.map((step, i) => (
        <li key={step.label}>
          <a href={step.href} className={`block rounded-md border px-3 py-2 ${STEP_TONE[step.state]}`}>
            <span className="block text-sm font-medium text-slate-900 dark:text-slate-100">
              {i + 1}. {step.label}
            </span>
            <span className="block text-xs">{step.text}</span>
          </a>
        </li>
      ))}
    </ol>
  );
}

/** What a missing migration switches off. Nothing on a database that is up to date. */
function Setup({ result }: { result: ApiResult }) {
  const missing = [
    ...(result.migrations.storeHours
      ? []
      : ["Store hours are unavailable, so gaps during opening hours were not checked. Run migration 24."]),
    ...(result.migrations.rulings && result.migrations.submittals
      ? []
      : ["Choices and the run submittal cannot be read or recorded. Run migration 27."]),
  ];
  if (missing.length === 0) return null;
  return (
    <section className={`${CARD} p-4 text-sm text-amber-600 dark:text-amber-500 space-y-1`}>
      {missing.map((text) => (
        <div key={text}>{text}</div>
      ))}
    </section>
  );
}

/**
 * The one submittal for the whole run. Any manager may give it; the only
 * conditions are the data's and the calendar's. Flags never block — they are
 * here so the person submitting sees, before they click, anything that pays a
 * manager by a choice.
 *
 * Submittal is final and cannot be undone. So the button is disabled, with
 * the reason shown, until the period has ended, and a click opens a
 * confirmation that says exactly that before anything is sent.
 */
function SubmitPanel({
  result,
  blocker,
  meId,
  busy,
  onSubmit,
}: {
  result: ApiResult;
  blocker: string | null;
  meId: string;
  busy: boolean;
  onSubmit: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const wouldPayMe = paysSubmitter(result.findings, meId);
  if (result.submittalState === "submitted") return <SubmittedPanel result={result} />;
  return (
    <section id="submit" className={`${CARD} p-4 text-sm`}>
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <div className="font-semibold text-slate-900 dark:text-slate-100">Submit payroll</div>
          <div className={`text-xs mt-0.5 ${blocker ? "text-amber-700 dark:text-amber-500" : "text-slate-500"}`}>
            {blocker ?? `Pays everyone in the table above on ${dayText(result.window.payDate)}.`}
          </div>
        </div>
        {!confirming && (
          <button
            type="button"
            onClick={() => setConfirming(true)}
            disabled={busy || !!blocker}
            className="ml-auto rounded-md bg-emerald-600 text-white text-sm font-medium px-4 py-2 disabled:opacity-40"
          >
            Submit payroll
          </button>
        )}
      </div>
      {confirming && !blocker && (
        <div role="alertdialog" aria-labelledby="submit-confirm-title" className="mt-3 rounded-md border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 p-3">
          <div id="submit-confirm-title" className="font-semibold text-rose-800 dark:text-rose-300">
            Submitting is final and cannot be undone.
          </div>
          <p className="text-xs text-rose-800 dark:text-rose-300 mt-1 max-w-prose">{submitWarning(result.window)}</p>
          <div className="flex flex-wrap gap-2 mt-3">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setConfirming(false);
                onSubmit();
              }}
              className="rounded-md bg-rose-600 text-white text-sm font-medium px-4 py-2 disabled:opacity-40"
            >
              Submit and pay
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirming(false)}
              className="rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-sm px-4 py-2"
            >
              Not yet
            </button>
          </div>
        </div>
      )}
      <Flags result={result} />
      {wouldPayMe.length > 0 && (
        <div className="text-xs text-amber-600 dark:text-amber-500 mt-2">
          ⚑ Submitting pays you {wouldPayMe.length === 1 ? "one tip" : `${wouldPayMe.length} tips`} chosen here (
          {wouldPayMe.map((f) => f.key).join(", ")}). That is allowed, and it is flagged on the payroll sheet.
        </div>
      )}
    </section>
  );
}

const SUBMITTED_TONE = {
  busy: "text-sky-700 dark:text-sky-400",
  ok: "text-emerald-700 dark:text-emerald-400",
  warn: "text-amber-700 dark:text-amber-500",
};

/** After Submit: where the run is, as the submit chain on the Mac last said. */
function SubmittedPanel({ result }: { result: ApiResult }) {
  const view = submittedView(result.submittal?.status);
  return (
    <section id="submit" className={`${CARD} p-4 text-sm`}>
      <div className={`font-semibold ${SUBMITTED_TONE[view.tone]}`}>{view.title}</div>
      <p className="text-slate-700 dark:text-slate-300 mt-1">{view.text}</p>
      <div className="text-xs text-slate-500 mt-2">
        {periodText(result.window)}
        {result.submittal &&
          `, submitted ${new Date(result.submittal.submitted_at).toLocaleString("en-US", { timeZone: "America/New_York" })}`}
      </div>
      <Flags result={result} />
    </section>
  );
}

/** Flags never block; the person submitting sees them. */
function Flags({ result }: { result: ApiResult }) {
  if (result.flags.length === 0) return null;
  return (
    <ul className="mt-2 space-y-1">
      {result.flags.map((flag) => (
        <li key={`${flag.key}|${flag.message}`} className="text-xs text-amber-600 dark:text-amber-500">
          ⚑ {flag.message}
        </li>
      ))}
    </ul>
  );
}

type RowProps = {
  busy: boolean;
  staff: Person[];
  onRule: (finding: Finding, choice: string, payeeId: string | null, note: string) => void;
  onClear: (finding: Finding) => void;
  onFixed: () => Promise<void>;
};

/** One check's findings. A note starts closed, with its name and count showing. */
function GroupCard({ part, group, ...row }: { part: keyof PageGroups; group: CheckGroup } & RowProps) {
  const words = checkWords(group, part);
  const body = (
    <>
      {words.help && <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 max-w-prose">{words.help}</p>}
      <ul className="divide-y divide-slate-200 dark:divide-slate-800 mt-1">
        {group.findings.map((f) => (
          <li key={f.key} className="py-3">
            <FindingRow part={part} finding={f} hideResolution={!!words.helpReplacesResolution} {...row} />
          </li>
        ))}
      </ul>
      {/* The spec's own words: the standard the findings above are held to. */}
      <details className="text-xs text-slate-500">
        <summary className="cursor-pointer select-none">The exact rule ({group.check})</summary>
        <p className="mt-1 max-w-prose">{group.rule}</p>
      </details>
    </>
  );
  const title = (
    <>
      <span className="font-semibold text-slate-900 dark:text-slate-100">{words.title}</span>{" "}
      <span className="text-slate-500">({group.findings.length})</span>
    </>
  );
  if (part === "notes") {
    return (
      <details className={`${CARD} px-4 py-3`}>
        <summary className="cursor-pointer select-none text-sm">{title}</summary>
        {body}
      </details>
    );
  }
  return (
    <section className={`${CARD} px-4 py-3 ${part === "fix" ? "border-l-4 border-l-rose-500 dark:border-l-rose-500" : ""}`}>
      <h2 className="text-sm">{title}</h2>
      {body}
    </section>
  );
}

function FindingRow({
  part,
  finding,
  hideResolution,
  busy,
  staff,
  onRule,
  onClear,
  onFixed,
}: { part: keyof PageGroups; finding: Finding; hideResolution: boolean } & RowProps) {
  // A fix says what to do above the list; the rulebook's own line goes in Details.
  const resolutionInline = part !== "fix" && !hideResolution;
  return (
    <div className="flex gap-3">
      <span className={`mt-1.5 h-2 w-2 rounded-full shrink-0 ${SEVERITY_DOT[finding.severity]}`} />
      <div className="min-w-0 flex-1">
        <div className="text-sm text-slate-900 dark:text-slate-100">{finding.summary}</div>

        {resolutionInline && finding.resolution && (
          <div className="text-xs text-slate-600 dark:text-slate-400 mt-1">{finding.resolution}</div>
        )}
        {finding.status === "needs_fix" && finding.fixNote && (
          <div className="text-xs text-slate-600 dark:text-slate-400 mt-1">{finding.fixNote}</div>
        )}

        {finding.defaultChoice && <ChoiceRow finding={finding} busy={busy} onRule={onRule} onClear={onClear} />}

        {finding.status === "needs_ruling" && finding.lockedBy && <Locked windowEnd={finding.lockedBy} />}

        {finding.fix && (
          <PunchFixForm key={finding.key} fix={finding.fix} staff={staff} busy={busy} onFixed={onFixed} />
        )}
        {finding.fixes && (
          <div>
            {finding.fixes.map((fix, i) => (
              <PunchFixForm key={`${finding.key}:${i}`} fix={fix} staff={staff} busy={busy} onFixed={onFixed} />
            ))}
          </div>
        )}

        <Evidence finding={finding} resolution={resolutionInline ? undefined : finding.resolution} />
      </div>
    </div>
  );
}

/**
 * A case with a preselected default (§1.9, §3.5, §3.7). The default is shown as
 * already standing; changing it records a choice, and "reset" puts the default
 * back. §1.9 is changed in the solo-close card above the checks, so here it is
 * shown with a link up to it.
 */
function ChoiceRow({
  finding,
  busy,
  onRule,
  onClear,
}: {
  finding: Finding;
  busy: boolean;
  onRule: (finding: Finding, choice: string, payeeId: string | null, note: string) => void;
  onClear: (finding: Finding) => void;
}) {
  const effective = finding.effective;
  const recorded = effective?.source === "recorded";
  const payeeName = effective?.payee?.name;
  return (
    <div className="mt-2 text-xs space-y-1">
      {finding.lockedBy ? (
        <div className="text-slate-700 dark:text-slate-300">
          {labelFor(finding, effective?.choice ?? "").replace(/ \(default\)$/, "")}
          {payeeName ? ` — ${payeeName}` : ""} {recorded ? "(changed from default)" : "(default)"}
        </div>
      ) : finding.check === "1.9" ? (
        <div className="text-slate-700 dark:text-slate-300">
          {labelFor(finding, effective?.choice ?? "skip").replace(/ \(default\)$/, "")}
          {payeeName ? ` — ${payeeName}` : ""} {recorded ? "(changed from default)" : "(default)"}{" "}
          <a href="#solo-close" className="underline text-slate-500 hover:text-emerald-600 ml-1">
            change in Solo close above
          </a>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-slate-600 dark:text-slate-400">Pay to</span>
          <select
            value={effective?.payee?.id ?? ""}
            disabled={busy}
            onChange={(e) => onRule(finding, finding.defaultChoice!, e.target.value || null, "")}
            className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 disabled:opacity-50"
          >
            {!effective?.payee && <option value="">— pick somebody —</option>}
            {(finding.candidates ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {finding.defaultPayee?.id === c.id ? " (default)" : ""}
              </option>
            ))}
          </select>
          {recorded && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onClear(finding)}
              className="text-slate-500 hover:text-rose-500 underline disabled:opacity-50"
            >
              reset to default
            </button>
          )}
        </div>
      )}
      {(finding.flags ?? []).map((flag) => (
        <div key={flag} className="text-amber-600 dark:text-amber-500">⚑ {flag}</div>
      ))}
    </div>
  );
}

/** A case in a submitted run: read-only, because submittal is final. */
function Locked({ windowEnd }: { windowEnd: string }) {
  return (
    <div className="mt-1 text-[11px] text-slate-500">
      Locked: the pay run ending {windowEnd} is submitted, and submittal is final.
    </div>
  );
}

function labelFor(finding: Finding, choice: string): string {
  return finding.options?.find((o) => o.choice === choice)?.label ?? choice;
}

/**
 * What a finding was built from (punch ids, shift ids, the rows before and
 * after a change), closed until somebody asked to rule on pay wants to look.
 */
function Evidence({ finding, resolution }: { finding: Finding; resolution?: string }) {
  const e = finding.evidence;
  const parts: string[] = [];
  if (e.punch_ids?.length) parts.push(`punch ${e.punch_ids.join(", ")}`);
  if (e.shift_ids?.length) parts.push(`shift ${e.shift_ids.join(", ")}`);
  if (e.deal_id) parts.push(`deal ${e.deal_id}`);
  if (e.interval) parts.push(`${e.interval.from}–${e.interval.to}`);
  if (e.date && !e.interval) parts.push(e.date);
  if (typeof e.hours === "number") parts.push(`${e.hours}h`);
  if (e.notes?.length) parts.push(...e.notes);
  if (parts.length === 0 && !resolution) return null;
  return (
    <details className="text-[11px] text-slate-500 mt-1.5">
      <summary className="cursor-pointer select-none">Details</summary>
      {resolution && <div className="mt-1">{resolution}</div>}
      {parts.length > 0 && <div className="mt-1 break-words">{parts.join(" · ")}</div>}
    </details>
  );
}
