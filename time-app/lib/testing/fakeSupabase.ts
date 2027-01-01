// A stand-in for the Supabase project, at the HTTP boundary, so route handlers
// can be driven the way a phone drives them. Test support only: nothing under
// app/ or lib/ outside lib/testing imports this.
//
// What is real: the route handler, every lib module it calls, supabase-js and
// @supabase/ssr. What is faked: `fetch` (the network to Supabase) and the
// request's cookies (next/headers, which only exists inside Next's server).
//
// The fake speaks just enough PostgREST for the routes under test (eq / gte /
// lte / is / in filters and not.<filter>, order, limit and offset, single, maybeSingle, a head
// request's exact count, insert and update with return=representation, and the
// database functions in RPC below) and answers /auth/v1/user from the session cookie.
// GoTrue's admin side is the `authUsers` list: create and invite (a new address
// only, as GoTrue refuses a registered one), list, get and update by id (a ban is the
// update's ban_duration), and generate_link (an invite token for a new address
// or one invited that way and not yet confirmed, a magic-link token for a registered one). An id not in that list falls
// back to the `emails` map (emailForUser, lib/notify.ts); an id in neither
// answers 404. Resend's send endpoint is faked too: each email lands in
// `outbox`, and `resendStatus` lets a test make Resend refuse. A Postgres
// function is whatever a test puts in `rpc`, else one of the RPC functions
// below; one in neither answers PGRST202, as hosted PostgREST does before the
// migration that creates it.
// shifts_deal_slot_uidx (migration 29) is enforced: two shifts cannot share a
// (deal_id, deal_slot), and a null in either column never clashes.
// Row Level Security is emulated for time_entries only, with the policies
// migrations 12 and 30 install (supabase/migration_30_verify.sql proves those
// against a real Postgres): anyone signed in reads their own punches, only a
// manager inserts, updates or deletes one through their session, and the
// service role is not held to RLS. travel_reimbursements and lyft_ride_reports
// (migration 37) are read as their policies say: your own, or all for a
// manager. shift_notices and shift_digests (migration 38), and
// availability_notices and availability_digests (migration 48), are the service
// role's alone, and so, for the time app, is quote_jobs. metric_views and
// metric_preferences (migration 39) are a
// manager's own rows only, and two live views of one person cannot share a
// name (23505). control_settings and profile_salaries (migration 43): a
// manager reads, only an owner adds a row, nobody changes or removes one, and
// the row is stamped with the caller and the database clock; concession_events
// (migration 47) the same. store_hours_seasons (migration 47):
// anyone signed in reads, only an owner writes. Every other table is readable
// by any signed-in caller, except deals, which a session reads only as a manager
// (supabase/crm/004_call_desk_perf.sql).
//
// Storage (migration 37's travel-reimbursements bucket) is faked too: signed
// upload URLs, signed read URLs and downloads, under the bucket's policies
// (your own folder; a manager reads all and alone writes under adjustments/).
// Any other origin (Resend, Quo, Google) goes to `external`, which a test sets.

import * as nodeModule from "node:module";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const TIME = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export const SUPABASE_URL = "http://fake-project.supabase.test";
export const ANON_KEY = "fake-anon-key";
export const SERVICE_KEY = "fake-service-role-key";
// The database's now(): what a column default stamps.
export const DB_NOW = "2026-09-28T14:00:00.000Z";

type Row = Record<string, unknown>;
type Caller = { kind: "service" } | { kind: "anon" } | { kind: "user"; id: string };

export type FakeSupabase = {
  tables: Record<string, Row[]>;
  // Runs before each write reaches the "database" (with the table, or
  // "rpc/<name>" for a database function): lets a test move the world
  // underneath the route between its read and its write, as a fob tap would.
  beforeWrite: ((table: string) => void) | null;
  // Columns a migration has not added yet, per table. A write naming one is
  // refused as hosted PostgREST does (PGRST204, "schema cache"), and so is a
  // read whose column list names one (42703); seed the rows without the
  // column too, as select("*") would return them.
  missingColumns: Record<string, string[]>;
  // Tables a migration has not created yet: every request to one is refused
  // as hosted PostgREST does (PGRST205, "schema cache").
  missingTables: string[];
  // Auth users (auth.users), for the admin API. Each has at least id and email.
  authUsers: Row[];
  // When set, every admin update of an auth user (a ban or its lift) answers
  // 422 with this message.
  authUpdateError: string | null;
  // Postgres functions callable through rpc(), by name. A test injects one here
  // to stand in for a migration's function; one absent here and from RPC below
  // answers PGRST202. One that returns a Response answers with it as it is, for
  // what PostgREST says when the function raises.
  rpc: Record<string, (args: Row) => unknown>;
  // Emails sent through Resend (api.resend.com), oldest first.
  outbox: { to: string; subject: string; text: string }[];
  // The HTTP status Resend answers with; anything but 2xx is a refusal.
  resendStatus: number;
  // Storage objects, keyed "<bucket>/<path>". A signed upload URL does not
  // create one; a test puts the bytes here as the browser's upload would.
  storage: Record<string, Uint8Array>;
  // Paths a signed upload URL was minted for, as "<bucket>/<path>".
  signedUploads: string[];
  // Requests to any origin but Supabase's and Resend's. Null: such a request
  // fails the test.
  external: ((request: Request) => Response | Promise<Response>) | null;
  // auth.users emails by user id, for emailForUser (lib/notify.ts), used when
  // the id is not in authUsers. Nobody listed here has an email otherwise, so
  // their notifications go by text or not at all.
  emails: Record<string, string>;
  signIn(userId: string): void;
  // The Cookie header a browser with this session sends (for middleware).
  cookieHeader(): string;
  rows(table: string): Row[];
};

