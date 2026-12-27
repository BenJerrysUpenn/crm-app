// Moving a deal to Event Complete when it is not Paid in Full asks first
// (withers-ventures-home #866, the owner's ruling of 2026-12-12): mark it Paid
// in Full and move it, move it to Closed Marketing Event instead, or cancel.
// Both resulting writes land in deal_events under the person. The card's
// payment pill and the drawer's Payment status are logged the same way.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildStagePatch, saveDealEdits, writePaymentStatus, writeStageChange } from "@/lib/dealUpdate";
import {
  answerAsk,
  checkMove,
  paymentInWords,
  planAnswer,
  requestMove,
  type AskDeps,
} from "@/lib/eventCompleteAsk";
import { EventCompleteAskDialog, dealName } from "@/components/EventCompleteAsk";
import type { Stage } from "@/lib/stages";
import type { Deal } from "@/lib/types";
import { fakeClient, makeFakeDb, type FakeDb } from "./support/fakeSupabase";

const EMAIL = "staff@example.com";

function dbWith(row: Record<string, unknown>): FakeDb {
  const db = makeFakeDb();
  db.tables.deals = [{ id: 7, stage: "Booked Paid", is_active: 1, payment_status: "Deposit Paid", ...row }];
  db.tables.deal_events = [];
  return db;
}

function client(db: FakeDb) {
  return fakeClient(db, () => ({ id: "u1", email: EMAIL })) as never;
}

function deal(overrides: Partial<Deal> = {}): Deal {
  return { id: 7, stage: "Booked Paid", payment_status: "Deposit Paid", is_active: 1, company: "Synthetic Co", ...overrides } as Deal;
}

// A view the way KanbanBoard and CalendarView lend themselves to the ask: its
// move is writeStageChange, and what it shows and says is recorded.
function view(db: FakeDb) {
  const supabase = client(db);
  const shown = { payments: [] as Array<[number, string]>, reports: [] as string[], moves: [] as Stage[] };
  const deps: AskDeps = {
    supabase,
    move: async (d, stage) => {
      shown.moves.push(stage);
      const { error } = await writeStageChange(supabase, d.id, buildStagePatch(stage));
      if (error) shown.reports.push(`Could not move deal: ${error.message}`);
    },
    setPayment: (id, status) => shown.payments.push([id, status]),
    report: (m) => shown.reports.push(m),
  };
  return { deps, shown };
}

const events = (db: FakeDb) =>
  db.tables.deal_events.map((r) => [r.field, r.old_value, r.new_value, r.actor, r.source]);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-12T18:00:05.250Z"));
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("which moves ask", () => {
  it.each([
    ["Deposit Paid", "Deposit Paid"],
    ["None", "None"],
    ["no status at all", null],
  ])("a %s deal moved to Event Complete asks first", async (_name, status) => {
    const db = dbWith({ payment_status: status });
    expect(await checkMove(client(db), 7, "Event Complete")).toEqual({ ask: true, paymentStatus: status });
  });

  it("a Paid in Full deal moves to Event Complete without asking", async () => {
    const db = dbWith({ payment_status: "Paid in Full" });
    expect(await checkMove(client(db), 7, "Event Complete")).toEqual({ ask: false });
  });

  it("a Paid in Full deal is moved to Event Complete straight away", async () => {
    const db = dbWith({ payment_status: "Paid in Full" });
    const { deps, shown } = view(db);
    expect(await requestMove(deps, deal({ payment_status: "Paid in Full" }), "Event Complete")).toBeNull();
    expect(db.tables.deals[0]).toMatchObject({ stage: "Event Complete", is_active: 0, payment_status: "Paid in Full" });
    expect(shown.reports).toEqual([]);
  });

  it("a move to the stage the deal is already in does nothing", async () => {
    const db = dbWith({ stage: "Event Complete", payment_status: "None" });
    const { deps, shown } = view(db);
    expect(await requestMove(deps, deal({ stage: "Event Complete", payment_status: "None" }), "Event Complete")).toBeNull();
    expect(shown.moves).toEqual([]);
    expect(db.tables.deal_events).toEqual([]);
  });

  it("reads the status from the row, not from what the screen thought", async () => {
    const db = dbWith({ payment_status: "Deposit Paid" });
    const { deps, shown } = view(db);
    const asking = await requestMove(deps, deal({ payment_status: "Paid in Full" }), "Event Complete");
    expect(asking).toEqual({ deal: expect.objectContaining({ id: 7 }), paymentStatus: "Deposit Paid" });
    expect(shown.moves).toEqual([]);
  });

  it("any other stage moves straight through, without reading the payment", async () => {
    const db = dbWith({ payment_status: "None" });
    db.failReads.deals = "should not have read";
    db.failReadsAfter.deals = 1; // writeStageChange's own read
    const { deps, shown } = view(db);
    expect(await requestMove(deps, deal(), "Closed Lost")).toBeNull();
    expect(shown.moves).toEqual(["Closed Lost"]);
    expect(db.tables.deals[0].stage).toBe("Closed Lost");
  });

  it("asking writes nothing", async () => {
    const db = dbWith({});
    const { deps } = view(db);
    await requestMove(deps, deal(), "Event Complete");
    expect(db.tables.deals[0]).toMatchObject({ stage: "Booked Paid", payment_status: "Deposit Paid" });
    expect(db.tables.deal_events).toEqual([]);
  });

  it("a failed read moves nothing and says so", async () => {
    const db = dbWith({});
    db.failReads.deals = "network down";
    const { deps, shown } = view(db);
    expect(await requestMove(deps, deal(), "Event Complete")).toBeNull();
    expect(shown.moves).toEqual([]);
    expect(shown.reports).toEqual(["Could not move deal: network down"]);
  });

  it("a deal that is not there is not moved", async () => {
    const db = dbWith({});
    db.tables.deals = [];
    expect(await checkMove(client(db), 7, "Event Complete")).toEqual({
      error: { message: "Deal 7 was not found." },
    });
  });
});

