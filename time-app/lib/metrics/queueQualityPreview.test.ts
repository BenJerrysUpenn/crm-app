// The queue tiles local preview's loader (withers-ventures-home #881):
// loadQueuePreview() reads production through psql in one read-only
// transaction, or draws invented figures. psql is the system boundary, so a
// stand-in psql on PATH reads the session from stdin, records how it was run,
// and answers with invented rows or fails as psql does. Pins that the loader
// reads nothing unless the preview is on, that its session is read-only and
// rolled back with the password kept off the command line, that a failed read
// is said and never drawn as zeros, and that the invented figures show every
// state. Invented names, dates and credentials only.
//
//   npm test        (node --test; Node runs TypeScript directly)

import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { loadAppModule } from "../testing/fakeSupabase.ts";
import { queueTiles } from "./queueQuality.ts";

type PreviewModule = typeof import("./queueQualityPreview.ts");
const { loadQueuePreview } = await loadAppModule<PreviewModule>("lib/metrics/queueQualityPreview.ts");

// Thursday 2030-10-17, midday in New York.
const NOW = new Date("2030-10-17T16:00:00Z");
const PASSWORD = "invented-secret";

// Reads the session from stdin, logs it with its argv and password variable,
// then fails with FAKE_PSQL_FAIL on stderr or prints FAKE_PSQL_ROWS as one line.
const FAKE_PSQL = `#!/usr/bin/env node
const fs = require("node:fs");
const sql = fs.readFileSync(0, "utf8");
fs.appendFileSync(process.env.FAKE_PSQL_LOG, JSON.stringify({ sql, argv: process.argv.slice(2), PGPASSWORD: process.env.PGPASSWORD }) + "\\n");
if (process.env.FAKE_PSQL_FAIL) {
  process.stderr.write(process.env.FAKE_PSQL_FAIL + "\\n");
  process.exit(3);
}
process.stdout.write("BEGIN\\n" + (process.env.FAKE_PSQL_ROWS || "[]") + "\\nROLLBACK\\n");
`;

const saved = Object.fromEntries(
  ["NODE_ENV", "LOCAL_PREVIEW", "DIRECT_DATABASE_URL", "PATH", "FAKE_PSQL_LOG", "FAKE_PSQL_ROWS", "FAKE_PSQL_FAIL"].map((k) => [k, process.env[k]]),
);
let dir: string;
let log: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "queue-tiles-preview-"));
  await writeFile(join(dir, "psql"), FAKE_PSQL);
  await chmod(join(dir, "psql"), 0o755);
  log = join(dir, "psql.log");
  const env = process.env as Record<string, string | undefined>;
  env.NODE_ENV = "development";
  env.LOCAL_PREVIEW = "1";
  env.DIRECT_DATABASE_URL = `postgresql://preview_reader:${PASSWORD}@db.invalid:5432/postgres`;
  env.PATH = `${dir}${delimiter}${saved.PATH ?? ""}`;
  env.FAKE_PSQL_LOG = log;
  delete env.FAKE_PSQL_ROWS;
  delete env.FAKE_PSQL_FAIL;
});

afterEach(async () => {
  const env = process.env as Record<string, string | undefined>;
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  await rm(dir, { recursive: true, force: true });
});

const sessions = async () =>
  (await readFile(log, "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { sql: string; argv: string[]; PGPASSWORD: string });

test("with the preview off the loader refuses and opens no database session", async () => {
  (process.env as Record<string, string | undefined>).NODE_ENV = "production";
  await assert.rejects(loadQueuePreview(false, NOW), /the local preview is off/);
  await assert.rejects(loadQueuePreview(true, NOW), /the local preview is off/);
  assert.deepEqual(await sessions(), []);
});

test("the live read is one read-only transaction, rolled back, with the password never on the command line", async () => {
  await loadQueuePreview(false, NOW);
  const runs = await sessions();
  assert.equal(runs.length, 1);
  const [r] = runs;
  const lines = r.sql.trim().split("\n");
  assert.equal(lines[0], "BEGIN READ ONLY;");
  assert.equal(lines.at(-1), "ROLLBACK;");
  assert.equal(r.PGPASSWORD, PASSWORD);
  assert.ok(!r.argv.some((a) => a.includes(PASSWORD)));
});

test("the live read's counts reach the card, read from the first watched day so every target window is in them", async () => {
  (process.env as Record<string, string | undefined>).FAKE_PSQL_ROWS = JSON.stringify([
    { part: "items", name: "quote_jobs", day: "2030-10-16", n: 7 },
    { part: "over_bar", name: "processes", day: null, n: 1 },
  ]);
  const p = await loadQueuePreview(false, NOW);
  assert.equal(p.source, "database");
  assert.equal(p.data.today, "2030-10-17");
  // Back to Dec 12 2026, the day the sources went live: the targets' first
  // 28 days, long before this chart's first window.
  assert.deepEqual(p.data.queueDays, {
    status: "ok",
    from: "2026-12-12",
    rows: [
      { part: "items", name: "quote_jobs", day: "2030-10-16", n: 7 },
      { part: "over_bar", name: "processes", day: null, n: 1 },
    ],
  });
  assert.match((await sessions())[0].sql, /'2026-12-12'/);
});

test("a live read that fails says why on the card, never zeros", async () => {
  (process.env as Record<string, string | undefined>).FAKE_PSQL_FAIL = "ERROR:  invented failure";
  const p = await loadQueuePreview(false, NOW);
  assert.deepEqual(p.data.queueDays, { status: "unreadable", message: "the read-only query failed: ERROR:  invented failure" });
  assert.deepEqual(p.data.problems, ["the read-only query failed: ERROR:  invented failure"]);
});

test("the invented figures open no database session and show red, amber and green tiles", async () => {
  const p = await loadQueuePreview(true, NOW);
  assert.equal(p.source, "invented");
  assert.equal(p.data.today, "2027-02-15");
  assert.deepEqual(await sessions(), []);
  assert.equal(p.data.queueDays.status, "ok");
  if (p.data.queueDays.status !== "ok") return;
  const states = new Set(queueTiles(p.data.queueDays.rows, p.data.today, 30).map((t) => t.state));
  for (const s of ["red", "amber", "green"] as const) assert.ok(states.has(s), s);
});