let cookieJar = new Map<string, string>();
let tokens = new Map<string, string>(); // access token -> user id
let fake: FakeSupabase;
// The last id handed out per table. Like an identity column, an id is never
// handed out twice, even after the row holding it is deleted.
let lastId = new Map<string, number>();
function spendIds(table: string, rows: Row[]): number {
  const seen = Math.max(0, lastId.get(table) ?? 0, ...rows.map((r) => (typeof r.id === "number" ? r.id : 0)));
  lastId.set(table, seen);
  return seen;
}
function nextId(table: string, all: Row[]): number {
  const id = spendIds(table, all) + 1;
  lastId.set(table, id);
  return id;
}

// ---- module resolution: the "@/..." alias, extensionless imports, next/* ---
type Resolved = { url: string; shortCircuit?: boolean };
type ResolveHook = (
  specifier: string,
  context: { parentURL?: string },
  next: (specifier: string, context: { parentURL?: string }) => Resolved,
) => Resolved;
type LoadHook = (
  url: string,
  context: object,
  next: (url: string, context: object) => { format?: string; source?: unknown },
) => { format?: string; source?: unknown; shortCircuit?: boolean };
// module.registerHooks is in Node 22.15+, newer than the @types/node this app pins.
const { registerHooks } = nodeModule as unknown as {
  registerHooks: (hooks: { resolve: ResolveHook; load: LoadHook }) => void;
};

// Node strips TypeScript types itself but does not compile JSX, so a component
// (.tsx) under test is transpiled with the app's own TypeScript on the way in.
let typescript: typeof import("typescript") | null = null;
function compileTsx(file: string): string {
  typescript ??= nodeModule.createRequire(import.meta.url)("typescript") as typeof import("typescript");
  return typescript.transpileModule(readFileSync(file, "utf8"), {
    fileName: file,
    compilerOptions: {
      jsx: typescript.JsxEmit.ReactJSX,
      module: typescript.ModuleKind.ESNext,
      target: typescript.ScriptTarget.ES2022,
      verbatimModuleSyntax: false,
    },
  }).outputText;
}

function asTsFile(base: string): string | null {
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

let hooksRegistered = false;
function registerResolveHooks() {
  if (hooksRegistered) return;
  hooksRegistered = true;
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "next/headers") {
        return { url: pathToFileURL(join(TIME, "lib", "testing", "nextHeaders.ts")).href, shortCircuit: true };
      }
      // next/* entry points are CommonJS files without an exports map: name the .js.
      if (/^next\/[a-z-]+$/.test(specifier)) return next(`${specifier}.js`, context);
      const parent = context.parentURL?.startsWith("file:") ? fileURLToPath(context.parentURL) : null;
      if (parent && parent.startsWith(TIME) && !parent.includes("node_modules")) {
        const base = specifier.startsWith("@/")
          ? join(TIME, specifier.slice(2))
          : specifier.startsWith(".")
            ? join(dirname(parent), specifier)
            : null;
        const file = base && asTsFile(base);
        if (file) return { url: pathToFileURL(file).href, shortCircuit: true };
      }
      return next(specifier, context);
    },
    load(url, context, next) {
      if (url.startsWith("file:") && url.endsWith(".tsx")) {
        return { format: "module", source: compileTsx(fileURLToPath(url)), shortCircuit: true };
      }
      return next(url, context);
    },
  });
}

// Imports a module of this app (e.g. "app/api/clock/route.ts") the way Next
// would, against the fake project.
export async function loadAppModule<T>(relPath: string): Promise<T> {
  registerResolveHooks();
  return (await import(pathToFileURL(join(TIME, relPath)).href)) as T;
}

// ---- cookies (read by the fake next/headers) --------------------------------
export function requestCookies() {
  return {
    getAll: () => [...cookieJar].map(([name, value]) => ({ name, value })),
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name)! } : undefined),
    set: (name: string, value: string) => void cookieJar.set(name, value),
  };
}

// ---- the fake PostgREST + GoTrue --------------------------------------------
function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function callerOf(headers: Headers): Caller {
  const token = headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  if (token === SERVICE_KEY) return { kind: "service" };
  const id = tokens.get(token);
  return id ? { kind: "user", id } : { kind: "anon" };
}

function isManager(caller: Caller): boolean {
  if (caller.kind !== "user") return false;
  // public.is_manager() as migration 42 writes it: role in ('manager', 'owner').
  // Spelled out here, not taken from lib/roles.ts, so the stand-in database
  // cannot drift along with the code under test.
  return fake.tables.profiles?.some((p) => p.id === caller.id && ["manager", "owner"].includes(p.role as string)) ?? false;
}