describe("the three answers", () => {
  it("plans each answer's writes", () => {
    expect(planAnswer("paid")).toEqual({ payment: "Paid in Full", stage: "Event Complete" });
    expect(planAnswer("marketing")).toEqual({ payment: null, stage: "Closed Marketing Event" });
    expect(planAnswer("cancel")).toEqual({ payment: null, stage: null });
  });

  it("paid in full: marks it Paid in Full, then moves it to Event Complete, both logged under the person", async () => {
    const db = dbWith({});
    const { deps, shown } = view(db);
    await answerAsk(deps, deal(), "paid");
    expect(db.tables.deals[0]).toMatchObject({ stage: "Event Complete", is_active: 0, payment_status: "Paid in Full" });
    expect(events(db)).toEqual([
      ["payment_status", "Deposit Paid", "Paid in Full", `crm:${EMAIL}`, "crm-app"],
      ["stage", "Booked Paid", "Event Complete", `crm:${EMAIL}`, "crm-app"],
      ["is_active", "1", "0", `crm:${EMAIL}`, "crm-app"],
    ]);
    expect(shown.payments).toEqual([[7, "Paid in Full"]]);
    expect(shown.reports).toEqual([]);
  });

  it("marketing event or comp: moves it to Closed Marketing Event and records no payment", async () => {
    const db = dbWith({ payment_status: "None" });
    const { deps, shown } = view(db);
    await answerAsk(deps, deal({ payment_status: "None" }), "marketing");
    expect(db.tables.deals[0]).toMatchObject({ stage: "Closed Marketing Event", is_active: 0, payment_status: "None" });
    expect(events(db)).toEqual([
      ["stage", "Booked Paid", "Closed Marketing Event", `crm:${EMAIL}`, "crm-app"],
      ["is_active", "1", "0", `crm:${EMAIL}`, "crm-app"],
    ]);
    expect(shown.payments).toEqual([]);
  });

  it("cancel: the deal stays where it was and nothing is written", async () => {
    const db = dbWith({});
    const { deps, shown } = view(db);
    await answerAsk(deps, deal(), "cancel");
    expect(db.tables.deals[0]).toMatchObject({ stage: "Booked Paid", payment_status: "Deposit Paid" });
    expect(db.tables.deal_events).toEqual([]);
    expect(shown.moves).toEqual([]);
  });

  it("a failed payment write moves nothing and says so", async () => {
    const db = dbWith({});
    db.failWrites.deals = "permission denied";
    const { deps, shown } = view(db);
    await answerAsk(deps, deal(), "paid");
    expect(db.tables.deals[0]).toMatchObject({ stage: "Booked Paid", payment_status: "Deposit Paid" });
    expect(shown.moves).toEqual([]);
    expect(shown.reports).toEqual(["Could not mark it Paid in Full, so the deal did not move: permission denied"]);
  });

  it("paid in full whose history insert fails: still marked and moved, and the person is told", async () => {
    const db = dbWith({});
    db.failInsertCodes = { deal_events: "42501" };
    const { deps, shown } = view(db);
    await answerAsk(deps, deal(), "paid");
    expect(db.tables.deals[0]).toMatchObject({ stage: "Event Complete", payment_status: "Paid in Full" });
    expect(shown.payments).toEqual([[7, "Paid in Full"]]);
    expect(shown.reports).toEqual(["Marked Paid in Full, but its history was not saved: insert failed with 42501"]);
  });

  it("paid in full on a deal the sweep marked paid meanwhile: moves it and logs no second payment", async () => {
    const db = dbWith({ payment_status: "Paid in Full" });
    const { deps, shown } = view(db);
    await answerAsk(deps, deal(), "paid");
    expect(db.tables.deals[0]).toMatchObject({ stage: "Event Complete", payment_status: "Paid in Full" });
    expect(events(db).map(([field]) => field)).toEqual(["stage", "is_active"]);
    expect(shown.reports).toEqual([]);
  });
});

