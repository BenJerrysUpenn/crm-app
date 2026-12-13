// LOCAL PREVIEW ONLY (withers-ventures-home #881): the queue tiles before
// crm/021 is applied. Never reachable in a production build: previewEnabled()
// is false unless NODE_ENV is "development" and LOCAL_PREVIEW=1.
//
// Two sources, chosen by the page:
//   * the production database, read-only. QUEUE_DAYS_SQL (the body crm/021
//     will hold) runs as one psql session: BEGIN READ ONLY, the SELECT,
//     ROLLBACK, so Postgres refuses any write and no setting outlives the
//     transaction (the DSN is the pooler; never a session-level SET). The DSN
//     is DIRECT_DATABASE_URL from the environment, passed to psql as
//     environment, never on its command line.
//   * invented rows (`inventedQueueDays`), dated in 2027 so every state shows:
//     targets set, a queue better and one worse than target, one red. Nothing
//     in them is real; crm-app is public.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { previewEnabled } from "@/lib/localPreview";
import { addDays, nyToday } from "./dates";
import type { MetricsData, QueueDaysData } from "./load";
import { QUEUE_DAYS_PERIOD, parseQueueDayRows } from "./load";
import { QUEUE_DAYS_SQL } from "./queueDaysSql";
import { queueDaysFrom, type QueueDayRow } from "./queueQuality";

const run = promisify(execFile);

function pgEnv(dsn: string): Record<string, string> {
  const u = new URL(dsn);
  return {
    PGHOST: u.hostname,
    PGPORT: u.port || "5432",
    PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: decodeURIComponent(u.pathname.replace(/^\//, "")) || "postgres",
    PGSSLMODE: u.searchParams.get("sslmode") ?? "require",
    PGAPPNAME: "queue-tiles-local-preview",
  };
}

/** The query with its first day written in, as a literal date. */
export function queueDaysSelect(from: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) throw new Error("a first day is YYYY-MM-DD");
  return QUEUE_DAYS_SQL.replace(/\$1/g, `'${from}'`);
}

async function readOnlyRows(from: string): Promise<QueueDayRow[]> {
  const dsn = process.env.DIRECT_DATABASE_URL;
  if (!dsn) throw new Error("DIRECT_DATABASE_URL is not set (the launch config reads it from ~/.config/bj-catering/env)");
  const sql = [
    "BEGIN READ ONLY;",
    `SELECT coalesce(json_agg(json_build_object('part', t.part, 'name', t.name, 'day', t.day, 'n', t.n)), '[]'::json) FROM (${queueDaysSelect(from)}) AS t(part, name, day, n);`,
    "ROLLBACK;",
  ].join("\n");
  const child = run("psql", ["-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-f", "-"], {
    env: { ...process.env, ...pgEnv(dsn) },
    maxBuffer: 16 * 1024 * 1024,
  });
  child.child.stdin?.end(sql);
  try {
    const { stdout } = await child;
    const line = stdout.split("\n").find((l) => l.trim().startsWith("["));
    return parseQueueDayRows(JSON.parse(line ?? "[]"));
  } catch (e) {
    const stderr = String((e as { stderr?: unknown }).stderr ?? "").trim();
    throw new Error(`the read-only query failed: ${stderr || (e as Error).name}`);
  }
}

/** A small repeatable pseudo-random sequence, so the invented tiles look the same on every load. */
function sequence(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** The day the invented figures pretend it is. */
export const INVENTED_TODAY = "2027-02-15";

/** Invented rows for every state the tiles can be in. Not real figures. */
export function inventedQueueDays(today = INVENTED_TODAY): QueueDayRow[] {
  const rows: QueueDayRow[] = [];
  const first = "2026-12-12";
  const rand = sequence(881);
  const days: string[] = [];
  for (let d = first; d <= today; d = addDays(d, 1)) days.push(d);
  const items = (name: string, perDay: number) => {
    for (const day of days) rows.push({ part: "items", name, day, n: Math.max(0, Math.round(perDay * (0.6 + rand() * 0.8))) });
  };
  /** Misses at the rate `early` a day in the target's 28 days and `late` after. */
  const misses = (queue: string, early: number, late: number) => {
    days.forEach((day, i) => {
      const rate = i < 28 ? early : late;
      if (rand() < rate) rows.push({ part: "misses", name: queue, day, n: 1 });
    });
  };
  items("quote_jobs", 9);
  items("calendar_actions", 3);
  items("deals_completed", 1.2);
  items("deals_booked", 0.8);
  items("invoices_sent", 1.5);
  items("deals_changed", 14);
  items("availability_digests", 1);
  items("shift_digests", 6);
  items("coi_requests", 0.3);
  items("payroll_sheets", 0.4);
  items("cash_count_reminders", 2);
  items("pool:error-observer", 48);
  items("pool:queue-checks", 96);
  misses("quote_jobs_failed", 0.12, 0.05); // better than target
  misses("quote_jobs_waiting", 0.04, 0.12); // worse
  misses("quote_jobs", 0.1, 0.1);
  misses("calendar_writes", 0, 0); // never missed: 100%
  misses("deals_unpaid_after_event", 0.1, 0.06);
  misses("deals_booked_no_date", 0.03, 0.03);
  misses("invoices_unpaid_after_event", 0.05, 0.1);
  misses("catering_deals", 0.15, 0.35);
  misses("shift_change_emails", 0.02, 0);
  misses("cash_count_reminders", 0.04, 0.04);
  misses("queue_checks", 0.07, 0.02);
  misses("error_observer", 0.05, 0.15);
  misses("processes", 0.2, 0.25);
  misses("merge_gate", 0.5, 0.4);
  misses("review_loop", 2, 1.5);
  misses("receipts", 0.1, 0.05);
  misses("sales_pulls", 0.05, 0.1);
  // A quote job error over the severity bar, still open: the tile goes red.
  rows.push({ part: "over_bar", name: "quote_jobs", day: null, n: 1 });
  return rows;
}

export type QueuePreview = {
  data: MetricsData;
  source: "database" | "invented";
  readAt: string;
};

function dataFor(today: string, queueDays: QueueDaysData, problems: string[]): MetricsData {
  return {
    today,
    targets: null,
    catering: null,
    ar: null,
    labour: null,
    forward: null,
    leads: null,
    outreach: null,
    quotes: null,
    laborTarget: null,
    laborPlanning: null,
    feed: { status: "not_enabled" },
    passRuns: { status: "not_enabled" },
    queueDays,
    problems,
  };
}

export async function loadQueuePreview(invented: boolean, now: Date = new Date()): Promise<QueuePreview> {
  if (!previewEnabled()) throw new Error("the local preview is off");
  const readAt = now.toISOString();
  if (invented) {
    const from = queueDaysFrom(INVENTED_TODAY, QUEUE_DAYS_PERIOD);
    return { data: dataFor(INVENTED_TODAY, { status: "ok", from, rows: inventedQueueDays() }, []), source: "invented", readAt };
  }
  const today = nyToday(now);
  const from = queueDaysFrom(today, QUEUE_DAYS_PERIOD);
  try {
    return { data: dataFor(today, { status: "ok", from, rows: await readOnlyRows(from) }, []), source: "database", readAt };
  } catch (e) {
    const message = (e as Error).message;
    return { data: dataFor(today, { status: "unreadable", message }, [message]), source: "database", readAt };
  }
}
