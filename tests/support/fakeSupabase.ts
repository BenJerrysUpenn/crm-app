// A small in-memory stand-in for the supabase-js query builder: enough of
// select / insert / update / delete with eq, is, not-is-null, not-in, in, like,
// an or of likes or ilikes, lt and gt filters, order, and maybeSingle for the event-change store to
// run against real rows. A filter that is not implemented throws, so a store that
// starts using one fails loudly instead of matching everything.

type Row = Record<string, unknown>;
type Filter = (r: Row) => boolean;

export type FakeDb = {
  tables: Record<string, Row[]>;
  /** table -> message: the next write to that table fails with it. */
  failWrites: Record<string, string>;
  /** table -> message: the next read of that table fails with it. */
  failReads: Record<string, string>;
  /** table -> how many reads of it succeed before failReads applies. */
  failReadsAfter: Record<string, number>;
  /**
   * table -> columns it does not have: an update naming one is refused with
   * PostgREST's PGRST204, as a database short of a migration answers.
   */
  missingColumns: Record<string, string[]>;
  nextId: Record<string, number>;
  /** Tables the database does not have yet: every call answers PostgREST's PGRST205. */
  missingTables?: string[];
  /** table -> Postgres error code: the next insert into it fails with that code. */
  failInsertCodes?: Record<string, string>;
};

type FakeError = { message: string; code?: string };

export function makeFakeDb(): FakeDb {
  return { tables: {}, failWrites: {}, failReads: {}, failReadsAfter: {}, missingColumns: {}, nextId: {} };
}

function likeFilter(col: string, pattern: string): Filter {
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*");
  const re = new RegExp(`^${escaped}$`);
  return (r) => typeof r[col] === "string" && re.test(r[col] as string);
}

// ILIKE: % and _ are wildcards, case is ignored, and nothing is trimmed.
function ilikeFilter(col: string, pattern: string): Filter {
  const escaped = pattern
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/%/g, ".*")
    .replace(/_/g, ".");
  const re = new RegExp(`^${escaped}$`, "i");
  return (r) => typeof r[col] === "string" && re.test(r[col] as string);
}

// A PostgREST list or or= operand: a bare value, or one in double quotes with
// no double quote inside it. Anything else is a request PostgREST would refuse,
// so it throws.
function unquote(value: string): string {
  const quoted = /^"([^"]*)"$/.exec(value);
  if (quoted) return quoted[1];
  if (value.includes('"')) throw new Error(`fake supabase: malformed value ${value}`);
  return value;
}