describe("writePaymentStatus", () => {
  it("writes the status and a deal_events row shaped like a stage move's", async () => {
    const db = dbWith({});
    const res = await writePaymentStatus(client(db), 7, "Paid in Full");
    expect(res).toEqual({ error: null, historyError: null });
    expect(db.tables.deals[0]).toMatchObject({ payment_status: "Paid in Full", updated_at: "2026-12-12T18:00:05.250Z" });
    expect(db.tables.deal_events).toEqual([
      {
        id: expect.any(Number),
        deal_id: 7,
        field: "payment_status",
        old_value: "Deposit Paid",
        new_value: "Paid in Full",
        at: "2026-12-12T18:00:05",
        actor: `crm:${EMAIL}`,
        source: "crm-app",
      },
    ]);
  });

  it("a deal with no status yet logs no old value", async () => {
    const db = dbWith({ payment_status: null });
    await writePaymentStatus(client(db), 7, "Deposit Paid");
    expect(db.tables.deals[0].payment_status).toBe("Deposit Paid");
    expect(db.tables.deal_events[0]).toMatchObject({ old_value: null, new_value: "Deposit Paid" });
  });

  it("writes nothing when the deal already has that status", async () => {
    const db = dbWith({ payment_status: "Paid in Full", updated_at: "before" });
    const res = await writePaymentStatus(client(db), 7, "Paid in Full");
    expect(res).toEqual({ error: null, historyError: null });
    expect(db.tables.deals[0].updated_at).toBe("before");
    expect(db.tables.deal_events).toEqual([]);
  });

  it("a status the sweep changed while this was saving is not overwritten", async () => {
    const db = dbWith({});
    const base = fakeClient(db, () => ({ id: "u1", email: EMAIL }));
    const raced = {
      ...base,
      from(table: string) {
        const b = base.from(table);
        const update = b.update;
        b.update = (p: Record<string, unknown>) => {
          db.tables.deals[0].payment_status = "None";
          return update(p);
        };
        return b;
      },
    };
    const res = await writePaymentStatus(raced as never, 7, "Paid in Full");
    expect(res.error?.message).toMatch(/changed while this was saving/);
    expect(db.tables.deals[0].payment_status).toBe("None");
    expect(db.tables.deal_events).toEqual([]);
  });

  it("a failed history insert leaves the status standing, and says so", async () => {
    const db = dbWith({});
    db.failInsertCodes = { deal_events: "42501" };
    const res = await writePaymentStatus(client(db), 7, "Paid in Full");
    expect(res.error).toBeNull();
    expect(res.historyError).toMatch(/42501/);
    expect(db.tables.deals[0].payment_status).toBe("Paid in Full");
  });

  it("refuses a value that is not a payment status", async () => {
    const db = dbWith({});
    const res = await writePaymentStatus(client(db), 7, "Paid" as never);
    expect(res.error?.message).toMatch(/not a payment status/);
    expect(db.tables.deals[0].payment_status).toBe("Deposit Paid");
  });

  it("a failed read writes nothing and returns the error", async () => {
    const db = dbWith({});
    db.failReads.deals = "network down";
    const res = await writePaymentStatus(client(db), 7, "Paid in Full");
    expect(res).toEqual({ error: { message: "network down" }, historyError: null });
    expect(db.tables.deals[0].payment_status).toBe("Deposit Paid");
    expect(db.tables.deal_events).toEqual([]);
  });

  it("a deal that is not there is not written", async () => {
    const db = dbWith({});
    db.tables.deals = [];
    const res = await writePaymentStatus(client(db), 7, "Paid in Full");
    expect(res.error).toEqual({ message: "Deal 7 was not found." });
    expect(db.tables.deal_events).toEqual([]);
  });

  it("a refused update logs nothing and returns the error", async () => {
    const db = dbWith({});
    db.failWrites.deals = "permission denied";
    const res = await writePaymentStatus(client(db), 7, "Paid in Full");
    expect(res).toEqual({ error: { message: "permission denied" }, historyError: null });
    expect(db.tables.deals[0].payment_status).toBe("Deposit Paid");
    expect(db.tables.deal_events).toEqual([]);
  });

  it("the drawer saves the payment status through writePaymentStatus and the rest in one update", async () => {
    const db = dbWith({ guest_count: 40, extras: "Ice Cream Cart" });
    const saved = await saveDealEdits(client(db), deal(), { payment_status: "Paid in Full", guest_count: 50 });
    expect(saved).toEqual({
      deal: expect.objectContaining({ payment_status: "Paid in Full", guest_count: 50, updated_at: "2026-12-12T18:00:05.250Z" }),
      edits: {},
      message: null,
    });
    expect(db.tables.deals[0]).toMatchObject({ payment_status: "Paid in Full", guest_count: 50 });
    expect(db.tables.deals[0]).not.toHaveProperty("cart_service");
    expect(events(db)).toEqual([["payment_status", "Deposit Paid", "Paid in Full", `crm:${EMAIL}`, "crm-app"]]);
  });

  it("a drawer save of the payment status alone writes nothing else", async () => {
    const db = dbWith({});
    const saved = await saveDealEdits(client(db), deal(), { payment_status: "Paid in Full" });
    expect(saved).toEqual({
      deal: expect.objectContaining({ payment_status: "Paid in Full", updated_at: "2026-12-12T18:00:05.250Z" }),
      edits: {},
      message: null,
    });
    expect(events(db)).toEqual([["payment_status", "Deposit Paid", "Paid in Full", `crm:${EMAIL}`, "crm-app"]]);
  });

  it("a drawer save without a payment edit logs nothing and keeps the cart in step with the extras", async () => {
    const db = dbWith({ extras: "Ice Cream Cart", cart_service: 1 });
    const saved = await saveDealEdits(client(db), deal(), { extras: "Toppings bar" });
    expect(saved.message).toBeNull();
    expect(saved.edits).toEqual({});
    expect(db.tables.deals[0]).toMatchObject({ extras: "Toppings bar", cart_service: 0, payment_status: "Deposit Paid" });
    expect(db.tables.deal_events).toEqual([]);
    await saveDealEdits(client(db), deal(), { extras: "ice cream  cart" });
    expect(db.tables.deals[0].cart_service).toBe(1);
  });

  it("a failed payment write in the drawer saves nothing", async () => {
    const db = dbWith({ guest_count: 40 });
    db.failWrites.deals = "permission denied";
    const edits = { payment_status: "Paid in Full", guest_count: 50 };
    expect(await saveDealEdits(client(db), deal(), edits)).toEqual({ deal: null, edits, message: "permission denied" });
    expect(db.tables.deals[0]).toMatchObject({ payment_status: "Deposit Paid", guest_count: 40 });
  });

  it("when the other fields fail after the payment landed, only they stay unsaved", async () => {
    const db = dbWith({});
    db.missingColumns.deals = ["guest_count"];
    const saved = await saveDealEdits(client(db), deal(), { payment_status: "Paid in Full", guest_count: 50 });
    expect(saved.deal).toMatchObject({ payment_status: "Paid in Full" });
    expect(saved.edits).toEqual({ guest_count: 50 });
    expect(saved.message).toBe(
      "Payment status saved. The other changes were not: Could not find the 'guest_count' column of 'deals' in the schema cache",
    );
    expect(db.tables.deals[0].payment_status).toBe("Paid in Full");
  });

  it("a failed drawer save with no payment edit keeps every edit", async () => {
    const db = dbWith({});
    db.failWrites.deals = "permission denied";
    const edits = { guest_count: 50 };
    expect(await saveDealEdits(client(db), deal(), edits)).toEqual({ deal: null, edits, message: "permission denied" });
  });

  it("a drawer save whose payment history fails says so after saving everything", async () => {
    const db = dbWith({});
    db.failInsertCodes = { deal_events: "42501" };
    const saved = await saveDealEdits(client(db), deal(), { payment_status: "Paid in Full", guest_count: 50 });
    expect(saved.edits).toEqual({});
    expect(saved.message).toBe("Payment status saved, but its history was not saved: insert failed with 42501");
    expect(db.tables.deals[0]).toMatchObject({ payment_status: "Paid in Full", guest_count: 50 });
  });
});

