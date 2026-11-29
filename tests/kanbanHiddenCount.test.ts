// The pipeline board's "N hidden" figure (lib/boardDeals.ts): the board holds
// only the open columns' deals, so the figure is the open-deal count the page
// read, less the deals shown; with no count it falls back to the deals held.
//
// Rendered to static markup: effects do not run, so nothing is read. The
// browser client is built from synthetic settings and never called.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import KanbanBoard from "@/components/KanbanBoard";
import { DEFAULT_VISIBLE } from "@/lib/stages";
import type { Deal } from "@/lib/types";

const saved = {
  url: process.env.NEXT_PUBLIC_SUPABASE_URL,
  key: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
};
beforeAll(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://synthetic.supabase.test";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "synthetic-anon-key";
});
afterAll(() => {
  for (const [name, value] of [
    ["NEXT_PUBLIC_SUPABASE_URL", saved.url],
    ["NEXT_PUBLIC_SUPABASE_ANON_KEY", saved.key],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const deal = (id: number, stage: string) =>
  ({ id, stage, company: `Synthetic ${id}`, event_date: null, archived: 0 }) as unknown as Deal;

function counter(openCount: number | null): string {
  const html = renderToStaticMarkup(
    createElement(KanbanBoard, {
      initialDeals: [deal(1, "Open"), deal(2, "Booked Paid")],
      initialStages: DEFAULT_VISIBLE,
      initialOpenCount: openCount,
    }),
  );
  const m = /(\d+) deals?(?:<!-- -->)*\s*<span[^>]*>(?:<!-- -->)*\s*·\s*(?:<!-- -->)*(-?\d+)(?:<!-- -->)* hidden/.exec(html);
  if (!m) throw new Error("no deal counter in the board");
  return `${m[1]} shown, ${m[2]} hidden`;
}

describe("KanbanBoard hidden-deal count", () => {
  it("is the open-deal count less the deals shown", () => {
    expect(counter(30)).toBe("2 shown, 28 hidden");
  });

  it("falls back to the deals held when the count failed", () => {
    expect(counter(null)).toBe("2 shown, 0 hidden");
  });
});
