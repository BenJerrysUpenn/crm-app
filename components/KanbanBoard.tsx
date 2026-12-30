"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { createClient } from "@/lib/supabase/client";
import { STAGES, DEFAULT_VISIBLE, type Stage } from "@/lib/stages";
import type { Deal } from "@/lib/types";
import { buildStagePatch, writePaymentStatus, writeStageChange } from "@/lib/dealUpdate";
import { requestBookedShifts } from "@/lib/bookedShiftsClient";
import { matchesQuery } from "@/lib/search";
import {
  countOpenDeals,
  loadStageDeals,
  replaceStageDeals,
  stagesToLoad,
  stillOpen,
} from "@/lib/boardDeals";
import { isSnoozed, SNOOZE_STAGES, snoozeColumnDeals, wakeCountdown } from "@/lib/snooze";
import { easternTodayYmd } from "@/lib/dateFormat";
import KanbanColumn from "./KanbanColumn";
import DealCard from "./DealCard";
import DealDetailDrawer from "./DealDetailDrawer";
import { useEventCompleteAsk } from "./EventCompleteAsk";
import Toast from "./Toast";
import ColumnFilter from "./ColumnFilter";
import SearchBar from "./SearchBar";

const STORAGE_KEY = "withers-crm:visible-stages";

function loadVisible(): Stage[] {
  if (typeof window === "undefined") return [...DEFAULT_VISIBLE];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [...DEFAULT_VISIBLE];
    const parsed = JSON.parse(raw) as string[];
    const valid = parsed.filter((s): s is Stage =>
      (STAGES as readonly string[]).includes(s),
    );
    return valid.length > 0 ? valid : [...DEFAULT_VISIBLE];
  } catch {
    return [...DEFAULT_VISIBLE];
  }
}