describe("the ask's words", () => {
  const html = (status: string | null) =>
    renderToStaticMarkup(
      createElement(EventCompleteAskDialog, { name: "Synthetic Co", paymentStatus: status, onChoose: () => {} }),
    );

  it("names the deal, its payment, and what each choice does", () => {
    const out = html("Deposit Paid");
    expect(out).toContain('role="dialog"');
    expect(out).toContain("Synthetic Co shows only a deposit paid.");
    for (const line of [
      "It&#x27;s paid in full",
      "Marks it Paid in Full and moves it to Event Complete.",
      "Marketing event or comp",
      "No charge. Moves it to Closed Marketing Event instead.",
      "Cancel",
      "Leaves the deal where it is.",
    ]) {
      expect(out).toContain(line);
    }
  });

  it("says no payment for None or no status", () => {
    expect(paymentInWords("None")).toBe("no payment");
    expect(paymentInWords(null)).toBe("no payment");
    expect(html("None")).toContain("shows no payment.");
  });

  it("names any other status as it is", () => {
    expect(html("Refunded")).toContain("Synthetic Co shows payment status Refunded.");
  });

  it("falls back from company to contact to the deal number", () => {
    expect(dealName({ id: 9, company: null, contact_first_name: "Test", contact_last_name: "Person" })).toBe("Test Person");
    expect(dealName({ id: 9, company: null, contact_first_name: null, contact_last_name: null })).toBe("Deal #9");
  });
});