function isOwner(caller: Caller): boolean {
  if (caller.kind !== "user") return false;
  // public.is_owner(), migration 42.
  return fake.tables.profiles?.some((p) => p.id === caller.id && p.role === "owner") ?? false;
}

// Migrations 43 and 47: managers read, owners add, the API never changes or removes a row.
const OWNER_ADDS = ["control_settings", "profile_salaries", "concession_events"];

// Migration 47: everyone signed in reads, only an owner writes.
const OWNER_WRITES = ["store_hours_seasons"];

const OWN_ROWS: Record<string, string> = {
  time_entries: "employee_id",
  travel_reimbursements: "profile_id",
  lyft_ride_reports: "profile_id",
};

// Migration 38: no API role but the service role touches these.
// Migration 48: availability_notices and availability_digests likewise.
// quote_jobs (Catering-Manager's job queue, where the CRM's Recalculate goes):
// no time-app session reads or writes it; the app uses the service role
// (lib/reimbursements/milesRecalc.ts), so a test proves it did.
const SERVICE_ONLY = ["shift_notices", "shift_digests", "availability_notices", "availability_digests", "quote_jobs"];

// Migration 39: a manager's own rows, and only a manager's.
const MANAGER_OWN_ROWS: Record<string, string> = { metric_views: "owner_id", metric_preferences: "owner_id" };

function canRead(table: string, caller: Caller, row: Row): boolean {
  if (caller.kind === "service") return true;
  if (caller.kind === "anon" || SERVICE_ONLY.includes(table)) return false;
  if (OWNER_ADDS.includes(table) || table === "deals") return isManager(caller);
  const managerOwner = MANAGER_OWN_ROWS[table];
  if (managerOwner) return row[managerOwner] === caller.id && isManager(caller);
  const owner = OWN_ROWS[table];
  if (owner) return row[owner] === caller.id || isManager(caller);
  return true;
}

function canWrite(table: string, caller: Caller): boolean {
  if (caller.kind === "service") return true;
  if (caller.kind === "anon" || SERVICE_ONLY.includes(table)) return false;
  if (table === "time_entries") return isManager(caller);
  if (OWNER_ADDS.includes(table) || OWNER_WRITES.includes(table)) return isOwner(caller);
  if (table in MANAGER_OWN_ROWS) return isManager(caller);
  return true;
}

// Migration 39's unique index: one live view per name per person.
function duplicateViewName(all: Row[], row: Row): boolean {
  const key = (r: Row) => String(r.name ?? "").trim().toLowerCase();
  return all.some((r) => r !== row && r.id !== row.id && r.owner_id === row.owner_id && r.archived_at == null && row.archived_at == null && key(r) === key(row));
}

const UNIQUE_VIOLATION = () =>
  json(409, { code: "23505", details: null, hint: null, message: 'duplicate key value violates unique constraint "metric_views_owner_name_live"' });

// Migration 29's plain unique index on shifts (deal_id, deal_slot).
function dealSlotTaken(all: Row[], row: Row): boolean {
  if (row.deal_id == null || row.deal_slot == null) return false;
  return all.some((r) => r !== row && r.id !== row.id && r.deal_id === row.deal_id && r.deal_slot === row.deal_slot);
}

const DEAL_SLOT_VIOLATION = () =>
  json(409, { code: "23505", details: null, hint: null, message: 'duplicate key value violates unique constraint "shifts_deal_slot_uidx"' });

function compare(a: unknown, b: string): number {
  const x = String(a);
  return x < b ? -1 : x > b ? 1 : 0;
}

function matchesOne(cell: unknown, col: string, cond: string): boolean {
  const dot = cond.indexOf(".");
  const op = cond.slice(0, dot);
  const val = cond.slice(dot + 1);
  if (op === "not") return !matchesOne(cell, col, val);
  if (op === "in") {
    const list = val.replace(/^\(|\)$/g, "").split(",").map((v) => v.replace(/^"|"$/g, ""));
    return cell !== null && cell !== undefined && list.includes(String(cell));
  }
  if (op === "ilike" || op === "like") {
    const re = new RegExp(`^${val.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*")}$`, op === "ilike" ? "i" : "");
    return cell != null && re.test(String(cell));
  }
  return (
      op === "eq" ? cell !== null && cell !== undefined && String(cell) === val
      : op === "neq" ? String(cell) !== val
      : op === "is" ? (val === "null" ? cell === null || cell === undefined : String(cell) === val)
      : op === "gte" ? cell != null && compare(cell, val) >= 0
      : op === "lte" ? cell != null && compare(cell, val) <= 0
      : op === "gt" ? cell != null && compare(cell, val) > 0
      : op === "lt" ? cell != null && compare(cell, val) < 0
      : (() => { throw new Error(`fake PostgREST: unsupported filter ${col}=${cond}`); })()
  );
}