export default function KanbanBoard({
  initialDeals,
  initialStages,
  initialOpenCount,
  userEmail,
}: {
  /** The open deals of `initialStages`, read by the page. */
  initialDeals: Deal[];
  initialStages: readonly Stage[];
  /** Open deals in every column, for the "N hidden" count; null if the count failed (no figure shown). */
  initialOpenCount: number | null;
  userEmail?: string;
}) {
  const supabase = useMemo(() => createClient(), []);
  const [deals, setDeals] = useState<Deal[]>(initialDeals);
  const [openCount, setOpenCount] = useState<number | null>(initialOpenCount);
  // The columns whose deals `deals` holds (lib/boardDeals.ts). A ref, so the
  // loaders below read the current set without re-running.
  const loadedStages = useRef<Set<Stage>>(new Set(initialStages));
  const [activeDeal, setActiveDeal] = useState<Deal | null>(null);
  const [selectedDealId, setSelectedDealId] = useState<number | null>(null);
  const [visibleStages, setVisibleStages] = useState<Stage[]>([
    ...DEFAULT_VISIBLE,
  ]);
  const [searchQuery, setSearchQuery] = useState("");
  // Each snoozable column's own "Snoozed (N)" toggle (Open, Sent Quote): the
  // stages showing their snoozed deals, greyed with a countdown
  // (lib/snooze.ts); Wake is in the drawer.
  const [showSnoozed, setShowSnoozed] = useState<ReadonlySet<Stage>>(new Set());
  const toggleSnoozed = useCallback((stage: Stage) => {
    setShowSnoozed((prev) => {
      const next = new Set(prev);
      if (next.has(stage)) next.delete(stage);
      else next.add(stage);
      return next;
    });
  }, []);
  const [hydrated, setHydrated] = useState(false);
  const [toast, setToast] = useState<{
    message: string;
    kind: "error" | "info";
  } | null>(null);

  useEffect(() => {
    setVisibleStages(loadVisible());
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(visibleStages));
    } catch {
      // ignore
    }
  }, [visibleStages, hydrated]);

  const visibleSet = useMemo(() => new Set(visibleStages), [visibleStages]);
  const visibleRef = useRef(visibleStages);
  visibleRef.current = visibleStages;

  // A column opened (or shown from saved settings) is read when it opens; a
  // column closed is forgotten, so opening it again reads it fresh.
  useEffect(() => {
    if (!hydrated) return;
    const { load: missing, kept } = stagesToLoad(
      visibleStages,
      loadedStages.current,
    );
    loadedStages.current = kept;
    if (missing.length === 0) return;
    loadStageDeals(supabase, missing).then(({ deals: fresh, error }) => {
      if (error) {
        setToast({ message: `Could not load deals: ${error}`, kind: "error" });
        return;
      }
      for (const s of stillOpen(missing, visibleRef.current)) loadedStages.current.add(s);
      setDeals((prev) => replaceStageDeals(prev, missing, fresh));
    });
  }, [visibleStages, hydrated, supabase]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
  );

  // Back on the window: re-read the open columns only, and the count.
  useEffect(() => {
    function onFocus() {
      const stages = [...visibleRef.current];
      loadStageDeals(supabase, stages).then(({ deals: fresh, error }) => {
        if (error) return;
        loadedStages.current = new Set(stillOpen(stages, visibleRef.current));
        setDeals((prev) => replaceStageDeals(prev, stages, fresh));
      });
      countOpenDeals(supabase).then(setOpenCount);
    }
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [supabase]);

  // Apply search filter first, then bucket by stage.
  const filteredDeals = useMemo(
    () => deals.filter((d) => matchesQuery(d, searchQuery)),
    [deals, searchQuery],
  );

  // Eastern today, for which snoozable deals are asleep. Re-read every render, so
  // a deal whose wake date arrives shows again on the next render after it.
  const today = easternTodayYmd();
  const searching = searchQuery.trim() !== "";

  const { byStage, snoozeCols } = useMemo(() => {
    const map = new Map<Stage, Deal[]>();
    for (const stage of STAGES) map.set(stage, []);
    for (const deal of filteredDeals) {
      const bucket = map.get(deal.stage as Stage);
      if (bucket) bucket.push(deal);
    }
    const snoozeCols = new Map<Stage, { snoozedCount: number; awakeCount: number }>();
    for (const stage of SNOOZE_STAGES) {
      const col = snoozeColumnDeals(map.get(stage)!, today, showSnoozed.has(stage), searching);
      map.set(stage, col.shown);
      snoozeCols.set(stage, { snoozedCount: col.snoozedCount, awakeCount: col.awakeCount });
    }
    for (const stage of STAGES) {
      map.get(stage)!.sort((a, b) => {
        const ad = a.event_date ?? "9999-12-31";
        const bd = b.event_date ?? "9999-12-31";
        return ad.localeCompare(bd);
      });
    }
    return { byStage: map, snoozeCols };
  }, [filteredDeals, today, showSnoozed, searching]);

  // A snoozed card shows only its countdown; Wake is in the deal drawer.
  const countdownFor = useCallback(
    (deal: Deal) =>
      isSnoozed(deal, today)
        ? wakeCountdown(deal.snoozed_until!, today)
        : undefined,
    [today],
  );

  // Inline payment-status toggle (click the Deposit/Paid pill on a
  // card). Optimistic update with rollback on error. Written and logged in
  // deal_events by writePaymentStatus.
  const togglePaymentStatus = useCallback(
    async (deal: Deal, next: "Deposit Paid" | "Paid in Full") => {
      if (deal.payment_status === next) return;
      const previous = deal.payment_status;
      setDeals((prev) =>
        prev.map((d) =>
          d.id === deal.id ? { ...d, payment_status: next } : d,
        ),
      );
      const { error, historyError } = await writePaymentStatus(
        supabase,
        deal.id,
        next,
      );
      if (historyError) {
        setToast({
          message: `Payment saved, but its history was not saved: ${historyError}`,
          kind: "error",
        });
      }
      if (error) {
        setDeals((prev) =>
          prev.map((d) =>
            d.id === deal.id ? { ...d, payment_status: previous } : d,
          ),
        );
        setToast({
          message: `Could not update payment: ${error.message}`,
          kind: "error",
        });
      }
    },
    [supabase],
  );

  // The stage move itself, once nothing needs asking: optimistic, written and
  // logged by writeStageChange. Drag-drop and the drawer dropdown reach it
  // through requestMove below, never directly.
  const moveDealToStage = useCallback(
    async (deal: Deal, newStage: Stage) => {
      if (deal.stage === newStage) return;
      if (!(STAGES as readonly string[]).includes(newStage)) return;

      const previousStage = deal.stage;
      const previousActive = deal.is_active;
      const patch = buildStagePatch(newStage);

      setDeals((prev) =>
        prev.map((d) =>
          d.id === deal.id
            ? {
                ...d,
                stage: patch.stage,
                is_active: patch.is_active,
                updated_at: patch.updated_at,
                // Any stage change ends a snooze (Catering-Manager migration
                // 033 clears it in the database on the same write).
                snoozed_until: null,
                snoozed_at: null,
              }
            : d,
        ),
      );

      const { error, historyError } = await writeStageChange(
        supabase,
        deal.id,
        patch,
      );

      if (error) {
        setDeals((prev) =>
          prev.map((d) =>
            d.id === deal.id
              ? {
                  ...d,
                  stage: previousStage,
                  is_active: previousActive,
                  snoozed_until: deal.snoozed_until ?? null,
                  snoozed_at: deal.snoozed_at ?? null,
                }
              : d,
          ),
        );
        setToast({
          message: `Could not move deal: ${error.message}`,
          kind: "error",
        });
      } else if (newStage === "Booked Unpaid" || newStage === "Booked Paid") {
        // Deal just booked (unpaid or paid): spin up open crew shifts
        // in the time-app. Idempotent server-side, so an unpaid→paid move that
        // already made shifts is a harmless no-op.
        requestBookedShifts(deal.id);
      }
      if (historyError) {
        setToast({
          message: `Deal moved, but its history was not saved: ${historyError}`,
          kind: "error",
        });
      }
    },
    [supabase],
  );

  // A move to Event Complete of a deal that is not Paid in Full asks first
  // (withers-ventures-home #866); every other move goes straight through.
  const { request: requestMove, dialog: eventCompleteAsk } = useEventCompleteAsk({
    supabase,
    move: moveDealToStage,
    setPayment: (dealId, status) =>
      setDeals((prev) =>
        prev.map((d) => (d.id === dealId ? { ...d, payment_status: status } : d)),
      ),
    report: (message) => setToast({ message, kind: "error" }),
  });

  const handleDragStart = useCallback(
    (event: DragStartEvent) => {
      const id = Number(event.active.id);
      const deal = deals.find((d) => d.id === id);
      if (deal) setActiveDeal(deal);
    },
    [deals],
  );

  const handleDragEnd = useCallback(
    async (event: DragEndEvent) => {
      setActiveDeal(null);
      const { active, over } = event;
      if (!over) return;
      const dealId = Number(active.id);
      const newStage = String(over.id) as Stage;
      const deal = deals.find((d) => d.id === dealId);
      if (!deal) return;
      await requestMove(deal, newStage);
    },
    [deals, requestMove],
  );

  // A snoozed deal is in the "hidden" figure whether or not it is on screen.
  const totalShown = visibleStages.reduce(
    (sum, s) => sum + (snoozeCols.get(s)?.awakeCount ?? byStage.get(s)?.length ?? 0),
    0,
  );

  // Selected deal is looked up fresh each render so the drawer always shows
  // the current stage even after an in-drawer change.
  const selectedDeal =
    selectedDealId != null
      ? deals.find((d) => d.id === selectedDealId) ?? null
      : null;

  return (
    <>
      <DndContext
        sensors={sensors}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
      >
        <div className="h-full flex flex-col">
          <div className="px-4 py-2 flex items-center justify-between gap-3 border-b border-slate-800 bg-slate-950">
            <SearchBar
              value={searchQuery}
              onChange={setSearchQuery}
              placeholder="Search deals..."
            />
            <div className="flex items-center gap-3">
              <div className="text-sm text-slate-400 whitespace-nowrap">
                {totalShown} {totalShown === 1 ? "deal" : "deals"}
                {/* No count (it failed): no hidden figure, rather than a wrong one. */}
                {openCount !== null &&
                  (visibleStages.length < STAGES.length ||
                    searchQuery.trim() !== "") && (
                    <span className="text-slate-500">
                      {" "}
                      · {openCount - totalShown} hidden
                    </span>
                  )}
              </div>
              <ColumnFilter visible={visibleSet} onChange={setVisibleStages} />
            </div>
          </div>
          <div className="flex-1 overflow-y-auto sm:overflow-x-auto sm:overflow-y-hidden px-2 sm:px-4 py-3 sm:py-4">
            <div className="flex flex-col sm:flex-row gap-3 sm:min-w-max sm:h-full">
              {visibleStages.length === 0 ? (
                <div className="text-sm text-slate-500 italic px-4 py-8">
                  No columns selected. Click <span className="font-semibold">Columns</span> top right to pick stages to show.
                </div>
              ) : (
                visibleStages.map((stage) => {
                  const snooze = snoozeCols.get(stage);
                  return (
                    <KanbanColumn
                      key={stage}
                      stage={stage}
                      deals={byStage.get(stage) ?? []}
                      onCardClick={(deal) => setSelectedDealId(deal.id)}
                      onTogglePayment={togglePaymentStatus}
                      {...(snooze
                        ? {
                            snoozed: {
                              count: snooze.snoozedCount,
                              awakeCount: snooze.awakeCount,
                              showing: showSnoozed.has(stage),
                              onToggle: () => toggleSnoozed(stage),
                            },
                            countdownFor,
                          }
                        : {})}
                    />
                  );
                })
              )}
            </div>
          </div>
        </div>
        <DragOverlay>
          {activeDeal ? <DealCard deal={activeDeal} dragging /> : null}
        </DragOverlay>
      </DndContext>

      {selectedDeal && (
        <DealDetailDrawer
          key={selectedDeal.id}
          deal={selectedDeal}
          onClose={() => setSelectedDealId(null)}
          onStageChange={requestMove}
          onDealUpdate={(updated) =>
            setDeals((prev) =>
              prev.map((d) => (d.id === updated.id ? updated : d)),
            )
          }
          userEmail={userEmail}
        />
      )}

      {eventCompleteAsk}

      {toast && (
        <Toast
          message={toast.message}
          kind={toast.kind}
          onDismiss={() => setToast(null)}
        />
      )}
    </>
  );
}
