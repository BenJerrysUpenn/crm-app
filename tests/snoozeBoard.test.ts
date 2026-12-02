// What the board and the drawer show for a snoozed Open or Sent Quote deal
// (withers-ventures-home #777, #783). Rendered to static markup: effects do not run
// and the synthetic Supabase client is never called, so the toggle and the
// picker are only seen in their first state.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it } from "vitest";
import KanbanBoard from "@/components/KanbanBoard";
import KanbanColumn from "@/components/KanbanColumn";
import DealCard from "@/components/DealCard";
import SnoozeControl from "@/components/SnoozeControl";
import DealDetailDrawer from "@/components/DealDetailDrawer";
import { DEFAULT_VISIBLE } from "@/lib/stages";
import type { Deal } from "@/lib/types";

const saved = {
  url: process.env.NEXT_PUBLIC_SUPABASE_URL,
  key: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
};
// Set at load, not in beforeAll: the describe blocks below render while the
// file is collected, before any hook runs.
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://synthetic.supabase.test";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "synthetic-anon-key";
afterAll(() => {
  for (const [name, value] of [
    ["NEXT_PUBLIC_SUPABASE_URL", saved.url],
    ["NEXT_PUBLIC_SUPABASE_ANON_KEY", saved.key],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

// A wake date far enough out to be asleep whatever day the suite runs.
const FAR = "2099-01-01";

const deal = (id: number, over: Partial<Deal> = {}) =>
  ({
    id,
    stage: "Open",
    company: `Synthetic ${id}`,
    event_date: null,
    archived: 0,
    snoozed_until: null,
    ...over,
  }) as unknown as Deal;

const strip = (html: string) => html.replace(/<!-- -->/g, "");

describe("the board with a snoozed Open deal", () => {
  const html = strip(
    renderToStaticMarkup(
      createElement(KanbanBoard, {
        initialDeals: [deal(1), deal(2, { snoozed_until: FAR }), deal(3, { stage: "Booked Paid" })],
        initialStages: DEFAULT_VISIBLE,
        initialOpenCount: 10,
      }),
    ),
  );

  it("leaves the snoozed deal out of the Open column", () => {
    expect(html).toContain("Synthetic 1");
    expect(html).not.toContain("Synthetic 2");
  });

  it("offers the Snoozed toggle with its count", () => {
    expect(html).toMatch(/aria-pressed="false"[^>]*>Snoozed \(1\)</);
  });

  it("counts the snoozed deal as hidden, not shown", () => {
    expect(html).toMatch(/2 deals\s*<span[^>]*>\s*·\s*8 hidden/);
  });
});

describe("the board with a snoozed Sent Quote deal (#783)", () => {
  const html = strip(
    renderToStaticMarkup(
      createElement(KanbanBoard, {
        initialDeals: [
          deal(1),
          deal(2, { snoozed_until: FAR }),
          deal(5, { stage: "Sent Quote" }),
          deal(6, { stage: "Sent Quote", snoozed_until: FAR }),
          deal(7, { stage: "Sent Quote", snoozed_until: FAR }),
        ],
        initialStages: DEFAULT_VISIBLE,
        initialOpenCount: 10,
      }),
    ),
  );

  it("leaves snoozed deals out of both columns", () => {
    expect(html).toContain("Synthetic 1");
    expect(html).not.toContain("Synthetic 2");
    expect(html).toContain("Synthetic 5");
    expect(html).not.toContain("Synthetic 6");
    expect(html).not.toContain("Synthetic 7");
  });

  it("gives each column its own toggle and count", () => {
    expect(html).toMatch(/Open<\/span>[\s\S]*?Snoozed \(1\)<[\s\S]*Sent Quote<\/span>[\s\S]*?Snoozed \(2\)</);
  });

  it("counts only awake deals as shown", () => {
    expect(html).toMatch(/2 deals\s*<span[^>]*>\s*·\s*8 hidden/);
  });
});

describe("the Open column with the toggle on", () => {
  const asleep = deal(2, { snoozed_until: FAR });
  const html = strip(
    renderToStaticMarkup(
      createElement(KanbanColumn, {
        stage: "Open",
        deals: [deal(1), asleep],
        onCardClick: () => {},
        snoozed: { count: 1, awakeCount: 1, showing: true, onToggle: () => {} },
        countdownFor: (d: Deal) => (d.id === 2 ? "Wakes 3 days" : undefined),
      }),
    ),
  );

  it("shows the snoozed deal greyed, with its countdown and no Wake button", () => {
    expect(html).toContain("Synthetic 2");
    expect(html).toMatch(/opacity-50[^"]*"[\s\S]*Synthetic 2[\s\S]*Wakes 3 days/);
    expect(html).not.toMatch(/>Wake</);
  });

  it("shows the awake figure in the header", () => {
    expect(html).toContain("/ 1");
    expect(html).toMatch(/aria-pressed="true"[^>]*>Snoozed \(1\)</);
  });

  it("hides the toggle with nothing snoozed and the toggle off", () => {
    const quiet = renderToStaticMarkup(
      createElement(KanbanColumn, {
        stage: "Open",
        deals: [deal(1)],
        onCardClick: () => {},
        snoozed: { count: 0, awakeCount: 1, showing: false, onToggle: () => {} },
        countdownFor: () => undefined,
      }),
    );
    expect(quiet).not.toContain("Snoozed (");
  });
});

describe("a dragged snoozed card", () => {
  it("keeps its countdown", () => {
    const html = strip(
      renderToStaticMarkup(
        createElement(DealCard, {
          deal: deal(2, { snoozed_until: FAR }),
          dragging: true,
          snoozeCountdown: "Wakes 1 year",
        }),
      ),
    );
    expect(html).toContain("Wakes 1 year");
  });
});

describe("the drawer's SnoozeControl", () => {
  const render = (d: Deal) => strip(renderToStaticMarkup(createElement(SnoozeControl, { deal: d })));

  it("offers Snooze on an awake Open deal", () => {
    expect(render(deal(1))).toMatch(/>Snooze</);
  });

  it("shows the exact wake date and Wake on a snoozed deal", () => {
    const html = render(deal(2, { snoozed_until: FAR }));
    expect(html).toContain("Snoozed, wakes");
    expect(html).toMatch(/>Wake</);
    expect(html).not.toMatch(/>Snooze</);
  });

  it("offers Snooze on an awake Sent Quote deal (#783)", () => {
    expect(render(deal(3, { stage: "Sent Quote" }))).toMatch(/>Snooze</);
  });

  it("is absent outside the snoozable stages", () => {
    expect(render(deal(4, { stage: "Quote Review" }))).toBe("");
  });
});

// The drawer itself, not only the control: the Snooze button must reach the
// drawer's header in each snoozable stage.
describe("the deal drawer", () => {
  const drawer = (d: Deal) =>
    strip(renderToStaticMarkup(createElement(DealDetailDrawer, { deal: d, onClose: () => {} })));

  it("offers Snooze on an awake Sent Quote deal (#783)", () => {
    expect(drawer(deal(3, { stage: "Sent Quote" }))).toMatch(/>Snooze</);
  });

  it("offers Snooze on an awake Open deal", () => {
    expect(drawer(deal(1))).toMatch(/>Snooze</);
  });

  it("offers no Snooze in Quote Review", () => {
    expect(drawer(deal(4, { stage: "Quote Review" }))).not.toMatch(/>Snooze</);
  });
});