/** The top-level parts of an `or=(a.eq.1,b.in.(x,y))` filter. */
function orParts(cond: string): string[] {
  const inner = cond.replace(/^\(|\)$/g, "");
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of inner) {
    if (ch === "," && depth === 0) {
      parts.push(cur);
      cur = "";
      continue;
    }
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    cur += ch;
  }
  return [...parts, cur];
}

function matches(row: Row, params: URLSearchParams): boolean {
  for (const [col, cond] of params) {
    if (["select", "order", "limit", "offset", "on_conflict", "columns"].includes(col)) continue;
    if (col === "or") {
      const any = orParts(cond).some((part) => {
        const dot = part.indexOf(".");
        return matchesOne(row[part.slice(0, dot)], part.slice(0, dot), part.slice(dot + 1));
      });
      if (!any) return false;
      continue;
    }
    if (!matchesOne(row[col], col, cond)) return false;
  }
  return true;
}

// order=col.desc,col2.asc (nulls last either way, as Postgres does for asc).
function sortBy(rows: Row[], order: string): Row[] {
  const keys = order.split(",").map((term) => {
    const [col, dir] = term.split(".");
    return { col, sign: dir === "desc" ? -1 : 1 };
  });
  return [...rows].sort((a, b) => {
    for (const { col, sign } of keys) {
      const x = a[col];
      const y = b[col];
      if (x == null || y == null) {
        if (x == null && y == null) continue;
        return x == null ? 1 : -1;
      }
      const c = typeof x === "number" && typeof y === "number" ? x - y : compare(x, String(y));
      if (c !== 0) return sign * c;
    }
    return 0;
  });
}

function represent(rows: Row[], headers: Headers, status: number): Response {
  if (headers.get("accept")?.startsWith("application/vnd.pgrst.object+json")) {
    if (rows.length !== 1) {
      return json(406, {
        code: "PGRST116",
        details: `The result contains ${rows.length} rows`,
        hint: null,
        message: "JSON object requested, multiple (or no) rows returned",
      });
    }
    return json(status, rows[0]);
  }
  return json(status, rows);
}

const DEFAULTS: Record<string, () => Row> = {
  // Migration 37's column defaults.
  travel_reimbursements: () => ({
    status: "submitted", stops: null, start_at_store: null, end_at_store: null, route_legs: null, tolls_cents: 0, parking_cents: 0, ride_fare_cents: 0,
    mileage_cents_override: null, receipt_paths: [], no_receipt_confirmed: false, rejection_reason: null,
    decided_by: null, decided_at: null, paid_on: null, paid_by: null, receipts_emailed_at: null,
    deal_id: null, event_label: null, event_date: null, reason_note: null,
    submitted_at: DB_NOW, created_at: DB_NOW, updated_at: DB_NOW,
  }),
  travel_reimbursement_adjustments: () => ({ adjusted_at: DB_NOW }),
  // Migration 43.
  control_settings: () => ({ detail: {}, method: null }),
  profile_salaries: () => ({ method: null }),
  // Migration 47.
  concession_events: () => ({ provisional: false, cancelled: false, method: null }),
  lyft_ride_reports: () => ({ filed_at: DB_NOW, emailed_at: null, deal_id: null, event_label: null, event_date: null, reason_note: null }),
  // Migration 39: a saved view is live until archived.
  metric_views: () => ({ position: 0, widgets: [], archived_at: null, created_at: DB_NOW, updated_at: DB_NOW }),
  time_entries: () => ({ clock_in_at: DB_NOW, clock_out_at: null, status: "open", manual: false }),
  // Migration 44's column defaults: a staffing record starts open, each of its steps pending.
  staff_lifecycle: () => ({ status: "open", created_at: DB_NOW, updated_at: DB_NOW, completed_at: null }),
  staff_lifecycle_steps: () => ({ status: "pending", claimed_at: null, attempts: 0, worker_log: null, result: null, completed_by: null, completed_at: null }),
  // Migration 36's column defaults: a new pay table row is a queued request.
  payroll_sheets: () => ({ status: "queued", requested_at: DB_NOW, started_at: null, built_at: null, built_by: null, source_fingerprint: null, open_items: null, error: null, sheet: null }),
};

