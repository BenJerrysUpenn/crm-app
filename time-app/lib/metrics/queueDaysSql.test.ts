// The queue tiles' query (withers-ventures-home #881) lives twice: in
// queueDaysSql.ts, which the local preview runs, and as the body of
// public.metric_queue_days in crm-app supabase/crm/020_queue_metrics.sql.
// They must say the same thing.
//
//   npm test

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { QUEUE_DAYS_SQL } from "./queueDaysSql.ts";

const migration = readFileSync(new URL("../../../supabase/crm/020_queue_metrics.sql", import.meta.url), "utf8");
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

test("crm/020's function body is the query in queueDaysSql.ts, word for word", () => {
  const body = /RETURN QUERY\n([\s\S]*?);\nEND \$fn\$;/.exec(migration);
  assert.ok(body, "crm/020 has a RETURN QUERY body");
  assert.equal(squash(body[1]), squash(QUEUE_DAYS_SQL));
});

test("crm/020 refuses anyone not a manager and is closed to anon", () => {
  assert.match(migration, /IF NOT coalesce\(public\.is_manager\(\), false\) THEN/);
  assert.match(migration, /SECURITY DEFINER/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.metric_queue_days\(date\) FROM PUBLIC, anon;/);
});
