"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { Deal } from "@/lib/types";
import { createClient } from "@/lib/supabase/client";
import { easternTodayYmd, fmtEasternDateTime } from "@/lib/dateFormat";
import {
  buildCoiAnswers,
  buildCoiSentPatch,
  canCancelCoiRequest,
  coiAnswerProblems,
  coiButton,
  coiProgressLines,
  coiStatus,
  COI_HOLDER_TYPES,
  COI_WORDING_OPTIONS,
  CUSTOM_WORDING,
  daysUntil,
  finalizeCoiAnswers,
  HOLDER_LINE_MAX,
  HOLDER_LINES_MAX,
  isOpenCoiRequest,
  JOB_DESCRIPTION_WORDING,
  US_STATES,
  withHolderLine,
  withWording,
  type CoiAnswers,
  type CoiButton as CoiButtonFace,
  type CoiHolderType,
  type CoiWording,
} from "@/lib/coi";
import {
  cancelCoiRequest,
  loadLatestCoiRequest,
  requestCoi,
  type CoiLoad,
  type CoiWrite,
} from "@/lib/coiRequests";

// The deal page's Certificate of Insurance button and its popup
// (withers-ventures-home #795). The button shows on deals with
// coi_required = 1: red while a certificate is still needed, green once it is
// marked sent, its label carrying the newest request's stage. The popup holds
// Hartford's own request fields pre-filled from the deal, Request COI (a
// `pending` coi_requests row the Dell worker picks up), the request's
// progress, and Mark COI sent. Rules and wording: lib/coi.ts; reads and
// writes: lib/coiRequests.ts. Nothing here sends anything to the customer.

/** How often the open popup re-reads the request while the Dell works it. */
const POLL_MS = 4000;

const TONE: Record<CoiButtonFace["tone"], string> = {
  red: "bg-rose-500/20 text-rose-100 border-rose-500/50 hover:bg-rose-500/30",
  green: "bg-emerald-500/20 text-emerald-100 border-emerald-500/50 hover:bg-emerald-500/30",
};

const INPUT =
  "bg-slate-800 border border-slate-700 text-slate-100 rounded px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-slate-500 disabled:opacity-40";

