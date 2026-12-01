"use client";

// PROTOTYPE, throwaway (branch prototype/777-snooze, never merged).
// withers-ventures-home #777: click through Snooze on the Open column before
// it goes live. Real components (KanbanColumn, DealCard, SnoozeControl) on
// made-up deals held in memory. Nothing reads or writes the database. The
// rules the database will enforce (migration 032) are copied here in a few
// lines so the buttons behave the same way.
//
// Run: npm run prototype:snooze, then open http://localhost:3077/prototype/snooze

import { useMemo, useState } from "react";
import { DndContext, PointerSensor, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import KanbanColumn from "@/components/KanbanColumn";
import SnoozeControl from "@/components/SnoozeControl";
import { easternTodayYmd, fmtEasternDate } from "@/lib/dateFormat";
import { isSnoozed, openColumnDeals, wakeCountdown } from "@/lib/snooze";
import { snoozedEmails } from "@/lib/callDesk/snoozed";
import { matchesQuery } from "@/lib/search";
import type { Stage } from "@/lib/stages";
import type { Deal } from "@/lib/types";

const COLUMNS: Stage[] = ["Open", "Quote Review", "Sent Quote", "Booked Unpaid"];

function addDays(ymd: string, n: number): string {
  return new Date(Date.parse(ymd + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
}

function seed(today: string): Deal[] {
  const mk = (
    id: number,
    company: string,
    first: string,
    email: string,
    stage: string,
    over: Partial<Deal> = {},
  ) =>
    ({
      id,
      stage,
      company,
      contact_first_name: first,
      contact_last_name: "Example",
      contact_email: email,
      event_date: null,
      guest_count: null,
      total_with_tax: null,
      payment_status: "None",
      last_outbound_at: null,
      snoozed_until: null,
      snoozed_at: null,
      archived: 0,
      ...over,
    }) as unknown as Deal;
  return [
    mk(1, "Bowling Lanes Co. (holiday party)", "Sam", "sam@bowling.example", "Sent Quote", {
      event_date: addDays(today, 12), guest_count: 80, total_with_tax: 1450,
    }),
    mk(2, "Bowling Lanes Co. (spring party)", "Sam", "sam@bowling.example", "Open", {
      snoozed_until: addDays(today, 95), snoozed_at: today + "T14:00:00",
    }),
    mk(3, "Engineering Dept mixer", "Priya", "priya@eng.example", "Open", { guest_count: 120 }),
    mk(4, "Rittenhouse wedding", "Jordan", "jordan@wedding.example", "Open", {
      event_date: addDays(today, 200), snoozed_until: addDays(today, 14), snoozed_at: today + "T10:00:00",
    }),
    mk(5, "Orientation week", "Lee", "lee@college.example", "Open", { event_date: addDays(today, 40) }),
    mk(6, "Summer picnic", "Morgan", "morgan@corp.example", "Open", {
      snoozed_until: addDays(today, 3), snoozed_at: today + "T09:00:00",
    }),
    mk(7, "Alumni brunch", "Casey", "casey@alumni.example", "Quote Review", { guest_count: 60 }),
  ];
}

type LogLine = { at: string; text: string };

export default function SnoozePrototype() {
  const realToday = easternTodayYmd();
  const [today, setToday] = useState(realToday);
  const [deals, setDeals] = useState<Deal[]>(() => seed(realToday));
  const [showSnoozed, setShowSnoozed] = useState(false);
  const [search, setSearch] = useState("");
  const [openId, setOpenId] = useState<number | null>(null);
  const [log, setLog] = useState<LogLine[]>([]);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const note = (text: string) => setLog((l) => [{ at: new Date().toLocaleTimeString(), text }, ...l]);
  const name = (id: number) => deals.find((d) => d.id === id)?.company ?? `Deal ${id}`;
  const patch = (id: number, p: Partial<Deal>) =>
    setDeals((ds) => ds.map((d) => (d.id === id ? { ...d, ...p } : d)));

  // The database's rules (migration 032), in memory.
  const writes = {
    snooze: async (id: number, wake: string) => {
      const d = deals.find((x) => x.id === id)!;
      if (d.stage !== "Open")
        return { snoozed_until: null, snoozed_at: null, error: "Only an Open deal can be snoozed" };
      if (!wake || wake <= today)
        return { snoozed_until: null, snoozed_at: null, error: "The wake date must be after today" };
      const at = today + "T12:00:00";
      patch(id, { snoozed_until: wake, snoozed_at: at });
      note(`History: ${name(id)} snoozed by you, wakes ${fmtEasternDate(wake)}`);
      return { snoozed_until: wake, snoozed_at: at, error: null };
    },
    wake: async (id: number) => {
      patch(id, { snoozed_until: null, snoozed_at: null });
      note(`History: ${name(id)} woken by you`);
      return { snoozed_until: null, snoozed_at: null, error: null };
    },
  };

  function endSnoozeBy(id: number, why: string) {
    const d = deals.find((x) => x.id === id)!;
    if (isSnoozed(d, today)) note(`History: ${name(id)} snooze ended (${why})`);
    else note(`${name(id)}: ${why} (it was not snoozed, nothing changes)`);
    if (isSnoozed(d, today)) patch(id, { snoozed_until: null, snoozed_at: null });
  }

  function moveTo(id: number, stage: Stage) {
    const d = deals.find((x) => x.id === id)!;
    if (d.stage === stage) return;
    if (stage !== "Open" && isSnoozed(d, today))
      note(`History: ${name(id)} snooze ended (moved to ${stage})`);
    patch(id, {
      stage,
      ...(stage !== "Open" ? { snoozed_until: null, snoozed_at: null } : {}),
    });
  }

  function onDragEnd(e: DragEndEvent) {
    if (e.over) moveTo(Number(e.active.id), String(e.over.id) as Stage);
  }

  const searching = search.trim() !== "";
  const filtered = deals.filter((d) => matchesQuery(d, search));
  const byStage = useMemo(() => {
    const m = new Map<Stage, Deal[]>();
    for (const s of COLUMNS) m.set(s, filtered.filter((d) => d.stage === s));
    return m;
  }, [filtered]);
  const open = openColumnDeals(byStage.get("Open")!, today, showSnoozed, searching);

  const snoozeFor = (d: Deal) =>
    isSnoozed(d, today)
      ? { countdown: wakeCountdown(d.snoozed_until!, today), onWake: () => writes.wake(d.id) }
      : undefined;

  const offDesk = snoozedEmails(
    deals
      .filter((d) => !["Event Complete", "Closed Lost"].includes(d.stage))
      .map((d) => ({ ...d, snoozed_until: d.snoozed_until ?? null })),
    today,
  );
  const prospects = [...new Map(deals.map((d) => [d.contact_email!, d])).values()];
  const selected = deals.find((d) => d.id === openId) ?? null;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-4 space-y-4">
      <div className="rounded-md border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
        PROTOTYPE, made-up deals. Nothing here is saved or sent. The board pieces are the real ones
        from the change; the grey buttons below a deal are only for trying things out.
      </div>

      <div className="flex flex-wrap items-center gap-4 text-sm">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search deals..."
          className="bg-slate-900 border border-slate-700 rounded-md px-3 py-1.5 w-64"
        />
        <label className="flex items-center gap-2 text-slate-300">
          Pretend today is
          <input
            type="date"
            value={today}
            min={realToday}
            onChange={(e) => e.target.value && setToday(e.target.value)}
            className="bg-slate-900 border border-slate-700 rounded-md px-2 py-1 [color-scheme:dark]"
          />
        </label>
        <button
          type="button"
          onClick={() => {
            setToday(realToday);
            setDeals(seed(realToday));
            setLog([]);
            setOpenId(null);
          }}
          className="text-xs text-slate-400 hover:text-slate-200 underline"
        >
          Start over
        </button>
      </div>

      <DndContext sensors={sensors} onDragEnd={onDragEnd}>
        <div className="flex gap-3 overflow-x-auto">
          {COLUMNS.map((stage) => (
            <KanbanColumn
              key={stage}
              stage={stage}
              deals={stage === "Open" ? open.shown : byStage.get(stage)!}
              onCardClick={(d) => setOpenId(d.id)}
              {...(stage === "Open"
                ? {
                    snoozed: {
                      count: open.snoozedCount,
                      showing: showSnoozed,
                      onToggle: () => setShowSnoozed((v) => !v),
                    },
                    snoozeFor,
                  }
                : {})}
            />
          ))}
        </div>
      </DndContext>

      {selected && (
        <div className="fixed right-4 top-4 z-40 w-[30rem] max-w-[calc(100%-2rem)] rounded-lg border border-slate-600 bg-slate-900 p-4 space-y-3 shadow-2xl">
          <div className="flex items-center justify-between">
            <div>
              <div className="font-semibold">{selected.company}</div>
              <div className="text-xs text-slate-400">
                Deal drawer (header only) · stage {selected.stage}
              </div>
            </div>
            <button onClick={() => setOpenId(null)} className="text-slate-500 hover:text-slate-200 text-xl">
              ×
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <SnoozeControl
              key={`${selected.id}-${selected.snoozed_until}-${today}`}
              deal={selected}
              writes={writes}
              today={today}
            />
            {selected.stage === "Open" && (
              <>
                <span className="text-xs sm:text-sm bg-amber-500/20 text-amber-200 border border-amber-500/40 rounded-md px-3 py-1.5 opacity-60">
                  Below min
                </span>
                <span className="text-xs sm:text-sm bg-rose-500/20 text-rose-200 border border-rose-500/40 rounded-md px-3 py-1.5 opacity-60">
                  Too far
                </span>
              </>
            )}
          </div>
          <div className="border-t border-slate-800 pt-3 flex flex-wrap gap-2 text-xs">
            <span className="text-slate-500 self-center">Try:</span>
            {[
              ["The customer replies", () => endSnoozeBy(selected.id, "customer replied")],
              ["We send them an email", () => endSnoozeBy(selected.id, "email sent")],
              ["Move to Quote Review", () => moveTo(selected.id, "Quote Review")],
              ["Move back to Open", () => moveTo(selected.id, "Open")],
            ].map(([label, fn]) => (
              <button
                key={label as string}
                onClick={fn as () => void}
                className="bg-slate-700/50 border border-slate-600 rounded px-2 py-1 hover:bg-slate-700"
              >
                {label as string}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        <div className="rounded-lg border border-slate-800 p-3">
          <div className="text-sm font-semibold mb-2">Call desk queue</div>
          <ul className="space-y-1 text-sm">
            {prospects.map((p) => {
              const off = offDesk.has(p.contact_email!.toLowerCase());
              const shows = !off || searching;
              return (
                <li key={p.contact_email} className={off ? "opacity-50" : ""}>
                  {p.contact_first_name} Example ({p.contact_email}):{" "}
                  <span className={off ? "text-slate-400" : "text-emerald-300"}>
                    {off
                      ? shows
                        ? "every deal snoozed, shown greyed because you are searching"
                        : "off the queue, every deal in progress is snoozed"
                      : "on the queue"}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
        <div className="rounded-lg border border-slate-800 p-3">
          <div className="text-sm font-semibold mb-2">What changed</div>
          {log.length === 0 ? (
            <div className="text-xs text-slate-500">Nothing yet. Open a deal and snooze it.</div>
          ) : (
            <ul className="space-y-1 text-xs text-slate-300">
              {log.map((l, i) => (
                <li key={i}>
                  <span className="text-slate-500">{l.at}</span> {l.text}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="rounded-lg border border-slate-800 p-3 text-xs overflow-x-auto">
        <div className="text-sm font-semibold mb-2">Every deal, as the database would hold it</div>
        <table className="w-full">
          <thead className="text-slate-400 text-left">
            <tr>
              <th className="pr-4">Deal</th>
              <th className="pr-4">Stage</th>
              <th className="pr-4">Wake date</th>
              <th>On the board?</th>
            </tr>
          </thead>
          <tbody>
            {deals.map((d) => (
              <tr key={d.id} className="border-t border-slate-800">
                <td className="pr-4 py-1">{d.company}</td>
                <td className="pr-4">{d.stage}</td>
                <td className="pr-4">{d.snoozed_until ? fmtEasternDate(d.snoozed_until) : ""}</td>
                <td>{isSnoozed(d, today) ? `snoozed, ${wakeCountdown(d.snoozed_until!, today)}` : "yes"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