describe("every way to Event Complete asks", () => {
  const ROOT = resolve(__dirname, "..");
  const SKIP = new Set(["node_modules", ".next", "tests", "fixtures", "indeed-cv-downloader"]);
  function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      if (SKIP.has(name)) return [];
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return sources(path);
      return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
    });
  }
  const files = ["app", "components", "lib", "scripts", "time-app/app", "time-app/lib", "time-app/components", "time-app/scripts"]
    .flatMap((d) => {
      try {
        return sources(join(ROOT, d));
      } catch {
        return [];
      }
    })
    .map((path) => ({ path: relative(ROOT, path), text: readFileSync(path, "utf8") }));

  it("a view that moves deals between stages asks through useEventCompleteAsk", () => {
    // tests/stageHistory.test.ts pins the full list of buildStagePatch callers.
    const views = files.filter(({ path, text }) => path.startsWith("components/") && text.includes("buildStagePatch("));
    expect(views.map((f) => f.path).sort()).toEqual(["components/CalendarView.tsx", "components/KanbanBoard.tsx"]);
    for (const { text } of views) {
      expect(text).toContain("useEventCompleteAsk(");
      expect(text).toContain("{eventCompleteAsk}");
      // The drawer's stage list asks too.
      expect(text).toMatch(/onStageChange=\{requestMove\}/);
    }
    const board = files.find((f) => f.path === "components/KanbanBoard.tsx")!.text;
    expect(board).toContain("await requestMove(deal, newStage);"); // the drag
  });

  it("the server never moves a deal to Event Complete", () => {
    const serverMoves = files
      .filter(({ path }) => !path.startsWith("components/"))
      .flatMap(({ path, text }) => [...text.matchAll(/buildStagePatch\(([^)]*)\)/g)].map((m) => ({ path, arg: m[1] })))
      .filter(({ path }) => path !== "lib/dealUpdate.ts");
    expect(serverMoves.length).toBeGreaterThan(0);
    for (const { arg } of serverMoves) expect(arg).toBe('"Closed Lost"');
  });

  it("nothing but writePaymentStatus writes payment_status", () => {
    const writers = files.flatMap(({ path, text }) =>
      [...text.matchAll(/\.(?:update|upsert)\(\s*\{([^}]*)\}/g)]
        .filter((m) => /\bpayment_status\b/.test(m[1]))
        .map(() => path),
    );
    expect(writers).toEqual(["lib/dealUpdate.ts"]);
    const drawer = files.find((f) => f.path === "components/DealDetailDrawer.tsx")!.text;
    expect(drawer).toContain("saveDealEdits(supabase, deal, edits)");
  });
});