// ---- database functions (POST /rest/v1/rpc/<name>) ------------------------------
// Each as its migration defines it, reduced to what the routes rely on; the
// SQL itself is proven against Postgres by its migration's _verify.sql.
const RPC: Record<string, (args: Row, caller: Caller) => Response> = {
  // Migration 37: an Adjustment, all or nothing. The row must be as the
  // Approver saw it (updated_at); otherwise nothing is written and it returns null.
  adjust_travel_reimbursement(args, caller) {
    if (!isManager(caller)) {
      return json(403, { code: "42501", details: null, hint: null, message: 'new row violates row-level security policy for table "travel_reimbursement_adjustments"' });
    }
    const row = fake.tables.travel_reimbursements?.find((r) => r.id === args.p_id && r.updated_at === args.p_seen_updated_at);
    if (!row) return json(200, null);
    const column = { mileage: "mileage_cents_override", tolls: "tolls_cents", parking: "parking_cents", ride_fare: "ride_fare_cents" }[String(args.p_field)];
    if (!column) return json(400, { code: "23514", details: null, hint: null, message: "new row violates check constraint" });
    Object.assign(row, { [column]: args.p_new_cents, updated_at: new Date().toISOString() });
    const adjustments = (fake.tables.travel_reimbursement_adjustments ??= []);
    const adjustment: Row = {
      ...DEFAULTS.travel_reimbursement_adjustments(),
      id: adjustments.length + 1,
      reimbursement_id: args.p_id,
      field: args.p_field,
      old_cents: args.p_old_cents,
      new_cents: args.p_new_cents,
      note: args.p_note,
      evidence_path: args.p_evidence_path,
      adjusted_by: (caller as { id: string }).id,
    };
    adjustments.push(adjustment);
    return json(200, { reimbursement: row, adjustment });
  },
  // Migration 38: claim today's 8pm shift summaries. Each person with queued
  // shift notices and no summary yet for p_day gets one: their notices are
  // taken off the queue and returned. Anyone already summarised that day keeps
  // theirs queued for the next day. The service role alone may call it.
  // Migration 48 returns every column of the notice, the queue id first.
  claim_shift_digests(args, caller) {
    if (caller.kind !== "service") {
      return json(401, { code: "42501", details: null, hint: null, message: "permission denied for function claim_shift_digests" });
    }
    const day = String(args.p_day);
    const digests = (fake.tables.shift_digests ??= []);
    const notices = (fake.tables.shift_notices ??= []);
    const due = [...new Set(notices.map((n) => n.employee_id))];
    const fresh = due.filter((e) => !digests.some((d) => d.employee_id === e && d.digest_day === day));
    for (const e of fresh) digests.push({ employee_id: e, digest_day: day, claimed_at: new Date().toISOString() });
    const claimed = notices.filter((n) => fresh.includes(n.employee_id));
    fake.tables.shift_notices = notices.filter((n) => !claimed.includes(n));
    // A set-returning function promises no row order; this one hands the
    // notices back newest first, so a caller that needs them oldest first has
    // to order them itself (by the queue id).
    return json(
      200,
      [...claimed].reverse().map((n) => ({
        id: n.id,
        employee_id: n.employee_id,
        shift_id: n.shift_id ?? null,
        notice: n.notice,
        former_shift_id: n.former_shift_id ?? null,
        starts_at: n.starts_at ?? null,
        ends_at: n.ends_at ?? null,
        position: n.position ?? null,
      })),
    );
  },
  // Migration 48: claim today's availability email for the schedulers. The
  // first claim for p_day records the day and takes the whole queue; any
  // later claim that day returns nothing. The service role alone may call it.
  claim_availability_digest(args, caller) {
    if (caller.kind !== "service") {
      return json(401, { code: "42501", details: null, hint: null, message: "permission denied for function claim_availability_digest" });
    }
    const day = String(args.p_day);
    const digests = (fake.tables.availability_digests ??= []);
    if (digests.some((d) => d.digest_day === day)) return json(200, []);
    digests.push({ digest_day: day, claimed_at: new Date().toISOString() });
    const claimed = fake.tables.availability_notices ?? [];
    fake.tables.availability_notices = [];
    return json(
      200,
      claimed.map((n) => ({ id: n.id, employee_id: n.employee_id, changed_date: n.changed_date ?? null, changed_weekday: n.changed_weekday ?? null })),
    );
  },
};

// ---- Storage ------------------------------------------------------------------
const REIMBURSEMENT_BUCKET = "travel-reimbursements";

/** Migration 37's storage.objects policies, for that bucket; others are open. */
function storageMay(op: "read" | "write", caller: Caller, bucket: string, path: string): boolean {
  if (caller.kind === "service") return true;
  if (caller.kind === "anon") return false;
  if (bucket !== REIMBURSEMENT_BUCKET) return true;
  const folder = path.split("/")[0];
  if (op === "read") return folder === caller.id || isManager(caller);
  return folder === caller.id || (folder === "adjustments" && isManager(caller));
}

