"use client";

// The queue tiles (withers-ventures-home #881; #134 decisions 10 and 29). One
// tile per queue in the deviation log: a 0-to-1 line of the share of its items
// with no deviation over the trailing 28 days, on a scale that keeps 99% and
// 100% far apart, against the queue's own target. Green at or better, amber
// when worse, red while a deviation over the severity bar is open; the state is
// always said in words beside its colour. A tile opens a drawer with the
// bigger chart and every day's numbers. The numbers for every tile sit behind
// "Show numbers". All the arithmetic is lib/metrics/queueQuality.ts.

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { CouldNotLoad, Empty, Method } from "./parts";
import type { MetricsData } from "@/lib/metrics/load";
import type { WidgetSettings } from "@/lib/metrics/widgets";
import { addDays, shortDay } from "@/lib/metrics/dates";
import { periodCount } from "@/lib/metrics/series";
import {
  AREA_LABEL, NINES_TOP, SHARE_TICKS, STATE_LABEL, WINDOW_DAYS, formatPerThousand, formatShare, nines, queueTiles, tilesByArea,
  windowStart, type QueueDay, type QueueState, type QueueTarget, type QueueTile,
} from "@/lib/metrics/queueQuality";

const count = (n: number | null) => (n == null ? "–" : n.toLocaleString("en-US"));
const plural = (n: number, one: string, many: string) => `${count(n)} ${n === 1 ? one : many}`;

// ---- State: colour, icon and words together, never colour alone -------------

const STATE_VAR: Record<QueueState, string> = {
  red: "--m-critical",
  amber: "--m-warning",
  green: "--m-good",
  no_target: "--m-other",
  quiet: "--m-other",
  uncounted: "--m-other",
};