export default function CoiButton({
  deal,
  onDealUpdate,
  open,
  onOpenChange,
}: {
  deal: Deal;
  onDealUpdate?: (deal: Deal) => void;
  /** The drawer owns this, so Escape closes the popup before the drawer. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const supabase = useMemo(() => createClient(), []);
  const status = coiStatus(deal, easternTodayYmd());
  const required = status !== "not_required";
  const [load, setLoad] = useState<CoiLoad | null>(null);

  const refresh = useCallback(async () => {
    setLoad(await loadLatestCoiRequest(supabase, deal.id));
  }, [supabase, deal.id]);

  // The newest request, read once per deal so the button can name its stage.
  useEffect(() => {
    setLoad(null);
    if (required) void refresh();
  }, [required, refresh]);

  // While the popup is open, follow the request as the Dell moves it along.
  useEffect(() => {
    if (!open || !required) return;
    const t = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(t);
  }, [open, required, refresh]);

  const latest = load?.state === "ready" ? load.latest : null;
  const button = coiButton(status, latest);
  if (!button) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => onOpenChange(true)}
        className={`w-full text-left text-sm font-medium border rounded-md px-3 py-2 ${TONE[button.tone]}`}
      >
        {button.label}
      </button>
      {open && (
        <CoiDialog
          deal={deal}
          load={load}
          onClose={() => onOpenChange(false)}
          onDealUpdate={onDealUpdate}
          onChanged={refresh}
        />
      )}
    </>
  );
}

export function CoiDialog({
  deal,
  load,
  onClose,
  onDealUpdate,
  onChanged,
}: {
  deal: Deal;
  /** The newest request; null while the first read is in flight. */
  load: CoiLoad | null;
  onClose: () => void;
  onDealUpdate?: (deal: Deal) => void;
  /** Re-read the request after this popup wrote it. */
  onChanged: () => Promise<void>;
}) {
  const supabase = useMemo(() => createClient(), []);
  const [answers, setAnswers] = useState<CoiAnswers>(() => buildCoiAnswers(deal));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const today = easternTodayYmd();
  const status = coiStatus(deal, today);
  const dUntil = daysUntil(deal.event_date, today);
  const latest = load?.state === "ready" ? load.latest : null;
  const problems = coiAnswerProblems(answers);
  const openRequest = isOpenCoiRequest(latest);
  const canRequest =
    load?.state === "ready" && !openRequest && problems.length === 0 && !busy;

  function set<K extends keyof CoiAnswers>(key: K, value: CoiAnswers[K]) {
    setAnswers((prev) => ({ ...prev, [key]: value }));
  }

  function toggleWording(w: CoiWording, on: boolean) {
    setAnswers((prev) => withWording(prev, w, on));
  }

  function setNameLine(i: number, value: string) {
    setAnswers((prev) => withHolderLine(prev, i, value));
  }

  async function write(run: () => Promise<CoiWrite>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    const out = await run();
    if (out.state === "error") setError(out.message);
    await onChanged();
    setBusy(false);
  }

  async function writeSentAt(value: string | null) {
    if (busy) return;
    // Clearing the stamp re-opens the prod conformance red for this deal, so
    // guard it behind a confirm: a mis-click must not silently un-send a COI.
    if (value === null && !confirm("Clear the COI-sent mark? This re-opens the conformance check for this deal.")) {
      return;
    }
    setBusy(true);
    setError(null);
    const patch = buildCoiSentPatch(value, new Date().toISOString());
    const { error } = await supabase.from("deals").update(patch).eq("id", deal.id);
    setBusy(false);
    if (error) {
      setError(`Couldn’t save: ${error.message}`);
      return;
    }
    onDealUpdate?.({ ...deal, ...patch });
  }

  const nameLines = Array.from({ length: HOLDER_LINES_MAX }, (_, i) => answers.holder_name[i] ?? "");

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-label="Certificate of Insurance"
        className="bg-slate-900 border border-slate-700 rounded-lg shadow-2xl w-full max-w-xl max-h-[90vh] overflow-y-auto p-4 sm:p-5 space-y-4 text-sm text-slate-200"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2">
          <h3 className="text-base font-semibold text-slate-100">Certificate of Insurance</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="text-slate-500 hover:text-slate-200 text-xl leading-none">
            ×
          </button>
        </div>

        {status === "sent" ? (
          <div className="rounded-md border border-emerald-500/30 bg-emerald-500/5 px-3 py-2 text-emerald-100">
            Marked sent{deal.coi_sent_at ? ` ${fmtEasternDateTime(deal.coi_sent_at)}` : ""}.
            <button
              type="button"
              onClick={() => writeSentAt(null)}
              disabled={busy}
              className="ml-2 text-xs text-slate-400 underline underline-offset-2 hover:text-slate-200 disabled:opacity-50"
            >
              Undo
            </button>
          </div>
        ) : status === "needed_urgent" && dUntil !== null ? (
          <div className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-rose-200">
            The event is {dUntil === 0 ? "today" : `in ${dUntil} day${dUntil === 1 ? "" : "s"}`}: the venue can refuse entry without proof of insurance.
          </div>
        ) : null}

        <p className="text-xs text-slate-400">
          Request COI sends this form to Hartford from the office computer, and the certificate comes back to admin@.
          Nothing goes to the customer until you send the draft reply yourself.
        </p>

        <section className="space-y-1">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Progress</h4>
          {load === null ? (
            <p className="text-slate-400">Loading the request…</p>
          ) : load.state === "not_set_up" ? (
            <p className="text-amber-200">
              Requesting from here is not switched on yet. Request the certificate in Hartford&apos;s Business Service Center,
              then press Mark COI sent.
            </p>
          ) : load.state === "error" ? (
            <p className="text-rose-200">Couldn’t read the request: {load.message}</p>
          ) : latest === null ? (
            <p className="text-slate-400">No certificate requested for this deal yet.</p>
          ) : (
            <>
              <ul className="list-disc pl-5 space-y-1 text-slate-300">
                {coiProgressLines(latest, fmtEasternDateTime).map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
              {canCancelCoiRequest(latest) && (
                <button
                  type="button"
                  onClick={() => write(() => cancelCoiRequest(supabase, latest.id, new Date().toISOString()))}
                  disabled={busy}
                  className="text-xs text-slate-400 underline underline-offset-2 hover:text-slate-200 disabled:opacity-50"
                >
                  Cancel this request
                </button>
              )}
            </>
          )}
        </section>

        <section className="space-y-3">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">What Hartford is asked</h4>

          <fieldset className="space-y-1">
            <legend className="text-xs text-slate-400">Is there a written contract, agreement or permit with the holder?</legend>
            <div className="flex gap-4">
              {[true, false].map((v) => (
                <label key={String(v)} className="flex items-center gap-1.5">
                  <input type="radio" name="coi-written-contract" checked={answers.written_contract === v} onChange={() => set("written_contract", v)} />
                  {v ? "Yes" : "No"}
                </label>
              ))}
            </div>
          </fieldset>

          <label className="flex flex-col gap-1">
            <span className="text-xs text-slate-400">Who is the certificate holder to us?</span>
            <select className={INPUT} value={answers.holder_type} onChange={(e) => set("holder_type", e.target.value as CoiHolderType)}>
              {COI_HOLDER_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>

          <fieldset className="space-y-1">
            <legend className="text-xs text-slate-400">Wording on the certificate (tick none if the holder asked for none)</legend>
            {COI_WORDING_OPTIONS.map((w) => (
              <div key={w}>
                <label className="flex items-start gap-1.5">
                  <input type="checkbox" className="mt-1" checked={answers.wording.includes(w)} onChange={(e) => toggleWording(w, e.target.checked)} />
                  <span>{w}</span>
                </label>
                {w === JOB_DESCRIPTION_WORDING && answers.wording.includes(w) && (
                  <input
                    className={`${INPUT} w-full mt-1`}
                    placeholder="Job description or contract number, one line"
                    value={answers.job_description ?? ""}
                    onChange={(e) => set("job_description", e.target.value)}
                  />
                )}
                {w === CUSTOM_WORDING && answers.wording.includes(w) && (
                  <>
                    <textarea
                      className={`${INPUT} w-full mt-1`}
                      rows={3}
                      placeholder="The exact wording the holder asked for"
                      value={answers.custom_wording ?? ""}
                      onChange={(e) => set("custom_wording", e.target.value)}
                    />
                    <p className="text-xs text-amber-200">
                      Custom wording goes to Hartford&apos;s review: the certificate takes hours to days instead of seconds.
                    </p>
                  </>
                )}
              </div>
            ))}
          </fieldset>

          <fieldset className="space-y-1">
            <legend className="text-xs text-slate-400">
              Holder name, as it prints on the certificate ({HOLDER_LINES_MAX} lines, {HOLDER_LINE_MAX} characters each)
            </legend>
            {nameLines.map((line, i) => {
              const over = line.trim().length > HOLDER_LINE_MAX;
              return (
                <div key={i} className="flex items-center gap-2">
                  <input
                    className={`${INPUT} flex-1 ${over ? "border-rose-500" : ""}`}
                    aria-label={`Holder name line ${i + 1}`}
                    value={line}
                    onChange={(e) => setNameLine(i, e.target.value)}
                  />
                  <span className={`text-xs tabular-nums w-12 text-right ${over ? "text-rose-300" : "text-slate-500"}`}>
                    {line.trim().length}/{HOLDER_LINE_MAX}
                  </span>
                </div>
              );
            })}
          </fieldset>

          <div className="grid grid-cols-1 sm:grid-cols-6 gap-2">
            <label className="flex flex-col gap-1 sm:col-span-6">
              <span className="text-xs text-slate-400">Street address</span>
              <input className={INPUT} value={answers.street} onChange={(e) => set("street", e.target.value)} />
            </label>
            <label className="flex flex-col gap-1 sm:col-span-3">
              <span className="text-xs text-slate-400">City</span>
              <input className={INPUT} value={answers.city} onChange={(e) => set("city", e.target.value)} />
            </label>
            <label className="flex flex-col gap-1 sm:col-span-1">
              <span className="text-xs text-slate-400">State</span>
              <select className={INPUT} value={answers.state} onChange={(e) => set("state", e.target.value)}>
                <option value="">--</option>
                {US_STATES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 sm:col-span-2">
              <span className="text-xs text-slate-400">ZIP</span>
              <input className={INPUT} value={answers.zip} onChange={(e) => set("zip", e.target.value)} />
            </label>
          </div>

          {problems.length > 0 && (
            <ul className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200 list-disc pl-6 space-y-0.5">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
        </section>

        {error && <div className="text-rose-200 bg-rose-950 border border-rose-900 rounded px-3 py-2">{error}</div>}

        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={() => write(() => requestCoi(supabase, deal.id, finalizeCoiAnswers(answers)))}
            disabled={!canRequest}
            title={openRequest ? "A request for this deal is already in progress" : undefined}
            className="text-sm rounded-md px-3 py-1.5 border bg-sky-500/20 text-sky-100 border-sky-500/40 hover:bg-sky-500/30 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {busy ? "Working…" : "Request COI"}
          </button>
          {status !== "sent" && (
            <button
              type="button"
              onClick={() => writeSentAt(new Date().toISOString())}
              disabled={busy}
              className="text-sm rounded-md px-3 py-1.5 border bg-emerald-500/20 text-emerald-100 border-emerald-500/40 hover:bg-emerald-500/30 disabled:opacity-50"
            >
              Mark COI sent
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
