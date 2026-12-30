// The queue tiles' query (withers-ventures-home #881) lives twice: in
// queueDaysSql.ts, which the local preview runs, and as the body of
// public.metric_queue_days in crm-app supabase/crm/021_queue_metrics.sql.
// They must say the same thing.
//
//   npm test

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { QUEUE_DAYS_SQL } from "./queueDaysSql.ts";
import { QUEUE_DEFS } from "./queueQuality.ts";

const migration = readFileSync(new URL("../../../supabase/crm/021_queue_metrics.sql", import.meta.url), "utf8");
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

test("crm/021's function body is the query in queueDaysSql.ts, word for word", () => {
  const body = /RETURN QUERY\n([\s\S]*?);\nEND \$fn\$;/.exec(migration);
  assert.ok(body, "crm/021 has a RETURN QUERY body");
  assert.equal(squash(body[1]), squash(QUEUE_DAYS_SQL));
});

test("crm/021 refuses anyone not a manager and is closed to anon", () => {
  assert.match(migration, /IF NOT coalesce\(public\.is_manager\(\), false\) THEN/);
  assert.match(migration, /SECURITY DEFINER/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.metric_queue_days\(date\) FROM PUBLIC, anon;/);
});

test("every item source a queue is counted against is one the query returns rows for", () => {
  // The query's item rows are named by the first column of each stamps branch;
  // pool runs are 'pool:' || job, one name per pool job.
  const stamps = /WITH stamps AS \(([\s\S]*?)\n\),\nitems AS/.exec(QUEUE_DAYS_SQL);
  assert.ok(stamps, "the query has a stamps CTE");
  const named = new Set([...stamps[1].matchAll(/SELECT '([a-z_]+)'/g)].map((m) => m[1]));
  assert.ok(/SELECT 'pool:' \|\| job/.test(stamps[1]), "the query names pool runs by job");
  for (const def of QUEUE_DEFS) {
    const source = def.items?.source;
    if (source == null || source.startsWith("pool:")) continue;
    assert.ok(named.has(source), `${def.queue} is counted against ${source}, which the query never returns`);
  }
});
