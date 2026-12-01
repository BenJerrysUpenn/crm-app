"use client";

import { useMemo, useState } from "react";
import type { Deal } from "@/lib/types";
import { createClient } from "@/lib/supabase/client";
import { easternTodayYmd, fmtEasternDate } from "@/lib/dateFormat";
import { earliestWakeDate, isSnoozed, wakeCountdown } from "@/lib/snooze";
import { snoozeDeal, wakeDeal } from "@/lib/snoozeWrite";

// The deal drawer's Snooze button (withers-ventures-home #777). Only an Open
// deal shows it. Awake: "Snooze" opens a calendar date picker, earliest
// tomorrow. Asleep: the exact wake date and a Wake button. A different date
// means Wake, then Snooze again.

const BUTTON =
  "text-xs sm:text-sm rounded-md px-2 sm:px-3 py-1 sm:py-1.5 border disabled:opacity-40 disabled:cursor-not-allowed";

export default function SnoozeControl({
  deal,
  onDealUpdate,
  writes,
  today: todayOverride,
}: {
  deal: Deal;
  onDealUpdate?: (deal: Deal) => void;
  /** PROTOTYPE ONLY (branch prototype/777-snooze): in-memory writes. */
  writes?: {
    snooze: (id: number, wake: string) => ReturnType<typeof wakeDeal>;
    wake: (id: number) => ReturnType<typeof wakeDeal>;
  };
  /** PROTOTYPE ONLY: a pretend today. */
  today?: string;
}) {
  const supabase = useMemo(() => createClient(), []);
  const [picking, setPicking] = useState(false);
  const [date, setDate] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (deal.stage !== "Open") return null;
  const today = todayOverride ?? easternTodayYmd();
  const min = earliestWakeDate(today);

  async function save(write: () => ReturnType<typeof wakeDeal>) {
    setBusy(true);
    setError(null);
    const out = await write();
    setBusy(false);
    if (out.error) {
      setError(out.error);
      return;
    }
    setPicking(false);
    setDate("");
    onDealUpdate?.({
      ...deal,
      snoozed_until: out.snoozed_until,
      snoozed_at: out.snoozed_at,
    });
  }

  if (isSnoozed(deal, today)) {
    return (
      <span className="flex items-center gap-2">
        <span
          className="text-xs sm:text-sm text-slate-300"
          title={wakeCountdown(deal.snoozed_until!, today)}
        >
          Snoozed, wakes {fmtEasternDate(deal.snoozed_until!)}
        </span>
        <button
          type="button"
          disabled={busy}
          onClick={() => save(() => (writes ? writes.wake(deal.id) : wakeDeal(supabase, deal.id)))}
          className={`${BUTTON} bg-sky-500/20 text-sky-200 border-sky-500/40 hover:bg-sky-500/30`}
          title="End the snooze now: the deal goes back in the Open column"
        >
          {busy ? "Waking…" : "Wake"}
        </button>
        {error && <span className="text-xs text-rose-300">{error}</span>}
      </span>
    );
  }

  if (!picking) {
    return (
      <button
        type="button"
        onClick={() => setPicking(true)}
        className={`${BUTTON} bg-slate-700/40 text-slate-200 border-slate-600 hover:bg-slate-700/60`}
        title="Take this deal off the board until a date you pick"
      >
        Snooze
      </button>
    );
  }

  return (
    <span className="flex items-center gap-2">
      <input
        type="date"
        aria-label="Wake date"
        min={min}
        value={date}
        onChange={(e) => setDate(e.target.value)}
        className="text-xs sm:text-sm bg-slate-900 text-slate-100 border border-slate-600 rounded-md px-2 py-1 [color-scheme:dark]"
      />
      <button
        type="button"
        disabled={busy || date < min}
        onClick={() =>
          save(() => (writes ? writes.snooze(deal.id, date) : snoozeDeal(supabase, deal.id, date)))
        }
        className={`${BUTTON} bg-sky-500/20 text-sky-200 border-sky-500/40 hover:bg-sky-500/30`}
      >
        {busy ? "Snoozing…" : "Snooze"}
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          setPicking(false);
          setDate("");
          setError(null);
        }}
        className="text-xs text-slate-400 hover:text-slate-200"
      >
        Cancel
      </button>
      {error && <span className="text-xs text-rose-300">{error}</span>}
    </span>
  );
}
