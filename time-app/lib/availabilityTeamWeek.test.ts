// The manager's team availability view shows the Schedule page's week, Monday to
// Sunday (withers-ventures-home #905). The page run as Next would run it, then
// the view rendered from the props the browser would be sent.
//
// Stand-in Supabase: lib/testing/fakeSupabase.ts.
//
//   npm test

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { loadAppModule, startFakeSupabase, type FakeSupabase } from "./testing/fakeSupabase.ts";

const { AppRouterContext } = createRequire(import.meta.url)(
  "next/dist/shared/lib/app-router-context.shared-runtime.js",
) as { AppRouterContext: import("react").Context<unknown> };

const { default: AvailabilityPage } = await loadAppModule<{
  default: (props: { searchParams: { week?: string; view?: string } }) => Promise<ReactElement>;
}>("app/availability/page.tsx");
const { default: ManagerAvailability } = await loadAppModule<{ default: (props: never) => ReactElement }>(
  "components/ManagerAvailability.tsx",
);

const MANAGER = "00000000-0000-0000-0000-00000000000a";
const SAM = "00000000-0000-0000-0000-00000000000b";

let db: FakeSupabase;

beforeEach(() => {
  db = startFakeSupabase({
    profiles: [
      { id: MANAGER, role: "manager", active: true, full_name: "Test Manager" },
      { id: SAM, role: "employee", active: true, full_name: "Sam Test" },
    ],
    availability: [],
  });
});

function findView(node: ReactNode): ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findView(child);
      if (found) return found;
    }
    return null;
  }
  const element = node as ReactElement<{ children?: ReactNode }> | null;
  if (!element || typeof element !== "object" || !("props" in element)) return null;
  if (element.type === ManagerAvailability) return element as ReactElement<Record<string, unknown>>;
  return findView(element.props.children);
}

function html(view: ReactElement) {
  const router = { refresh() {}, push() {}, replace() {}, back() {}, forward() {}, prefetch() {} };
  return renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router }, view));
}

/** The team grid's day headers, left to right. */
function dayHeaders(markup: string): string[] {
  return [...markup.matchAll(/role="columnheader"[^>]*>(\w{3} \w{3} \d+)</g)].map((m) => m[1]);
}

test("the team view of a Sunday link opens the week that Sunday ends, Monday to Sunday", async () => {
  db.signIn(MANAGER);
  // 2026-11-08 is a Sunday; its week starts Monday 2026-11-02.
  const view = findView(await AvailabilityPage({ searchParams: { view: "team", week: "2026-11-08" } }));
  assert.ok(view, "the page renders the team view");
  assert.equal(view.props.weekStart, "2026-11-02");
  assert.deepEqual(dayHeaders(html(view)), [
    "Mon Nov 2",
    "Tue Nov 3",
    "Wed Nov 4",
    "Thu Nov 5",
    "Fri Nov 6",
    "Sat Nov 7",
    "Sun Nov 8",
  ]);
});
