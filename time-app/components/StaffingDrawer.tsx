"use client";

// The panel that slides in on the Team page (docs/staffing.md): the Add
// employee and Offboard forms, and the checklist each one leaves behind.
// TeamAdmin decides which view is open.

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { LifecycleStep, LifecycleWithSteps, Role } from "@/lib/types";
import { BLOCK_WHEN, canSkip, OFFBOARD_REASONS, stepFinished, stepWait, type BlockWhen, type StepWait } from "@/lib/staffing/catalogue";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { assignableRoles, isOwnerRole } from "@/lib/roles";

export type StaffingView =
  | { kind: "add" }
  | { kind: "offboard"; employee: { id: string; name: string } }
  | { kind: "record"; id: number }
  | { kind: "list" };

const ROLE_LABELS: Record<Role, string> = {
  employee: "Employee",
  manager: "Manager",
  owner: "Owner",
};

const BLOCK_WHEN_LABELS: Record<BlockWhen, string> = {
  last_day: "The night of their last day",
  now: "Now",
  hold: "Not yet, I’ll do it from the checklist",
};

const field =
  "mt-1 block w-full text-sm rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1.5 text-slate-900 dark:text-slate-100";
const primary =
  "text-sm rounded-md bg-emerald-500 text-slate-950 font-medium px-3 py-1.5 hover:bg-emerald-400 disabled:opacity-50";
const quiet =
  "text-sm rounded-md border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50";
const link = "text-xs text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 disabled:opacity-50";

async function send(url: string, method: "POST" | "PATCH", body: unknown): Promise<LifecycleWithSteps> {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `That didn't save (${res.status}). Try again.`);
  return data.record;
}

/** Runs one request at a time and keeps its error to show. */
function useSend(onDone: (rec: LifecycleWithSteps) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(url: string, method: "POST" | "PATCH", body: unknown) {
    setBusy(true);
    setError(null);
    try {
      onDone(await send(url, method, body));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run };
}

export function recordName(rec: LifecycleWithSteps): string {
  const form = rec.form as { legal_name?: string; employee_name?: string };
  return form.employee_name ?? form.legal_name ?? "Unnamed";
}

/** "Setup 4 of 8", "Leaving 3 of 11": the row's link and the list's line. */
export function progressLabel(rec: LifecycleWithSteps): string {
  const done = rec.steps.filter(stepFinished).length;
  return `${rec.kind === "offboarding" ? "Leaving" : "Setup"} ${done} of ${rec.steps.length}`;
}

export default function StaffingDrawer({
  view,
  records,
  viewerRole,
  nameById,
  onView,
  onClose,
}: {
  view: StaffingView;
  records: LifecycleWithSteps[];
  viewerRole: Role;
  nameById: Record<string, string>;
  onView: (v: StaffingView) => void;
  onClose: () => void;
}) {
  const router = useRouter();
  // The record a request just answered with, shown until the page's own copy catches up.
  const [latest, setLatest] = useState<LifecycleWithSteps | null>(null);
  const panel = useRef<HTMLDivElement>(null);

  function show(rec: LifecycleWithSteps) {
    setLatest(rec);
    onView({ kind: "record", id: rec.id });
    router.refresh();
  }

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    return () => before?.focus?.();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const record =
    view.kind === "record" ? (latest?.id === view.id ? latest : records.find((r) => r.id === view.id)) : undefined;
  const title =
    view.kind === "add"
      ? "Add employee"
      : view.kind === "offboard"
        ? `Offboard ${view.employee.name}`
        : record
          ? record.kind === "offboarding"
            ? `${recordName(record)} is leaving`
            : `Setting up ${recordName(record)}`
          : "In progress";

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/60" onClick={onClose}>
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full sm:w-[460px] flex-col bg-white dark:bg-slate-900 sm:border-l border-slate-200 dark:border-slate-700 outline-none"
      >
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{title}</h2>
          <button type="button" onClick={onClose} className={link}>Close</button>
        </div>
        {view.kind === "add" && (
          <AddForm viewerRole={viewerRole} onSaved={show} onCancel={onClose} />
        )}
        {view.kind === "offboard" && <OffboardForm employee={view.employee} onSaved={show} onCancel={onClose} />}
        {view.kind === "record" && record && <Checklist key={record.id} rec={record} nameById={nameById} onSaved={show} />}
        {(view.kind === "list" || (view.kind === "record" && !record)) && <RecordList records={records} onView={onView} />}
      </div>
    </div>
  );
}

