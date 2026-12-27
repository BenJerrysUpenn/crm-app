"use client";

import { useState } from "react";
import Link from "next/link";

type Result = {
  mark_clear: boolean;
  numbers: number;
  matched: number;
  cleared: number;
};

/**
 * Paste Pennsylvania's own state list, stamp the base (bj-finance #420). It is
 * separate from the national registry (RegistryImportForm) and is sold by its
 * administrator as plain text, so a textarea does.
 */
export default function DncImportForm() {
  const [csv, setCsv] = useState("");
  const [markClear, setMarkClear] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  async function submit() {
    if (busy) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res = await fetch("/api/call-desk/dnc/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ csv, mark_clear: markClear }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(payload.error || `Import failed (${res.status})`);
        return;
      }
      setResult(payload as Result);
      setCsv("");
    } catch {
      setError("Could not reach the CRM.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="px-3 sm:px-6 py-4 max-w-2xl">
      <h2 className="mt-6 text-lg font-semibold text-slate-100">
        Pennsylvania state list
      </h2>
      <p className="mt-1 text-xs text-slate-500">
        A separate list that Pennsylvania sells. Paste it here if we hold it:
        every 10-digit number in it is matched against our contacts and blocked
        on{" "}
        <Link
          href="/call-desk"
          className="text-sky-400 hover:text-sky-300 underline underline-offset-2"
        >
          the call desk
        </Link>
        .
      </p>

      <div className="mt-4 space-y-4">
        <label className="block">
          <span className="block text-xs text-slate-400 mb-1">
            The numbers — one per line, or any CSV with a phone column
          </span>
          <textarea
            rows={10}
            value={csv}
            onChange={(e) => setCsv(e.target.value)}
            placeholder={"2155550134\n2675550199\n..."}
            className="w-full text-sm font-mono bg-slate-800 border border-slate-700 text-slate-100 rounded px-3 py-2 focus:outline-none focus:ring-2 focus:ring-slate-500"
          />
        </label>

        <label className="flex items-start gap-3 px-3 py-3 rounded-md border border-slate-700 bg-slate-900 cursor-pointer">
          <input
            type="checkbox"
            checked={markClear}
            onChange={(e) => setMarkClear(e.target.checked)}
            className="mt-1 h-5 w-5 accent-slate-400 shrink-0"
          />
          <span className="min-w-0">
            <span className="block text-sm text-slate-100">
              This is the complete Pennsylvania list
            </span>
            <span className="block text-xs text-slate-400">
              Marks every other number as not on the Pennsylvania list for the
              next 31 days. Leave it off for a partial file. Numbers already
              flagged by a list or by the customer are never cleared either way.
            </span>
          </span>
        </label>

        {error && (
          <div className="rounded-md border border-rose-900 bg-rose-950 px-3 py-2 text-sm text-rose-200">
            {error}
          </div>
        )}

        {result && (
          <div className="rounded-md border border-emerald-900 bg-emerald-950/60 px-3 py-3 text-sm text-emerald-100">
            <p className="font-medium">List loaded.</p>
            <ul className="mt-1 space-y-0.5 text-emerald-200/90">
              <li>{result.numbers.toLocaleString()} numbers read from the file</li>
              <li>
                {result.matched.toLocaleString()} prospects flagged as on the list
              </li>
              <li>
                {result.mark_clear
                  ? `${result.cleared.toLocaleString()} prospects marked not on the list`
                  : "nothing marked clear (partial file)"}
              </li>
            </ul>
          </div>
        )}

        <button
          type="button"
          onClick={submit}
          disabled={busy || !csv.trim()}
          className="min-h-[44px] w-full text-sm font-medium rounded-md bg-emerald-600 hover:bg-emerald-500 text-white border border-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {busy ? "Loading…" : "Load the list"}
        </button>
      </div>
    </div>
  );
}
