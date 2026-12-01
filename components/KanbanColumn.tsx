"use client";

import { useDroppable } from "@dnd-kit/core";
import { STAGE_COLOURS, isTerminal, type Stage } from "@/lib/stages";
import type { Deal } from "@/lib/types";
import DealCard, { type CardSnooze } from "./DealCard";

/** The Open column's "Snoozed (N)" toggle (lib/snooze.ts). */
export type ColumnSnoozed = {
  count: number;
  showing: boolean;
  onToggle: () => void;
};

export default function KanbanColumn({
  stage,
  deals,
  onCardClick,
  onTogglePayment,
  snoozed,
  snoozeFor,
}: {
  stage: Stage;
  deals: Deal[];
  onCardClick: (deal: Deal) => void;
  onTogglePayment?: (
    deal: Deal,
    next: "Deposit Paid" | "Paid in Full",
  ) => void;
  snoozed?: ColumnSnoozed;
  /** The countdown and Wake button for a snoozed deal; undefined when awake. */
  snoozeFor?: (deal: Deal) => CardSnooze | undefined;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: stage });
  const colour = STAGE_COLOURS[stage];
  const terminal = isTerminal(stage);
  const awakeCount = snoozeFor
    ? deals.filter((d) => !snoozeFor(d)).length
    : deals.length;

  return (
    <div
      ref={setNodeRef}
      className={`w-full sm:w-72 flex-shrink-0 flex flex-col rounded-lg overflow-hidden border border-slate-800 ${
        terminal ? "opacity-95" : ""
      } ${isOver ? "ring-2 ring-white/30" : ""}`}
    >
      <div
        className={`${colour.header} px-3 py-2 text-white font-semibold text-sm flex items-center gap-1`}
      >
        <span>{stage}</span>
        <span className="text-white/70 font-normal">/ {awakeCount}</span>
        {snoozed && (snoozed.count > 0 || snoozed.showing) && (
          <button
            type="button"
            onClick={snoozed.onToggle}
            aria-pressed={snoozed.showing}
            title={
              snoozed.showing
                ? "Put the snoozed deals away"
                : "Show the snoozed deals in this column"
            }
            className={`ml-auto text-xs font-normal rounded px-2 py-0.5 border ${
              snoozed.showing
                ? "bg-white/25 border-white/50"
                : "bg-white/10 border-white/30 hover:bg-white/20"
            }`}
          >
            Snoozed ({snoozed.count})
          </button>
        )}
      </div>
      <div className="flex-1 bg-slate-900 p-2 space-y-2 overflow-y-auto min-h-[120px]">
        {deals.length === 0 ? (
          <div className="text-xs text-slate-600 italic text-center py-6">
            No deals
          </div>
        ) : (
          deals.map((deal) => (
            <DealCard
              key={deal.id}
              deal={deal}
              onClick={() => onCardClick(deal)}
              onTogglePayment={
                onTogglePayment
                  ? (next) => onTogglePayment(deal, next)
                  : undefined
              }
              snooze={snoozeFor?.(deal)}
            />
          ))
        )}
      </div>
    </div>
  );
}
