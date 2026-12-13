// The queue tiles card (withers-ventures-home #881) as the Metrics page draws
// it: the board rendered with one saved view holding the card. Pins the state
// said in words on each tile (red, amber, green, no target), the summary
// counts, the table "Show numbers" opens and the drawer a tile opens (pressed
// in a happy-dom board), the parsing of the function's rows, and the states
// before there is anything to draw. Invented figures; crm-app is public.
//
//   npm test

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { Window } from "happy-dom";

import { loadAppModule } from "../testing/fakeSupabase.ts";
import { cleanWidgets } from "./views.ts";
import type { MetricsData, QueueDaysData } from "./load.ts";
import { addDays } from "./dates.ts";
import type { QueueDayRow } from "./queueQuality.ts";

const browser = new Window({ url: "http://time.localhost/metrics" });
for (const key of ["window", "self", "document", "navigator", "localStorage", "Node", "HTMLElement", "HTMLIFrameElement", "Event", "KeyboardEvent", "getComputedStyle", "MutationObserver"]) {
  Object.defineProperty(globalThis, key, {
    value: (browser as unknown as Record<string, unknown>)[key],
    configurable: true,
    writable: true,
  });
}
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const require = createRequire(import.meta.url);
const React = require("react") as typeof import("react");
const { act } = React as unknown as { act: (fn: () => void | Promise<void>) => Promise<void> };
const { renderToStaticMarkup } = require("react-dom/server") as typeof import("react-dom/server");
const { createRoot } = require("react-dom/client") as typeof import("react-dom/client");

after(async () => {
  await browser.happyDOM.close();
});

const { default: MetricsBoard } = await loadAppModule<{ default: (p: Record<string, unknown>) => React.ReactElement }>(
  "components/metrics/MetricsBoard.tsx",
);
const { parseQueueDayRows, isMissingFunction } = await loadAppModule<typeof import("./load.ts")>("lib/metrics/load.ts");

const WATCHED = "2026-12-12";
const TODAY = "2027-02-15";
const day = (n: number) => addDays(WATCHED, n);
const span = Math.round((Date.parse(TODAY) - Date.parse(WATCHED)) / 86400000);

function rows(): QueueDayRow[] {
  const out: QueueDayRow[] = [];
  for (let i = 0; i <= span; i++) {
    out.push({ part: "items", name: "quote_jobs", day: day(i), n: 10 });
    out.push({ part: "items", name: "calendar_actions", day: day(i), n: 2 });
  }
  // Target windows (Dec 12 to Jan 8): one failed job, no stuck waits.
  out.push({ part: "misses", name: "quote_jobs_failed", day: day(3), n: 1 });
  // The last 28 days: no failed jobs (green), three stuck waits (amber).
  out.push({ part: "misses", name: "quote_jobs_waiting", day: addDays(TODAY, -2), n: 3 });
  out.push({ part: "misses", name: "processes", day: addDays(TODAY, -1), n: 2 });
  out.push({ part: "over_bar", name: "quote_jobs", day: null, n: 1 });
  return out;
}

function metricsData(queueDays: QueueDaysData, today = TODAY): MetricsData {
  return {
    today, targets: [], catering: null, ar: null, labour: null, forward: null, leads: null, outreach: null, quotes: null,
    laborTarget: null, laborPlanning: null, feed: { status: "not_enabled" }, passRuns: { status: "not_enabled" }, queueDays, problems: [],
  } as MetricsData;
}

const VIEW = { id: "v1", name: "Queues", position: 0, widgets: cleanWidgets([{ id: "w1", metric: "queue_quality", settings: { period: "30d" } }]) };

function render(queueDays: QueueDaysData, today = TODAY): string {
  return renderToStaticMarkup(
    React.createElement(MetricsBoard, { data: metricsData(queueDays, today), initial: { mode: "server", views: [VIEW], activeId: "v1" }, userId: "u1" }),
  );
}

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&rsquo;/g, "'").replace(/\s+/g, " ");