function builder(db: FakeDb, table: string) {
  const filters: Filter[] = [];
  let op: "select" | "update" | "delete" | "insert" = "select";
  let patch: Row = {};
  let inserted: Row[] = [];
  let returning = false;
  let orderBy: { col: string; asc: boolean } | null = null;
  let countOnly = false;
  let limitTo: number | null = null;

  const rows = () => (db.tables[table] ??= []);

  function run(): { data: unknown; error: FakeError | null } {
    if (db.missingTables?.includes(table)) {
      return {
        data: null,
        error: { code: "PGRST205", message: `Could not find the table 'public.${table}' in the schema cache` },
      };
    }
    if (op === "insert" && db.failInsertCodes?.[table]) {
      const code = db.failInsertCodes[table];
      delete db.failInsertCodes[table];
      return { data: null, error: { code, message: `insert failed with ${code}` } };
    }
    if (op === "update") {
      const missing = (db.missingColumns[table] ?? []).find((c) => c in patch);
      if (missing) {
        return {
          data: null,
          error: { code: "PGRST204", message: `Could not find the '${missing}' column of '${table}' in the schema cache` },
        };
      }
    }
    if (op === "select" && db.failReads[table] && db.failReadsAfter[table] > 0) {
      db.failReadsAfter[table] -= 1;
    } else if (op === "select" && db.failReads[table]) {
      const message = db.failReads[table];
      delete db.failReads[table];
      return { data: null, error: { message } };
    }
    if (op !== "select" && db.failWrites[table]) {
      const message = db.failWrites[table];
      delete db.failWrites[table];
      return { data: null, error: { message } };
    }
    if (op === "insert") {
      for (const r of inserted) {
        const id = (db.nextId[table] = (db.nextId[table] ?? 1000) + 1);
        rows().push({ id, ...r });
      }
      return { data: returning ? rows().slice(-inserted.length) : null, error: null };
    }
    const matched = rows().filter((r) => filters.every((f) => f(r)));
    if (op === "update") {
      for (const r of matched) Object.assign(r, patch);
      return { data: returning ? matched.map((r) => ({ ...r })) : null, error: null };
    }
    if (op === "delete") {
      db.tables[table] = rows().filter((r) => !matched.includes(r));
      return { data: null, error: null };
    }
    // select(cols, { count: "exact", head: true }): the count and no rows.
    if (countOnly) return { data: null, error: null, count: matched.length } as never;
    const out = matched.map((r) => ({ ...r }));
    if (orderBy) {
      const { col, asc } = orderBy;
      out.sort((a, b) => (String(a[col]) < String(b[col]) ? -1 : 1) * (asc ? 1 : -1));
    }
    return { data: limitTo === null ? out : out.slice(0, limitTo), error: null };
  }

  const b = {
    select(_cols?: string, opts?: { count?: "exact"; head?: boolean }) {
      if (op !== "select") returning = true;
      if (opts?.head) countOnly = true;
      return b;
    },
    insert(r: Row | Row[]) {
      op = "insert";
      inserted = Array.isArray(r) ? r : [r];
      return b;
    },
    update(p: Row) {
      op = "update";
      patch = p;
      return b;
    },
    delete() {
      op = "delete";
      return b;
    },
    eq(col: string, v: unknown) {
      // SQL's `col = NULL` is never true: a store that means "is null" has to
      // say is(), as PostgREST requires. Matching null here would hide that.
      filters.push((r) => v !== null && r[col] === v);
      return b;
    },
    is(col: string, v: null) {
      if (v !== null) throw new Error("fake supabase: is() only supports null");
      filters.push((r) => r[col] == null);
      return b;
    },
    in(col: string, vs: unknown[]) {
      filters.push((r) => vs.includes(r[col]));
      return b;
    },
    not(col: string, operator: string, v: unknown) {
      if (operator === "in" && typeof v === "string" && /^\(.*\)$/.test(v)) {
        const excluded = v.slice(1, -1).split(",").map(unquote);
        filters.push((r) => r[col] != null && !excluded.includes(String(r[col])));
        return b;
      }
      if (operator !== "is" || v !== null) throw new Error("fake supabase: not() only supports is null and in");
      filters.push((r) => r[col] != null);
      return b;
    },
    like(col: string, pattern: string) {
      filters.push(likeFilter(col, pattern));
      return b;
    },
    or(expression: string) {
      const alternatives = expression.split(",").map((part) => {
        const like = /^(\w+)\.(i?like)\.(.+)$/.exec(part);
        if (!like) throw new Error(`fake supabase: or() only supports like and ilike, got ${part}`);
        const value = unquote(like[3]);
        return like[2] === "ilike" ? ilikeFilter(like[1], value) : likeFilter(like[1], value);
      });
      filters.push((r) => alternatives.some((matches) => matches(r)));
      return b;
    },
    // lt and gt compare instants: every column they are used on is a timestamp.
    lt(col: string, v: string) {
      filters.push((r) => Date.parse(String(r[col])) < Date.parse(v));
      return b;
    },
    gt(col: string, v: string) {
      filters.push((r) => Date.parse(String(r[col])) > Date.parse(v));
      return b;
    },
    limit(n: number) {
      limitTo = n;
      return b;
    },
    order(col: string, opts?: { ascending?: boolean }) {
      orderBy = { col, asc: opts?.ascending !== false };
      return b;
    },
    async maybeSingle() {
      const { data, error } = run();
      return { data: Array.isArray(data) ? data[0] ?? null : null, error };
    },
    async single() {
      const { data, error } = run();
      const found = Array.isArray(data) ? data : [];
      if (!error && found.length !== 1) throw new Error(`fake supabase: single() got ${found.length} rows`);
      return { data: found[0] ?? null, error };
    },
    then<T>(resolve: (v: { data: unknown; error: FakeError | null }) => T, reject?: (e: unknown) => T) {
      try {
        return Promise.resolve(run()).then(resolve, reject);
      } catch (e) {
        return reject ? Promise.resolve(reject(e)) : Promise.reject(e);
      }
    },
  };
  return b;
}

export function fakeClient(db: FakeDb, user: () => { id: string; email?: string } | null) {
  return {
    auth: { getUser: async () => ({ data: { user: user() } }) },
    from: (table: string) => builder(db, table),
  };
}
