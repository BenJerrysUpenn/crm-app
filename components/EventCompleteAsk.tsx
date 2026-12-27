"use client";

import { useCallback, useRef, useState, type ReactNode } from "react";
import type { Stage } from "@/lib/stages";
import type { Deal } from "@/lib/types";
import {
  answerAsk,
  paymentInWords,
  requestMove,
  type AskDeps,
  type Asking,
  type EventCompleteChoice,
} from "@/lib/eventCompleteAsk";

// The ask before a deal that is not Paid in Full moves to Event Complete
// (withers-ventures-home #866). The board and the calendar both route every
// stage move (drag, and the drawer's stage list) through useEventCompleteAsk.

const CHOICES: ReadonlyArray<{
  choice: EventCompleteChoice;
  label: string;
  does: string;
  className: string;
}> = [
  {
    choice: "paid",
    label: "It's paid in full",
    does: "Marks it Paid in Full and moves it to Event Complete.",
    className: "bg-emerald-500/15 border-emerald-500/40 hover:bg-emerald-500/25 text-emerald-100",
  },
  {
    choice: "marketing",
    label: "Marketing event or comp",
    does: "No charge. Moves it to Closed Marketing Event instead.",
    className: "bg-zinc-500/15 border-zinc-500/40 hover:bg-zinc-500/25 text-zinc-100",
  },
  {
    choice: "cancel",
    label: "Cancel",
    does: "Leaves the deal where it is.",
    className: "bg-transparent border-slate-700 hover:bg-slate-800 text-slate-300",
  },
];

export function dealName(deal: Pick<Deal, "id" | "company" | "contact_first_name" | "contact_last_name">): string {
  const contact = [deal.contact_first_name, deal.contact_last_name].filter(Boolean).join(" ");
  return deal.company || contact || `Deal #${deal.id}`;
}

export function EventCompleteAskDialog({
  name,
  paymentStatus,
  onChoose,
}: {
  name: string;
  paymentStatus: string | null;
  onChoose: (choice: EventCompleteChoice) => void;
}) {
  const title = "Not paid in full";
  return (
    <div
      className="fixed inset-0 z-[60] bg-black/60 flex items-center justify-center p-4"
      onClick={() => onChoose("cancel")}
    >
      <div
        role="dialog"
        aria-label={title}
        className="bg-slate-900 border border-slate-700 rounded-lg shadow-2xl w-full max-w-md p-4 sm:p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-base font-semibold text-slate-100">{title}</h3>
        <p className="text-sm text-slate-300">
          {name} shows {paymentInWords(paymentStatus)}. Event Complete is for events that are paid in full. Which
          is it?
        </p>
        <div className="flex flex-col gap-2">
          {CHOICES.map((c) => (
            <button
              key={c.choice}
              type="button"
              onClick={() => onChoose(c.choice)}
              className={`text-left rounded-md border px-3 py-2 ${c.className}`}
            >
              <span className="block text-sm font-medium">{c.label}</span>
              <span className="block text-xs opacity-80">{c.does}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

// Wraps a view's own stage move. `request` is what the drag and the drawer's
// stage list call: a move to Event Complete of a deal that is not Paid in Full
// opens the ask instead of moving; any other move goes straight to `move`.
// The rules and the writes are in lib/eventCompleteAsk.ts; this holds the
// open ask and draws it.
export function useEventCompleteAsk(
  deps: AskDeps,
): { request: (deal: Deal, stage: Stage) => Promise<void>; dialog: ReactNode } {
  const depsRef = useRef(deps);
  depsRef.current = deps;
  const [asking, setAsking] = useState<Asking | null>(null);

  const request = useCallback(async (deal: Deal, stage: Stage) => {
    const ask = await requestMove(depsRef.current, deal, stage);
    if (ask) setAsking(ask);
  }, []);

  const choose = useCallback(
    async (choice: EventCompleteChoice) => {
      if (!asking) return;
      setAsking(null);
      await answerAsk(depsRef.current, asking.deal, choice);
    },
    [asking],
  );

  const dialog = asking ? (
    <EventCompleteAskDialog
      name={dealName(asking.deal)}
      paymentStatus={asking.paymentStatus}
      onChoose={choose}
    />
  ) : null;

  return { request, dialog };
}
