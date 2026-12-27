// The New catering enquiries card as the Metrics page draws it (crm-app #184):
// the board rendered to HTML with one saved view holding the card. Pins that
// an ad's instant-form lead has its own "Ad lead" channel in the legend, in
// the marketing colour, and that the method note says what Web form and Ad
// lead each mean. Invented figures; crm-app is public.
//
//   npm test

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

import { loadAppModule } from "../testing/fakeSupabase.ts";
import { cleanWidgets } from "./views.ts";
import type { LeadWeek } from "./funnel.ts";
import type { MetricsData } from "./load.ts";

const require = createRequire(import.meta.url);
const React = require("react") as typeof import("react");
const { renderToStaticMarkup } = require("react-dom/server") as typeof import("react-dom/server");

const { default: MetricsBoard } = await loadAppModule<{ default: (p: Record<string, unknown>) => React.ReactElement }>(
  "components/metrics/MetricsBoard.tsx",
);

// Tuesday Nov 5 2030: the week of Sunday Nov 3 is in progress.
const TODAY = "2030-11-05";

const week = (w: string, over: Partial<LeadWeek> = {}): LeadWeek => {
  const counts = { form: 0, ad: 0, email: 0, phone: 0, referral: 0, other: 0, ...over };
  const total = counts.form + counts.ad + counts.email + counts.phone + counts.referral + counts.other;
  return { week: w, total, ...counts };
};

function render(leads: LeadWeek[] | null): string {
  const data = {
    today: TODAY, targets: [], catering: null, ar: null, labour: null, forward: null, leads, outreach: null, quotes: null,
    laborTarget: null, laborPlanning: null, feed: { status: "not_enabled" }, passRuns: { status: "not_enabled" }, queueDays: { status: "not_enabled" }, problems: [],
  } as unknown as MetricsData;
  const view = { id: "v1", name: "Funnel", position: 0, widgets: cleanWidgets([{ id: "w1", metric: "leads", settings: { period: "4w" } }]) };
  return renderToStaticMarkup(React.createElement(MetricsBoard, { data, initial: { mode: "server", views: [view], activeId: "v1" }, userId: "u1" }));
}

const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;|&rsquo;|’/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

const LEADS = [
  week("2030-10-13", { form: 2, ad: 5 }),
  week("2030-10-20", { ad: 4, other: 1 }),
  week("2030-10-27", { form: 1, ad: 6, referral: 1 }),
  week("2030-11-03", { ad: 1 }),
];

test("new enquiries: ad instant-form leads have their own Ad lead channel, between Web form and Email, in the marketing colour", () => {
  const html = render(LEADS);
  const legend = /<ul[^>]*aria-label="Legend"[^>]*>([^]*?)<\/ul>/.exec(html)?.[1];
  assert.ok(legend, "the chart has a legend");
  assert.equal(text(legend).trim(), "Web form Ad lead Email Phone Referral Other");
  const adSwatch = /<li[^>]*><span[^>]*style="([^"]*)"[^>]*><\/span>Ad lead<\/li>/.exec(legend)?.[1];
  assert.match(adSwatch ?? "", /background:var\(--m-series-7\)/, "Ad lead is drawn in the marketing (purple) series colour");
  // 7 + 5 + 8 + 1 enquiries over the four weeks, ad leads counted in the total.
  assert.match(text(html), /New enquiries 21 last 4 weeks/);
});

test("new enquiries' method note says what Web form and Ad lead each mean", () => {
  const t = text(render(LEADS));
  assert.match(t, /Web form is the benjerry\.com catering form; Ad lead is an ad's instant form \(Facebook or Instagram\)\./);
  assert.match(t, /Other covers walk-ins, hand-entered and unknown sources\./);
});