function StateIcon({ state }: { state: QueueState }) {
  const common = { width: 14, height: 14, viewBox: "0 0 16 16", "aria-hidden": true, className: "shrink-0" } as const;
  const fill = `var(${STATE_VAR[state]})`;
  if (state === "red")
    return (
      <svg {...common}>
        <path d="M8 1.5 15 14.5H1z" fill={fill} />
        <path d="M8 6v4M8 11.8v.4" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    );
  if (state === "amber")
    return (
      <svg {...common}>
        <circle cx="8" cy="8" r="7" fill={fill} />
        <path d="M8 4.5v4.5M5.5 7 8 9.5 10.5 7" stroke="#0b0b0b" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  if (state === "green")
    return (
      <svg {...common}>
        <circle cx="8" cy="8" r="7" fill={fill} />
        <path d="m4.8 8.2 2.2 2.2 4.2-4.6" stroke="#fff" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  return (
    <svg {...common}>
      <circle cx="8" cy="8" r="6.2" fill="none" stroke={fill} strokeWidth="1.6" />
      <path d="M5 8h6" stroke={fill} strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function StateChip({ state }: { state: QueueState }) {
  return (
    <span className="inline-flex items-center gap-1 text-xs text-slate-700 dark:text-slate-200 whitespace-nowrap">
      <StateIcon state={state} />
      {STATE_LABEL[state]}
    </span>
  );
}

function targetText(t: QueueTarget): string {
  switch (t.status) {
    case "set":
      return `target ${formatPerThousand(t.perThousand)}`;
    case "pending":
      return `target set ${shortDay(t.setOn)}`;
    case "no_items":
      return "no target: no items in its first 28 days";
    case "none":
      return "";
  }
}

// ---- The 0-to-1 line ----------------------------------------------------------

/** The room left of the plot for the share labels: the drawer's full set, a tile's compact one. */
const LABEL_GUTTER = { full: 44, compact: 34 } as const;

/** Where a share sits, from the top, as a fraction of the plot's height. */
const yOf = (share: number) => 1 - nines(share) / NINES_TOP;

/** The line as SVG path data in a 0..1000 by 0..1000 box, broken where there is no value. */
function linePath(values: (number | null)[]): string {
  const n = values.length;
  let d = "";
  let pen = false;
  values.forEach((v, i) => {
    if (v == null) {
      pen = false;
      return;
    }
    const x = n === 1 ? 500 : (i / (n - 1)) * 1000;
    const y = yOf(v) * 1000;
    d += `${pen ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
    pen = true;
  });
  return d;
}

/**
 * The share right, day by day, on the nines scale (lib/metrics/queueQuality.ts):
 * 0%, 90%, 99%, 99.9% and 100% evenly spaced, so a step from 99% to 100% is a
 * quarter of the height. The target is the dashed line. `active` draws a
 * crosshair and a dot on one day.
 */
function ShareLine({
  days, target, height, labels = "compact", active,
}: {
  days: QueueDay[];
  target: QueueTarget;
  height: number;
  labels?: "compact" | "full";
  active?: number | null;
}) {
  const values = days.map((d) => d.share);
  const last = [...values.keys()].reverse().find((i) => values[i] != null);
  const n = values.length;
  const xPct = (i: number) => (n === 1 ? 50 : (i / (n - 1)) * 100);
  // A tile names 100%, 99% and 90%; the drawer every step down to 0%.
  const ticks = labels === "full" ? SHARE_TICKS : SHARE_TICKS.filter((t) => t.at === 4 || t.at === 2 || t.at === 1);
  return (
    <div className="relative" style={{ height, paddingLeft: LABEL_GUTTER[labels] }}>
      {ticks.map((t) => (
        <span
          key={t.at}
          aria-hidden="true"
          className="absolute left-0 -translate-y-1/2 text-[10px] leading-none tabular-nums text-slate-500 dark:text-slate-400"
          style={{ top: `${(1 - t.at / NINES_TOP) * 100}%` }}
        >
          {t.label}
        </span>
      ))}
      <div className="relative h-full">
        <svg viewBox="0 0 1000 1000" preserveAspectRatio="none" className="absolute inset-0 w-full h-full overflow-visible" aria-hidden="true">
          {SHARE_TICKS.map((t) => (
            <line key={t.at} x1="0" x2="1000" y1={(1 - t.at / NINES_TOP) * 1000} y2={(1 - t.at / NINES_TOP) * 1000} stroke="var(--m-grid)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
          ))}
          {target.status === "set" && (
            <line
              x1="0"
              x2="1000"
              y1={yOf(target.share) * 1000}
              y2={yOf(target.share) * 1000}
              stroke="var(--m-target)"
              strokeWidth="1.5"
              strokeDasharray="5 4"
              vectorEffect="non-scaling-stroke"
            />
          )}
          {active != null && (
            <line x1={xPct(active) * 10} x2={xPct(active) * 10} y1="0" y2="1000" stroke="var(--m-muted)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
          )}
          <path d={linePath(values)} fill="none" stroke="var(--m-series-1)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        </svg>
        {/* Dots in HTML, so they stay round however the box is stretched. */}
        {[last, active].map((i, k) =>
          i != null && values[i] != null ? (
            <span
              key={k}
              aria-hidden="true"
              className="absolute w-2 h-2 -ml-1 -mt-1 rounded-full ring-2 ring-white dark:ring-slate-900"
              style={{ left: `${xPct(i)}%`, top: `${yOf(values[i]!) * 100}%`, background: "var(--m-series-1)" }}
            />
          ) : null,
        )}
      </div>
    </div>
  );
}

/** Misses a day, as columns, for a queue whose items are not counted. */
function MissColumns({ days, height, active }: { days: QueueDay[]; height: number; active?: number | null }) {
  const max = Math.max(1, ...days.map((d) => d.misses));
  const n = days.length;
  return (
    <div className="relative flex items-end gap-px" style={{ height }} aria-hidden="true">
      <span className="absolute left-0 right-0 bottom-0 border-b" style={{ borderColor: "var(--m-grid)" }} />
      {days.map((d, i) => (
        <span
          key={d.day}
          className="flex-1 rounded-t-[2px]"
          style={{
            height: d.misses ? `${Math.max(8, (d.misses / max) * 100)}%` : 0,
            background: "var(--m-other)",
            opacity: active == null || active === i ? 1 : 0.55,
            maxWidth: n > 40 ? undefined : 14,
          }}
        />
      ))}
    </div>
  );
}

/** "in 28 days", or "since Dec 12" while the queue has been watched for less. */
function sinceText(tile: QueueTile): string {
  const today = tile.now.day;
  const from = windowStart(tile.def, today);
  return from === addDays(today, -(WINDOW_DAYS - 1)) ? `in ${WINDOW_DAYS} days` : `since ${shortDay(from)}`;
}

// ---- One tile -------------------------------------------------------------------

function Tile({ tile, onOpen }: { tile: QueueTile; onOpen: (button: HTMLButtonElement) => void }) {
  const counted = Boolean(tile.def.items);
  const { now } = tile;
  const missed28 = plural(now.misses28, "miss", "misses");
  return (
    <button
      type="button"
      onClick={(e) => onOpen(e.currentTarget)}
      className="text-left rounded-md border border-slate-200 dark:border-slate-800 border-l-4 px-3 py-2 min-w-0 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
      style={{ borderLeftColor: `var(${STATE_VAR[tile.state]})` }}
      aria-label={`${tile.def.name}: ${STATE_LABEL[tile.state]}. ${
        counted ? `${formatShare(now.share)} right, ${missed28} in ${count(now.items28)} ${tile.def.items!.noun}` : `${missed28}`
      } over the last ${WINDOW_DAYS} days. Open the details.`}
    >
      <div className="flex items-start justify-between gap-2">
        <span className="text-sm font-medium text-slate-900 dark:text-slate-50 leading-snug">{tile.def.name}</span>
        <StateChip state={tile.state} />
      </div>
      <div className="mt-1 flex items-baseline gap-2 flex-wrap">
        <span className="text-xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">
          {counted ? formatShare(now.share) : count(now.misses28)}
        </span>
        <span className="text-xs text-slate-600 dark:text-slate-400">
          {counted
            ? now.items28
              ? `${formatPerThousand(tile.now.perThousand)} per 1,000${tile.target.status === "none" ? "" : ` · ${targetText(tile.target)}`}`
              : `no ${tile.def.items!.noun} ${sinceText(tile)}`
            : `${now.misses28 === 1 ? "miss" : "misses"} in ${WINDOW_DAYS} days`}
        </span>
      </div>
      <div className="mt-2">
        {counted ? <ShareLine days={tile.days} target={tile.target} height={56} /> : <MissColumns days={tile.days} height={32} />}
      </div>
      {tile.overBar > 0 && (
        <p className="mt-1 text-xs font-medium text-slate-800 dark:text-slate-100">{plural(tile.overBar, "deviation", "deviations")} over the severity bar open</p>
      )}
    </button>
  );
}

// ---- The drawer -------------------------------------------------------------------

function DayTable({ tile }: { tile: QueueTile }) {
  const counted = Boolean(tile.def.items);
  const rows = [...tile.days].reverse();
  const th = "py-1 pl-3 font-medium text-right whitespace-nowrap";
  const td = "py-1 pl-3 text-right tabular-nums text-slate-900 dark:text-slate-100";
  return (
    <div className="overflow-x-auto max-w-full">
      <table className="w-full text-sm mb-2">
        <caption className="sr-only">{tile.def.name}, day by day, newest first</caption>
        <thead>
          <tr className="text-left text-xs text-slate-500 dark:text-slate-400">
            <th scope="col" className="py-1 pr-3 font-medium">Day</th>
            <th scope="col" className={th}>Misses</th>
            {counted && <th scope="col" className={th}>Items</th>}
            <th scope="col" className={th}>Misses, 28 days</th>
            {counted && <th scope="col" className={th}>Items, 28 days</th>}
            {counted && <th scope="col" className={th}>Per 1,000</th>}
            {counted && <th scope="col" className={th}>Right</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((d) => (
            <tr key={d.day} className="border-t border-slate-100 dark:border-slate-800">
              <th scope="row" className="py-1 pr-3 text-left font-normal text-slate-600 dark:text-slate-300 whitespace-nowrap">{shortDay(d.day)}</th>
              <td className={td}>{count(d.misses)}</td>
              {counted && <td className={td}>{count(d.items)}</td>}
              <td className={td}>{count(d.misses28)}</td>
              {counted && <td className={td}>{count(d.items28)}</td>}
              {counted && <td className={td}>{formatPerThousand(d.perThousand)}</td>}
              {counted && <td className={td}>{formatShare(d.share)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function readout(tile: QueueTile, d: QueueDay): string {
  if (!tile.def.items) return `${shortDay(d.day)}: ${plural(d.misses, "miss", "misses")} that day, ${count(d.misses28)} in the ${WINDOW_DAYS} days to it`;
  if (d.share == null) return `${shortDay(d.day)}: ${d.items28 === 0 ? `no ${tile.def.items.noun} in the ${WINDOW_DAYS} days to it` : "not watched yet"}`;
  return `${shortDay(d.day)}: ${formatShare(d.share)} right, ${plural(d.misses28, "miss", "misses")} in ${count(d.items28)} ${tile.def.items.noun} over the ${WINDOW_DAYS} days to it`;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rounded-md border border-slate-200 dark:border-slate-800 px-3 py-2 min-w-0">
      <dt className="text-xs text-slate-600 dark:text-slate-400">{label}</dt>
      <dd className="text-base font-semibold tabular-nums text-slate-900 dark:text-slate-50 mt-0.5">{children}</dd>
    </div>
  );
}

function QueueDrawer({ tile, periodDays, onClose }: { tile: QueueTile; periodDays: number; onClose: () => void }) {
  const titleId = useId();
  const tableId = useId();
  const close = useRef<HTMLButtonElement>(null);
  const [active, setActive] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);
  const counted = Boolean(tile.def.items);
  const n = tile.days.length;

  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // Focus moves into the drawer once, when it opens; Escape closes it.
  useEffect(() => {
    close.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && closeRef.current();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function pick(e: React.PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const gutter = counted ? LABEL_GUTTER.full : 0;
    const plot = box.width - gutter;
    const x = e.clientX - box.left - gutter;
    setActive(Math.max(0, Math.min(n - 1, Math.round((x / Math.max(1, plot)) * (n - 1)))));
  }
  function onKey(e: React.KeyboardEvent) {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const step = e.key === "ArrowRight" ? 1 : -1;
      setActive((a) => (a == null ? (step > 0 ? 0 : n - 1) : Math.max(0, Math.min(n - 1, a + step))));
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      setActive(e.key === "Home" ? 0 : n - 1);
    }
  }
  const shown = active ?? n - 1;
  const t = tile.target;

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/50" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="metrics-root h-full w-full sm:max-w-xl overflow-y-auto bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 id={titleId} className="text-base font-semibold text-slate-900 dark:text-slate-50">{tile.def.name}</h3>
            <p className="mt-1"><StateChip state={tile.state} /></p>
          </div>
          <button
            ref={close}
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] px-3 rounded-md text-sm border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
          >
            Close
          </button>
        </div>

        <div>
          <h4 className="text-sm font-medium text-slate-800 dark:text-slate-100 mb-1">
            {counted ? `Share of ${tile.def.items!.noun} with no miss, each day's last ${WINDOW_DAYS} days` : "Misses a day"}
          </h4>
          {counted && (
            <ul className="flex flex-wrap gap-x-4 gap-y-1 mb-2 text-xs text-slate-600 dark:text-slate-300" aria-label="Legend">
              <li className="flex items-center gap-1.5">
                <span aria-hidden="true" className="inline-block" style={{ width: 16, borderTop: "2px solid var(--m-series-1)" }} />
                Share right
              </li>
              {t.status === "set" && (
                <li className="flex items-center gap-1.5">
                  <span aria-hidden="true" className="inline-block" style={{ width: 16, borderTop: "2px dashed var(--m-target)" }} />
                  Target, {formatShare(t.share)} ({formatPerThousand(t.perThousand)} per 1,000)
                </li>
              )}
            </ul>
          )}
          <div
            role="img"
            tabIndex={0}
            aria-label={`${tile.def.name}, last ${periodDays} days. Use the left and right arrow keys to read each day, or Show numbers for a table.`}
            onPointerMove={pick}
            onPointerLeave={() => setActive(null)}
            onKeyDown={onKey}
            onBlur={() => setActive(null)}
            className="rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 py-1 touch-none"
          >
            {counted ? (
              <ShareLine days={tile.days} target={t} height={200} labels="full" active={active} />
            ) : (
              <MissColumns days={tile.days} height={120} active={active} />
            )}
            <div className="flex justify-between text-[10px] text-slate-500 dark:text-slate-400 mt-1" style={{ paddingLeft: counted ? LABEL_GUTTER.full : 0 }} aria-hidden="true">
              <span>{shortDay(tile.days[0].day)}</span>
              <span>{shortDay(tile.days[n - 1].day)}</span>
            </div>
          </div>
          <p className="text-sm text-slate-700 dark:text-slate-200 mt-1 min-h-[2.5rem]" aria-live="polite">
            {readout(tile, tile.days[shown])}
          </p>
        </div>

        <dl className="grid grid-cols-2 gap-2">
          {counted ? (
            <>
              <Fact label={`Right, last ${WINDOW_DAYS} days`}>{formatShare(tile.now.share)}</Fact>
              <Fact label="Misses per 1,000">{formatPerThousand(tile.now.perThousand)}</Fact>
              <Fact label="Target per 1,000">
                {t.status === "set" ? formatPerThousand(t.perThousand) : t.status === "pending" ? `set ${shortDay(t.setOn)}` : "none"}
              </Fact>
              <Fact label={`Misses / ${tile.def.items!.noun}, ${WINDOW_DAYS} days`}>
                {count(tile.now.misses28)} / {count(tile.now.items28)}
              </Fact>
            </>
          ) : (
            <Fact label={`Misses, last ${WINDOW_DAYS} days`}>{count(tile.now.misses28)}</Fact>
          )}
          <Fact label="Over the severity bar, open">{count(tile.overBar)}</Fact>
        </dl>

        <div className="text-xs text-slate-600 dark:text-slate-400 space-y-1.5 max-w-prose">
          <p>Written by {tile.def.writtenBy}. Queue label in the deviation log: <code className="font-mono">{tile.def.queue}</code>.</p>
          {counted && tile.def.watchedFrom && (
            <p>
              Watched from {shortDay(tile.def.watchedFrom)}.{" "}
              {t.status === "set"
                ? `Its target is its own misses per 1,000 over ${shortDay(t.from)} to ${shortDay(t.to)}: ${plural(t.misses, "miss", "misses")} in ${count(t.items)} ${tile.def.items!.noun}.`
                : t.status === "pending"
                  ? `Its target will be its own misses per 1,000 over its first ${WINDOW_DAYS} days, set on ${shortDay(t.setOn)}.`
                  : `It had no ${tile.def.items!.noun} in its first ${WINDOW_DAYS} days, so it has no target.`}
            </p>
          )}
          {!counted && <p>Its items are not counted yet, so it has no 0-to-1 line or target; it still turns red while a deviation over the severity bar is open.</p>}
        </div>

        <div>
          <button
            type="button"
            onClick={() => setShowTable((v) => !v)}
            aria-expanded={showTable}
            aria-controls={tableId}
            className="min-h-[44px] px-3 -ml-3 text-xs font-medium text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white underline underline-offset-2"
          >
            {showTable ? "Hide numbers" : "Show numbers"}
          </button>
          {showTable && (
            <div id={tableId}>
              <DayTable tile={tile} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ---- The card -----------------------------------------------------------------------

export function QueueNumbersTable({ tiles }: { tiles: QueueTile[] }) {
  const th = "py-1 pl-3 font-medium text-right whitespace-nowrap";
  const td = "py-1 pl-3 text-right tabular-nums text-slate-900 dark:text-slate-100 whitespace-nowrap";
  return (
    <div className="overflow-x-auto max-w-full">
      <table className="w-full text-sm mb-2">
        <caption className="sr-only">Every queue over the last {WINDOW_DAYS} days</caption>
        <thead>
          <tr className="text-left text-xs text-slate-500 dark:text-slate-400">
            <th scope="col" className="py-1 pr-3 font-medium">Queue</th>
            <th scope="col" className={th}>Items, 28 days</th>
            <th scope="col" className={th}>Misses, 28 days</th>
            <th scope="col" className={th}>Per 1,000</th>
            <th scope="col" className={th}>Target</th>
            <th scope="col" className={th}>Right</th>
            <th scope="col" className={th}>Over the bar</th>
            <th scope="col" className="py-1 pl-3 font-medium">State</th>
          </tr>
        </thead>
        <tbody>
          {tiles.map((t) => (
            <tr key={t.def.queue} className="border-t border-slate-100 dark:border-slate-800">
              <th scope="row" className="py-1 pr-3 text-left font-normal text-slate-700 dark:text-slate-200">{t.def.name}</th>
              <td className={td}>{t.def.items ? count(t.now.items28) : "not counted"}</td>
              <td className={td}>{count(t.now.misses28)}</td>
              <td className={td}>{formatPerThousand(t.now.perThousand)}</td>
              <td className={td}>
                {t.target.status === "set" ? formatPerThousand(t.target.perThousand) : t.target.status === "pending" ? `from ${shortDay(t.target.setOn)}` : "–"}
              </td>
              <td className={td}>{formatShare(t.now.share)}</td>
              <td className={td}>{count(t.overBar)}</td>
              <td className="py-1 pl-3 text-slate-700 dark:text-slate-200 whitespace-nowrap">{STATE_LABEL[t.state]}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const SUMMARY_ORDER: QueueState[] = ["red", "amber", "green", "no_target", "quiet", "uncounted"];

export function QueueQualityWidget({ data, settings }: { data: MetricsData; settings: WidgetSettings }) {
  const [open, setOpen] = useState<string | null>(null);
  const [showTable, setShowTable] = useState(false);
  const opener = useRef<HTMLButtonElement | null>(null);
  const tableId = useId();

  const method = (
    <>
      <p>
        Each queue in the deviation log gets a tile. A miss is a deviation in that queue, counted on the day it was first seen; one that
        deviation triage called noise is left out. An item stuck again after it cleared counts as a second miss. The line is the share of the queue&rsquo;s items with no miss over each day&rsquo;s last{" "}
        {WINDOW_DAYS} days: 1 less misses over items.
      </p>
      <p>
        The scale is in nines, so 99% and 100% sit far apart: 90%, 99%, 99.9% and 100% are evenly spaced, each step ten times fewer misses.
        A queue&rsquo;s target is its own misses per 1,000 over its first {WINDOW_DAYS} days of being watched, and stays fixed. Green is at or
        better than target, amber is worse, and red means a deviation over the severity bar is open, whatever the line says. Until deviation
        triage marks severity, nothing is red.
      </p>
      <p>
        Queues whose items are not counted yet (the machines&rsquo; processes, agents and code, and bug reports by area) show their misses a
        day instead, with no target.
      </p>
    </>
  );

  const qd = data.queueDays;
  if (qd.status === "not_enabled")
    return (
      <div>
        <Empty>The queue tiles are not set up yet: they wait on migration crm/021.</Empty>
        <Method>{method}</Method>
      </div>
    );
  if (qd.status === "unreadable") return <CouldNotLoad what="the queue tiles" />;

  const periodDays = periodCount(settings.period);
  const tiles = queueTiles(qd.rows, data.today, periodDays);
  const groups = tilesByArea(tiles);
  const shownTiles = groups.flatMap((g) => g.tiles);
  const byState = new Map<QueueState, number>();
  for (const t of shownTiles) byState.set(t.state, (byState.get(t.state) ?? 0) + 1);
  const openTile = shownTiles.find((t) => t.def.queue === open) ?? null;

  return (
    <div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 mb-3" aria-label="Queues by state">
        {SUMMARY_ORDER.filter((s) => byState.get(s)).map((s) => (
          <li key={s} className="inline-flex items-center gap-1 text-sm text-slate-700 dark:text-slate-200">
            <StateIcon state={s} />
            <span className="tabular-nums font-semibold">{byState.get(s)}</span> {STATE_LABEL[s].toLowerCase()}
          </li>
        ))}
      </ul>

      <div className="space-y-4">
        {groups.map((g) => (
          <section key={g.area} aria-label={AREA_LABEL[g.area]}>
            <h3 className="text-sm font-medium text-slate-800 dark:text-slate-100 mb-1.5">{AREA_LABEL[g.area]}</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2">
              {g.tiles.map((t) => (
                <Tile
                  key={t.def.queue}
                  tile={t}
                  onOpen={(button) => {
                    opener.current = button;
                    setOpen(t.def.queue);
                  }}
                />
              ))}
            </div>
          </section>
        ))}
      </div>

      <div className="mt-1 flex justify-end">
        <button
          type="button"
          onClick={() => setShowTable((v) => !v)}
          aria-expanded={showTable}
          aria-controls={tableId}
          className="min-h-[44px] px-3 text-xs font-medium text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white underline underline-offset-2"
        >
          {showTable ? "Hide numbers" : "Show numbers"}
        </button>
      </div>
      {showTable && (
        <div id={tableId}>
          <QueueNumbersTable tiles={shownTiles} />
        </div>
      )}
      <Method>{method}</Method>

      {openTile && (
        <QueueDrawer
          tile={openTile}
          periodDays={periodDays}
          onClose={() => {
            setOpen(null);
            opener.current?.focus();
          }}
        />
      )}
    </div>
  );
}