function Body({ children }: { children: React.ReactNode }) {
  return <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>;
}
function Footer({ children }: { children: React.ReactNode }) {
  return <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-slate-200 dark:border-slate-800">{children}</div>;
}
function Label({ text, hint, children }: { text: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block text-sm text-slate-700 dark:text-slate-300">
      {text}
      {hint && <span className="text-xs text-slate-500"> {hint}</span>}
      {children}
    </label>
  );
}
function ErrorLine({ text }: { text: string | null }) {
  return text ? <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">{text}</p> : null;
}

function AddForm({
  viewerRole,
  onSaved,
  onCancel,
}: {
  viewerRole: Role;
  onSaved: (rec: LifecycleWithSteps) => void;
  onCancel: () => void;
}) {
  const { busy, error, run } = useSend(onSaved);
  const owner = isOwnerRole(viewerRole);
  const [salaried, setSalaried] = useState(false);

  function submit(ev: React.FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const { amount, ...form } = Object.fromEntries(new FormData(ev.currentTarget));
    run("/api/staffing", "POST", {
      kind: "onboarding",
      ...form,
      pay_type: salaried ? "salaried" : "hourly",
      [salaried ? "annual_salary" : "pay_rate"]: amount,
    });
  }

  return (
    <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
      <Body>
        <div className="space-y-3">
          <Label text="Legal name" hint="as it should appear on their paycheck">
            <input name="legal_name" required maxLength={100} autoComplete="off" className={field} />
          </Label>
          <Label text="Goes by" hint="optional, shown on the schedule">
            <input name="preferred_name" maxLength={100} autoComplete="off" className={field} />
          </Label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Label text="Personal email"><input name="email" type="email" required autoComplete="off" className={field} /></Label>
            <Label text="Phone"><input name="phone" type="tel" autoComplete="off" className={field} /></Label>
            <Label text="First day worked" hint="training counts"><input name="start_date" type="date" className={field} /></Label>
            <Label text="Role">
              <select name="role" defaultValue="employee" className={field}>
                {assignableRoles({ role: viewerRole }).map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
              </select>
            </Label>
            <Label text="Pay">
              <select value={salaried ? "salaried" : "hourly"} onChange={(e) => setSalaried(e.target.value === "salaried")} className={field}>
                <option value="hourly">Hourly</option>
                <option value="salaried" disabled={!owner}>{owner ? "Salary" : "Salary (owners only)"}</option>
              </select>
            </Label>
            <Label text={salaried ? "Dollars a year" : "Dollars an hour"}>
              <input name="amount" type="number" min="0" step="any" className={field} />
            </Label>
          </div>
          <p className="text-xs text-slate-500">
            They enter their Social Security number, date of birth, home address and bank details themselves in
            QuickBooks Workforce. Don&rsquo;t type any of those here.
          </p>
          <ErrorLine text={error} />
        </div>
      </Body>
      <Footer>
        <button type="button" onClick={onCancel} className={quiet}>Cancel</button>
        <button type="submit" disabled={busy} className={primary}>{busy ? "Adding…" : "Add employee"}</button>
      </Footer>
    </form>
  );
}

function OffboardForm({
  employee,
  onSaved,
  onCancel,
}: {
  employee: { id: string; name: string };
  onSaved: (rec: LifecycleWithSteps) => void;
  onCancel: () => void;
}) {
  const { busy, error, run } = useSend(onSaved);

  function submit(ev: React.FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const form = Object.fromEntries(new FormData(ev.currentTarget));
    run("/api/staffing", "POST", { kind: "offboarding", employee_id: employee.id, ...form });
  }

  return (
    <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
      <Body>
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Label text="Last day"><input name="last_day" type="date" required className={field} /></Label>
            <Label text="Reason">
              <select name="reason" className={field}>
                {OFFBOARD_REASONS.map((r) => <option key={r}>{r}</option>)}
              </select>
            </Label>
          </div>
          <Label text="Note" hint="optional"><input name="reason_note" autoComplete="off" className={field} /></Label>
          <Label text="Block their sign-in">
            <select name="block_when" className={field}>
              {BLOCK_WHEN.map((w) => <option key={w} value={w}>{BLOCK_WHEN_LABELS[w]}</option>)}
            </select>
          </Label>
          <p className="text-xs text-slate-500">
            Their hours are kept, and they stay on payroll until you tick final pay.
          </p>
          <ErrorLine text={error} />
        </div>
      </Body>
      <Footer>
        <button type="button" onClick={onCancel} className={quiet}>Cancel</button>
        <button type="submit" disabled={busy} className={primary}>{busy ? "Starting…" : "Start offboarding"}</button>
      </Footer>
    </form>
  );
}

function RecordList({ records, onView }: { records: LifecycleWithSteps[]; onView: (v: StaffingView) => void }) {
  const open = records.filter((r) => r.status === "open");
  const finished = records.filter((r) => r.status !== "open");
  const row = (r: LifecycleWithSteps) => {
    const next = r.steps.find((s) => s.mode !== "auto" && !stepFinished(s) && !stepWait(s, r.steps, new Date()));
    return (
      <li key={r.id}>
        <button
          type="button"
          onClick={() => onView({ kind: "record", id: r.id })}
          className="w-full text-left rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-3 hover:bg-slate-50 dark:hover:bg-slate-800"
        >
          <span className="text-sm text-slate-900 dark:text-slate-100">{recordName(r)}</span>
          <span className="block text-xs text-slate-500">
            {r.status === "open" ? `${progressLabel(r)}${next ? `. Next for you: ${next.label}` : ""}` : r.status === "done" ? "Finished" : "Cancelled"}
          </span>
        </button>
      </li>
    );
  };
  return (
    <Body>
      {open.length === 0 && <p className="text-sm text-slate-500">Nobody is being set up or leaving.</p>}
      <ul className="space-y-2">{open.map(row)}</ul>
      {finished.length > 0 && (
        <details className="mt-4">
          <summary className="cursor-pointer text-xs text-slate-500">Finished ({finished.length})</summary>
          <ul className="mt-2 space-y-2">{finished.map(row)}</ul>
        </details>
      )}
    </Body>
  );
}

function Checklist({
  rec,
  nameById,
  onSaved,
}: {
  rec: LifecycleWithSteps;
  nameById: Record<string, string>;
  onSaved: (rec: LifecycleWithSteps) => void;
}) {
  const { busy, error, run } = useSend(onSaved);
  const open = rec.status === "open";
  const leaving = rec.kind === "offboarding";
  const blocked = rec.steps.some((s) => s.key === "sign_in_block" && s.status === "done");
  const now = new Date();
  const auto = rec.steps.filter((s) => s.mode === "auto");
  const yours = rec.steps.filter((s) => s.mode !== "auto");
  const stepUrl = (s: LifecycleStep) => `/api/staffing/${rec.id}/steps/${s.key}`;

  function cancel() {
    const warning = leaving
      ? blocked
        ? "Stop this checklist? Their sign-in stays blocked. To let them back in, use Add employee with the same email."
        : "Stop this offboarding? Shifts already opened up stay open."
      : "Stop this checklist? Accounts already set up stay as they are.";
    if (window.confirm(warning)) run(`/api/staffing/${rec.id}`, "PATCH", { status: "cancelled" });
  }

  const row = (s: LifecycleStep) => (
    <StepRow
      key={s.key}
      step={s}
      wait={stepFinished(s) ? null : stepWait(s, rec.steps, now)}
      by={s.completed_by ? nameById[s.completed_by] : undefined}
      open={open}
      busy={busy}
      onTick={(body) => run(stepUrl(s), "PATCH", body)}
      onRun={(body) => run(`/api/staffing/${rec.id}/run`, "POST", body)}
    />
  );

  return (
    <>
      <Body>
        <ErrorLine text={error} />
        {leaving && (
          <p className="mb-3 text-sm text-slate-500">
            {`Last day ${fmtDate(`${rec.form.last_day}T12:00:00Z`)}. ${rec.form.reason}${rec.form.reason_note ? `: ${rec.form.reason_note}` : ""}.`}
          </p>
        )}
        <h3 className="text-xs font-semibold text-slate-500">Done by the computer</h3>
        <ul className="mb-4">{auto.map(row)}</ul>
        <h3 className="text-xs font-semibold text-slate-500">For you to do and tick</h3>
        <ul>{yours.map(row)}</ul>
      </Body>
      <Footer>
        <span className="mr-auto text-xs text-slate-500">
          {rec.status === "done" ? "All done" : rec.status === "cancelled" ? "Cancelled" : progressLabel(rec)}
        </span>
        {open && <button type="button" onClick={cancel} disabled={busy} className={link}>{leaving ? "Stop offboarding" : "Stop checklist"}</button>}
        {rec.status === "cancelled" && (
          <button type="button" onClick={() => run(`/api/staffing/${rec.id}`, "PATCH", { status: "open" })} disabled={busy} className={quiet}>
            Reopen
          </button>
        )}
      </Footer>
    </>
  );
}

function waitText(wait: StepWait, auto: boolean): string {
  if (wait.kind === "manager") return "Waiting for you. They can still sign in.";
  return wait.kind === "step" ? `After: ${wait.label}.` : `${auto ? "At" : "From"} ${fmtDateTime(wait.until)}.`;
}

function StepRow({
  step,
  wait,
  by,
  open,
  busy,
  onTick,
  onRun,
}: {
  step: LifecycleStep;
  wait: StepWait | null;
  by: string | undefined;
  open: boolean;
  busy: boolean;
  onTick: (body: Record<string, unknown>) => void;
  onRun: (body: Record<string, unknown>) => void;
}) {
  const [note, setNote] = useState("");
  const [qboId, setQboId] = useState("");
  const [more, setMore] = useState(false);
  const finished = stepFinished(step);
  const auto = step.mode === "auto";
  const locked = wait?.kind === "step";
  const canTick = open && !auto && !locked;

  function tick() {
    if (finished) {
      if (window.confirm(`Untick "${step.label}"?`)) onTick({ reopen: true });
      return;
    }
    onTick({ note, ...(step.key === "qbo_create_employee" ? { qbo_employee_id: qboId } : {}) });
  }

  return (
    <li className={`flex gap-3 py-2.5 border-t border-slate-200 dark:border-slate-800 ${locked ? "opacity-60" : ""}`}>
      {auto ? (
        <span
          aria-hidden
          className={`mt-0.5 h-4 w-4 shrink-0 rounded-full text-[10px] leading-4 text-center ${finished ? "bg-emerald-500 text-slate-950" : "border border-dashed border-slate-400"}`}
        >
          {finished ? "✓" : ""}
        </span>
      ) : (
        <input type="checkbox" aria-label={step.label} checked={finished} disabled={!canTick || busy} onChange={tick} className="mt-0.5 h-4 w-4 shrink-0" />
      )}
      <div className="min-w-0 flex-1 text-sm text-slate-900 dark:text-slate-100">
        <div className="flex items-baseline justify-between gap-3">
          <span>{step.label}</span>
          {!finished && step.detail.link && (
            <a href={step.detail.link} target="_blank" rel="noreferrer" className="shrink-0 text-xs text-emerald-600 dark:text-emerald-400 underline">
              Open
            </a>
          )}
        </div>
        {!finished && wait && <p className="text-xs text-slate-500">{waitText(wait, auto)}</p>}
        {!finished && !locked && step.detail.lines?.map((l) => <p key={l} className="text-xs text-slate-500">{l}</p>)}
        {step.result && (
          <p className={`text-xs ${step.status === "failed" ? "text-rose-600 dark:text-rose-400" : "text-slate-500"}`}>
            {step.status === "failed" ? `Didn't work: ${step.result}` : step.result}
          </p>
        )}
        {finished && !auto && (
          <p className="text-xs text-slate-500">
            {step.status === "skipped" ? "Not needed" : "Done"}{by ? `, ${by}` : ""}{step.completed_at ? `, ${fmtDateTime(step.completed_at)}` : ""}
          </p>
        )}
        {open && auto && step.status === "failed" && (
          <button type="button" onClick={() => onRun({})} disabled={busy} className="mt-1 text-xs text-emerald-600 dark:text-emerald-400 underline disabled:opacity-50">
            Try again
          </button>
        )}
        {open && wait?.kind === "manager" && (
          <button type="button" onClick={() => onRun({ release: step.key })} disabled={busy} className="mt-1 text-xs text-emerald-600 dark:text-emerald-400 underline disabled:opacity-50">
            Block now
          </button>
        )}
        {canTick && !finished && step.key === "qbo_create_employee" && (
          <input
            aria-label="QuickBooks employee id"
            value={qboId}
            onChange={(e) => setQboId(e.target.value)}
            placeholder="QuickBooks employee id, from the page address"
            className={`${field} text-xs`}
          />
        )}
        {canTick && !finished && !more && (
          <button type="button" onClick={() => setMore(true)} className={`mt-1 ${link}`}>
            {canSkip(step) ? "Note or skip" : "Note"}
          </button>
        )}
        {canTick && !finished && more && (
          <div className="mt-1 flex items-center gap-2">
            <input aria-label={`Note for ${step.label}`} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note, saved when you tick" className={`${field} !mt-0 text-xs`} />
            {canSkip(step) && (
              <button type="button" onClick={() => onTick({ note, skipped: true })} disabled={busy} className={`shrink-0 ${link}`}>Not needed</button>
            )}
          </div>
        )}
      </div>
    </li>
  );
}