/** The board in a DOM; `press` finds and clicks one button; returns the page's text after. */
async function pressed(press: (buttons: HTMLButtonElement[]) => HTMLButtonElement | undefined): Promise<string> {
  browser.localStorage.setItem(
    "withers-metrics-views:v1:u1",
    JSON.stringify({ views: [{ id: "v1", name: "Queues", position: 0, widgets: [{ id: "w1", metric: "queue_quality", settings: { period: "30d" } }] }], activeId: "v1" }),
  );
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(() => root.render(React.createElement(MetricsBoard, { data: metricsData({ status: "ok", from: WATCHED, rows: rows() }), initial: { mode: "local" }, userId: "u1" })));
    const button = press([...container.querySelectorAll("button")] as unknown as HTMLButtonElement[]);
    assert.ok(button, "the button is there");
    await act(async () => {
      button.dispatchEvent(new browser.MouseEvent("click", { bubbles: true }) as never);
    });
    return text(container.innerHTML);
  } finally {
    await act(() => root.unmount());
    container.remove();
    browser.localStorage.clear();
  }
}

test("each tile says its state in words: red over the bar, amber worse, green at or better", () => {
  const t = text(render({ status: "ok", from: WATCHED, rows: rows() }));
  assert.match(t, /How each queue is doing/);
  assert.match(t, /Quote jobs failed, deal still open At or better than target 100% 0 per 1,000 · target 3\.6/);
  assert.match(t, /Quote jobs stuck waiting or running Worse than target 98\.9% 10\.7 per 1,000 · target 0/);
  assert.match(t, /Quote job errors Over the severity bar/);
  assert.match(t, /1 deviation over the severity bar open/);
  assert.match(t, /Scheduled processes failing or quiet Items not counted 2 misses in 28 days/);
  assert.match(t, /1 over the severity bar/);
  assert.match(t, /1 worse than target/);
  assert.match(t, /Show numbers/);
});

test("before a queue has 28 watched days its tile has no target and no colour, and says when it will", () => {
  const t = text(render({ status: "ok", from: WATCHED, rows: rows() }, day(10)));
  assert.match(t, /Quote jobs failed, deal still open No target yet/);
  assert.match(t, /target set Jan 9/);
});

test("behind Show numbers: every tile's items, misses, per 1,000, target and state", async () => {
  const page = await pressed((bs) => bs.find((b) => b.textContent === "Show numbers"));
  assert.match(page, /Queue Items, 28 days Misses, 28 days Per 1,000 Target Right Over the bar State/);
  assert.match(page, /Quote jobs stuck waiting or running 280 3 10\.7 0 98\.9% 0 Worse than target/);
  assert.match(page, /Scheduled processes failing or quiet not counted 2 – – – 0 Items not counted/);
});

test("a tile opens a drawer with its line, its target window and its numbers", async () => {
  const page = await pressed((bs) => bs.find((b) => (b.getAttribute("aria-label") ?? "").startsWith("Quote jobs failed")));
  assert.match(page, /Share of quote jobs with no miss, each day's last 28 days/);
  assert.match(page, /Its target is its own misses per 1,000 over Dec 12 to Jan 8: 1 miss in 280 quote jobs\./);
  assert.match(page, /Close/);
});

test("before crm/021 the card says it is not set up yet; a failed read says so, never zeros", () => {
  assert.match(text(render({ status: "not_enabled" })), /The queue tiles are not set up yet: they wait on migration crm\/021\./);
  assert.match(text(render({ status: "unreadable", message: "boom" })), /Could not load the queue tiles\./);
});

test("the function's rows are kept only when well formed; a missing function is told apart", () => {
  const parsed = parseQueueDayRows([
    { part: "items", name: "quote_jobs", day: "2026-12-12", n: 3 },
    { part: "misses", name: "processes", day: "2026-12-12", n: "2" },
    { part: "over_bar", name: "processes", day: null, n: 1 },
    { part: "misses", name: "processes", day: null, n: 1 },
    { part: "other", name: "x", day: "2026-12-12", n: 1 },
    { part: "items", name: 4, day: "2026-12-12", n: 1 },
  ]);
  assert.deepEqual(parsed, [
    { part: "items", name: "quote_jobs", day: "2026-12-12", n: 3 },
    { part: "misses", name: "processes", day: "2026-12-12", n: 2 },
    { part: "over_bar", name: "processes", day: null, n: 1 },
  ]);
  assert.deepEqual(parseQueueDayRows(null), []);
  assert.equal(isMissingFunction({ code: "PGRST202" }), true);
  assert.equal(isMissingFunction({ code: "42883" }), true);
  assert.equal(isMissingFunction({ code: "42501" }), false);
});