function handleStorage(url: URL, method: string, headers: Headers): Response {
  const caller = callerOf(headers);
  const rest = decodeURIComponent(url.pathname.replace(/^\/storage\/v1\//, ""));
  const refuse = () => json(403, { statusCode: "403", error: "Unauthorized", message: "new row violates row-level security policy" });
  let m = /^object\/upload\/sign\/([^/]+)\/(.+)$/.exec(rest);
  if (m && method === "POST") {
    const [, bucket, path] = m;
    if (!storageMay("write", caller, bucket, path)) return refuse();
    fake.signedUploads.push(`${bucket}/${path}`);
    return json(200, { url: `/object/upload/sign/${bucket}/${path}?token=upload-token-${fake.signedUploads.length}` });
  }
  m = /^object\/sign\/([^/]+)\/(.+)$/.exec(rest);
  if (m && method === "POST") {
    const [, bucket, path] = m;
    if (!(`${bucket}/${path}` in fake.storage)) return json(400, { statusCode: "404", error: "not_found", message: "Object not found" });
    if (!storageMay("read", caller, bucket, path)) return json(400, { statusCode: "404", error: "not_found", message: "Object not found" });
    return json(200, { signedURL: `/object/sign/${bucket}/${path}?token=read-token` });
  }
  m = /^object\/([^/]+)\/(.+)$/.exec(rest);
  if (m && (method === "GET" || method === "HEAD")) {
    const [, bucket, path] = m;
    const bytes = fake.storage[`${bucket}/${path}`];
    if (!bytes || !storageMay("read", caller, bucket, path)) {
      return method === "HEAD" ? new Response(null, { status: 400 }) : json(400, { statusCode: "404", error: "not_found", message: "Object not found" });
    }
    return new Response(method === "HEAD" ? null : (bytes as unknown as BodyInit), { status: 200, headers: { "content-type": "application/octet-stream" } });
  }
  throw new Error(`fake Supabase: unexpected storage ${method} ${url.pathname}`);
}

async function handle(url: URL, method: string, headers: Headers, body: string | null): Promise<Response> {
  if (url.pathname.startsWith("/storage/v1/")) return handleStorage(url, method, headers);
  if (url.pathname === "/auth/v1/user") {
    const caller = callerOf(headers);
    if (caller.kind !== "user") return json(401, { code: 401, error_code: "bad_jwt", msg: "invalid JWT" });
    return json(200, { id: caller.id, aud: "authenticated", role: "authenticated", email: `${caller.id}@example.test` });
  }
  // The auth admin API. Staffing uses `authUsers` (invite, list, get, ban via
  // PUT); an id not seeded there falls back to the `emails` map, which is how
  // emailForUser (lib/notify.ts) resolves a user's address. An id in neither
  // answers 404.
  const adminUser = url.pathname.match(/^\/auth\/v1\/admin\/users\/([^/]+)$/);
  if (adminUser) {
    const id = decodeURIComponent(adminUser[1]);
    const user = fake.authUsers.find((u) => u.id === id);
    if (user) {
      if (method === "PUT") {
        if (fake.authUpdateError) return json(422, { code: 422, error_code: "unexpected_failure", msg: fake.authUpdateError });
        const patch = JSON.parse(body ?? "{}") as Row;
        Object.assign(user, patch);
        // GoTrue turns a ban_duration into banned_until: "none" lifts the ban,
        // a Go duration such as "876000h" bans until that long from now.
        if (typeof patch.ban_duration === "string") {
          const hours = parseInt(patch.ban_duration, 10);
          user.banned_until = patch.ban_duration === "none" ? null : new Date(Date.now() + hours * 3600_000).toISOString();
        }
      }
      else if (method !== "GET") throw new Error(`fake Supabase: unexpected ${method} ${url.pathname}`);
      return json(200, user);
    }
    const email = fake.emails[id];
    if (email && method === "GET") return json(200, { id, aud: "authenticated", role: "authenticated", email });
    return json(404, { code: 404, error_code: "user_not_found", msg: "User not found" });
  }
  if (url.pathname === "/auth/v1/admin/users" && method === "GET") {
    return json(200, { users: fake.authUsers, aud: "authenticated" });
  }
  if (url.pathname === "/auth/v1/admin/users" && method === "POST") {
    const { email, password, email_confirm, user_metadata } = JSON.parse(body ?? "{}") as Row;
    if (fake.authUsers.some((u) => u.email === email)) {
      return json(422, { code: 422, error_code: "email_exists", msg: "A user with this email address has already been registered" });
    }
    const user = { id: crypto.randomUUID(), email, password, email_confirmed_at: email_confirm ? DB_NOW : null, user_metadata };
    fake.authUsers.push(user);
    const { password: _never, ...answer } = user;
    return json(200, answer);
  }
  if (url.pathname === "/auth/v1/invite" && method === "POST") {
    const { email, data } = JSON.parse(body ?? "{}") as { email: string; data?: Row };
    if (fake.authUsers.some((u) => u.email === email)) {
      return json(422, { code: 422, error_code: "email_exists", msg: "A user with this email address has already been registered" });
    }
    const user = { id: crypto.randomUUID(), email, user_metadata: data ?? {} };
    fake.authUsers.push(user);
    return json(200, user);
  }
  if (url.pathname === "/auth/v1/admin/generate_link" && method === "POST") {
    const { type, email } = JSON.parse(body ?? "{}") as { type: string; email: string };
    let user = fake.authUsers.find((u) => u.email === email);
    if (type === "invite") {
      if (user && user.email_confirmed_at !== null) return json(422, { code: 422, error_code: "email_exists", msg: "A user with this email address has already been registered" });
      if (!user) {
        user = { id: crypto.randomUUID(), email, email_confirmed_at: null };
        fake.authUsers.push(user);
      }
    } else if (!user) {
      return json(404, { code: 404, error_code: "user_not_found", msg: "User not found" });
    }
    const hashed_token = `hashed-${type}-${String(user.id)}`;
    return json(200, { ...user, action_link: `${SUPABASE_URL}/auth/v1/verify?token=${hashed_token}`, email_otp: "000000", hashed_token, redirect_to: "", verification_type: type });
  }
  const fn = url.pathname.match(/^\/rest\/v1\/rpc\/(\w+)$/)?.[1];
  if (fn) {
    // A test's injected function stands in for a migration's RPC; otherwise one
    // of the module-level RPC functions; otherwise PGRST202, as hosted
    // PostgREST answers before the migration that creates the function.
    const impl = fake.rpc[fn];
    if (impl) {
      const answer = impl(JSON.parse(body ?? "{}") as Row);
      return answer instanceof Response ? answer : json(200, answer);
    }
    const rpc = RPC[fn];
    if (!rpc) {
      return json(404, {
        code: "PGRST202",
        details: null,
        hint: null,
        message: `Could not find the function public.${fn} in the schema cache`,
      });
    }
    fake.beforeWrite?.(`rpc/${fn}`);
    return rpc(JSON.parse(body ?? "{}") as Row, callerOf(headers));
  }
  const table = url.pathname.match(/^\/rest\/v1\/(\w+)$/)?.[1];
  if (!table) throw new Error(`fake Supabase: unexpected ${method} ${url.pathname}`);
  if (fake.missingTables.includes(table)) {
    return json(404, {
      code: "PGRST205",
      details: null,
      hint: null,
      message: `Could not find the table 'public.${table}' in the schema cache`,
    });
  }
  const caller = callerOf(headers);
  // A read of a table no test seeded sees it empty without creating it, so a
  // read-only check leaves fake.tables exactly as it found them.
  const reading = method === "GET" || method === "HEAD";
  const all = fake.tables[table] ?? (reading ? [] : (fake.tables[table] = []));

  if (method === "GET" || method === "HEAD") {
    // A plain column list (no "*", no embeds or aliases) is honoured as
    // PostgREST honours it: a column a migration has not added fails the read
    // (42703), and each row comes back with only the columns named.
    const select = url.searchParams.get("select");
    const named = select && /^[\w\s,]+$/.test(select) ? select.split(",").map((c) => c.trim()).filter(Boolean) : null;
    const unknown = named?.find((c) => fake.missingColumns[table]?.includes(c));
    if (unknown) {
      return json(400, { code: "42703", details: null, hint: null, message: `column ${table}.${unknown} does not exist` });
    }
    let rows = all.filter((r) => canRead(table, caller, r) && matches(r, url.searchParams));
    const order = url.searchParams.get("order");
    if (order) rows = sortBy(rows, order);
    const total = rows.length;
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const limit = url.searchParams.get("limit");
    rows = rows.slice(offset, limit ? offset + Number(limit) : undefined);
    // select(..., { count: "exact", head: true }): no body, the count in Content-Range.
    if (method === "HEAD") {
      return new Response(null, { status: 200, headers: { "content-range": total ? `0-${total - 1}/${total}` : `*/${total}` } });
    }
    if (named) rows = rows.map((r) => Object.fromEntries(named.filter((c) => c in r).map((c) => [c, r[c]])));
    return represent(rows, headers, 200);
  }

  fake.beforeWrite?.(table);

  if (method === "POST" || method === "PATCH") {
    const parsed = JSON.parse(body ?? "null") as Row | Row[] | null;
    const keys = (Array.isArray(parsed) ? parsed : [parsed ?? {}]).flatMap((r) => Object.keys(r));
    const absent = keys.find((k) => fake.missingColumns[table]?.includes(k));
    if (absent) {
      return json(400, {
        code: "PGRST204",
        details: null,
        hint: null,
        message: `Could not find the '${absent}' column of '${table}' in the schema cache`,
      });
    }
  }

  if (method === "POST") {
    if (!canWrite(table, caller)) {
      return json(403, {
        code: "42501",
        details: null,
        hint: null,
        message: `new row violates row-level security policy for table "${table}"`,
      });
    }
    const input = JSON.parse(body ?? "null") as Row | Row[];
    const owner = MANAGER_OWN_ROWS[table];
    if (owner && caller.kind === "user" && (Array.isArray(input) ? input : [input]).some((r) => r[owner] !== caller.id)) {
      return json(403, { code: "42501", details: null, hint: null, message: `new row violates row-level security policy for table "${table}"` });
    }
    if (table === "metric_views") {
      const batch: Row[] = [];
      for (const r of Array.isArray(input) ? input : [input]) {
        const candidate = { archived_at: null, ...r, id: -1 - batch.length };
        if (duplicateViewName([...all, ...batch], candidate)) return UNIQUE_VIOLATION();
        batch.push(candidate);
      }
    }
    if (table === "shifts") {
      const batch: Row[] = [];
      for (const r of Array.isArray(input) ? input : [input]) {
        const candidate = { ...r, id: -1 - batch.length };
        if (dealSlotTaken([...all, ...batch], candidate)) return DEAL_SLOT_VIOLATION();
        batch.push(candidate);
      }
    }
    // upsert(..., { onConflict }): a row matching on the conflict columns is
    // merged into, as Prefer: resolution=merge-duplicates does.
    const conflict = headers.get("prefer")?.includes("resolution=merge-duplicates")
      ? (url.searchParams.get("on_conflict") ?? "id").split(",")
      : null;
    const inserted = (Array.isArray(input) ? input : [input]).map((r) => {
      const same = conflict && all.find((x) => conflict.every((c) => x[c] === r[c]));
      if (same) return Object.assign(same, r);
      const row = { ...(DEFAULTS[table]?.() ?? {}), id: nextId(table, all), ...r };
      // Migration 43's stamp_control_row(): who and when are the database's word.
      if (OWNER_ADDS.includes(table)) Object.assign(row, { recorded_at: DB_NOW, recorded_by: caller.kind === "user" ? caller.id : (r.recorded_by ?? null) });
      all.push(row);
      return row;
    });
    return represent(inserted, headers, 201);
  }

  // Migration 43 grants no UPDATE or DELETE on these to an API role.
  if ((method === "PATCH" || method === "DELETE") && OWNER_ADDS.includes(table) && caller.kind !== "service") {
    return json(403, { code: "42501", details: null, hint: null, message: `permission denied for table ${table}` });
  }

  if (method === "PATCH") {
    // RLS on UPDATE hides the rows the caller may not write; it does not error.
    const patch = JSON.parse(body ?? "{}") as Row;
    const hit = all.filter((r) => canWrite(table, caller) && canRead(table, caller, r) && matches(r, url.searchParams));
    if (table === "metric_views" && hit.some((r) => duplicateViewName(all, { ...r, ...patch }))) return UNIQUE_VIOLATION();
    if (table === "shifts" && hit.some((r) => dealSlotTaken(all, { ...r, ...patch }))) return DEAL_SLOT_VIOLATION();
    for (const r of hit) Object.assign(r, patch);
    // Without .select() the client asks for return=minimal: no rows come back.
    if (!headers.get("prefer")?.includes("return=representation")) return new Response(null, { status: 204 });
    return represent(hit, headers, 200);
  }

  if (method === "DELETE") {
    const hit = all.filter((r) => canWrite(table, caller) && canRead(table, caller, r) && matches(r, url.searchParams));
    fake.tables[table] = all.filter((r) => !hit.includes(r));
    spendIds(table, hit); // a deleted row's id is not handed out again
    // Migration 38: shift_notices.shift_id references shifts ON DELETE CASCADE.
    if (table === "shifts" && fake.tables.shift_notices) {
      const ids = new Set(hit.map((r) => r.id));
      fake.tables.shift_notices = fake.tables.shift_notices.filter((n) => !ids.has(n.shift_id));
    }
    return represent(hit, headers, 200);
  }

  throw new Error(`fake Supabase: unexpected ${method} /rest/v1/${table}`);
}

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (url.href === "https://api.resend.com/emails" && request.method === "POST") {
    // A test that sets `external` captures Resend itself (with attachments and
    // the raw body); only when it does not do the built-in `outbox` capture and
    // `resendStatus` stand in. Delegate before reading the body so `external`
    // still receives an unconsumed request.
    if (fake.external) return fake.external(request);
    const { to, subject, text } = (await request.json()) as { to: string; subject: string; text: string };
    if (fake.resendStatus >= 300) return json(fake.resendStatus, { name: "validation_error", message: "refused" });
    fake.outbox.push({ to, subject, text });
    return json(200, { id: `email-${fake.outbox.length}` });
  }
  if (url.origin !== new URL(SUPABASE_URL).origin) {
    if (fake.external) return fake.external(request);
    throw new Error(`test tried to reach ${url.origin}`);
  }
  const body = request.method === "GET" || request.method === "HEAD" ? null : await request.text();
  return handle(url, request.method, request.headers, body);
}

// A fresh project: the given tables, nobody signed in, fetch pointed at it.
export function startFakeSupabase(tables: Record<string, Row[]>): FakeSupabase {
  process.env.NEXT_PUBLIC_SUPABASE_URL = SUPABASE_URL;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = ANON_KEY;
  process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
  globalThis.fetch = fakeFetch as typeof fetch;
  cookieJar = new Map();
  lastId = new Map();
  tokens = new Map();
  fake = {
    tables: structuredClone(tables),
    beforeWrite: null,
    missingColumns: {},
    missingTables: [],
    authUsers: [],
    authUpdateError: null,
    rpc: {},
    outbox: [],
    resendStatus: 200,
    storage: {},
    signedUploads: [],
    external: null,
    emails: {},
    signIn(userId) {
      const accessToken = `token-for-${userId}`;
      tokens.set(accessToken, userId);
      const session = {
        access_token: accessToken,
        refresh_token: `refresh-for-${userId}`,
        token_type: "bearer",
        expires_in: 3600,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        user: { id: userId, aud: "authenticated", role: "authenticated" },
      };
      const ref = new URL(SUPABASE_URL).hostname.split(".")[0];
      cookieJar.set(`sb-${ref}-auth-token`, JSON.stringify(session));
    },
    cookieHeader() {
      return [...cookieJar].map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join("; ");
    },
    rows(table) {
      return fake.tables[table] ?? [];
    },
  };
  return fake;
}
