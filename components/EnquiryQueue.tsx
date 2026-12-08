"use client";

import { useState } from "react";
import Toast from "@/components/Toast";
import { fmtNaiveUtcDateTime } from "@/lib/dateFormat";
import {
  removeCandidate,
  type NonFormCandidate,
} from "@/lib/nonFormCandidates";

// The non-form enquiry queue (withers-ventures-home #251 CH-22): the threads
// the catering sweep flagged as possible enquiries but could not match to a
// deal, waiting on a human. Each card shows who wrote, the subject, a snippet
// and when we first saw it. Dismiss marks the row `dismissed` in the database
// (POST /api/enquiries/:id/dismiss) so the sweep stops re-flagging it.
//
// Dismiss is optimistic: the card leaves at once and comes back with a toast if
// the write fails, the same shape the board uses for a stage move. Nothing is
// kept in the browser — the list is re-read from the database on every load.
//
// Bless (run intake, create + link the deal) is a separate #251 follow-up leaf
// and is deliberately not offered here.
export default function EnquiryQueue({
  initialCandidates,
}: {
  initialCandidates: NonFormCandidate[];
}) {
  const [candidates, setCandidates] =
    useState<NonFormCandidate[]>(initialCandidates);
  const [pending, setPending] = useState<ReadonlySet<number>>(new Set());
  const [toast, setToast] = useState<string | null>(null);

  async function dismiss(candidate: NonFormCandidate) {
    if (pending.has(candidate.id)) return;
    setPending((p) => new Set(p).add(candidate.id));
    // Optimistic: drop the card now; restore it on failure.
    setCandidates((list) => removeCandidate(list, candidate.id));
    try {
      const res = await fetch(`/api/enquiries/${candidate.id}/dismiss`, {
        method: "POST",
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        throw new Error(body.error ?? `Dismiss failed (${res.status})`);
      }
    } catch (e) {
      setCandidates((list) =>
        [...list, candidate].sort((a, b) =>
          a.first_seen_at < b.first_seen_at ? -1 : 1,
        ),
      );
      setToast(
        e instanceof Error
          ? `Could not dismiss: ${e.message}`
          : "Could not dismiss this enquiry",
      );
    } finally {
      setPending((p) => {
        const next = new Set(p);
        next.delete(candidate.id);
        return next;
      });
    }
  }

  if (candidates.length === 0) {
    return (
      <div className="p-8 text-slate-400 text-sm">
        No enquiries waiting. New-thread catering emails the sweep could not
        match to a deal show up here for a human to triage.
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 max-w-3xl mx-auto w-full">
      <p className="text-sm text-slate-400 mb-4">
        {candidates.length} enquir{candidates.length === 1 ? "y" : "ies"}{" "}
        waiting — new-thread catering emails the sweep could not match to a
        deal. Dismiss the ones that are not enquiries so the sweep stops
        flagging them.
      </p>
      <ul className="flex flex-col gap-3">
        {candidates.map((c) => (
          <li
            key={c.id}
            className="rounded-lg border border-slate-800 bg-slate-900 p-4"
          >
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="text-slate-100 font-medium truncate">
                  {c.subject?.trim() || "(no subject)"}
                </div>
                <div className="text-sm text-slate-400 truncate">
                  {c.sender?.trim() || "(unknown sender)"}
                </div>
              </div>
              <button
                onClick={() => dismiss(c)}
                disabled={pending.has(c.id)}
                className="shrink-0 text-sm rounded-md px-3 py-1.5 border border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700 disabled:opacity-50"
              >
                Dismiss
              </button>
            </div>
            {c.snippet?.trim() ? (
              <p className="mt-2 text-sm text-slate-300 whitespace-pre-wrap break-words">
                {c.snippet.trim()}
              </p>
            ) : null}
            <div className="mt-2 text-xs text-slate-500">
              First seen {fmtNaiveUtcDateTime(c.first_seen_at)}
            </div>
          </li>
        ))}
      </ul>
      {toast ? (
        <Toast
          message={toast}
          kind="error"
          onDismiss={() => setToast(null)}
        />
      ) : null}
    </div>
  );
}
