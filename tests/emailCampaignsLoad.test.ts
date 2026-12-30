import { describe, expect, it } from "vitest";
import { loadRawData } from "@/lib/emailCampaignsPrototype/load";

// The loader against made-up tables. The fake answers the calls load.ts makes the
// way PostgREST does: eq, like and is on a column or a `detail->>key` path, at
// most 1000 rows an answer, and a failed read as an `error` rather than a throw.

type Row = Record<string, unknown>;
type Answer = { data: Row[] | null; count: number | null; error: { message: string } | null };
type Read = "count" | "page";

const MAX_ROWS = 1000;

const at = (row: Row, path: string) => {
  const [column, key] = path.split("->>");
  return key ? ((row[column] as Row | null)?.[key] ?? null) : (row[column] ?? null);
};

class Query implements PromiseLike<Answer> {
  private columns = "";
  private read: Read = "page";
  private from = 0;
  private to = Infinity;
  constructor(private rows: Row[], private failing?: Read) {}
  select(columns: string, options?: { head?: boolean }) {
    this.columns = columns;
    if (options?.head) this.read = "count";
    return this;
  }
  private keep(test: (row: Row) => boolean) {
    this.rows = this.rows.filter(test);
    return this;
  }
  eq = (path: string, value: string) => this.keep((r) => at(r, path) === value);
  is = (path: string, value: null) => this.keep((r) => at(r, path) === value);
  like = (path: string, value: string) => this.keep((r) => String(at(r, path)).startsWith(value.replace("%", "")));
  order = (column: string) => {
    this.rows = [...this.rows].sort((a, b) => Number(a[column]) - Number(b[column]));
    return this;
  };
  range = (from: number, to: number) => {
    [this.from, this.to] = [from, to];
    return this;
  };
  then<A, B>(ok: (answer: Answer) => A | PromiseLike<A>, no?: (e: unknown) => B | PromiseLike<B>) {
    return Promise.resolve(this.answer()).then(ok, no);
  }
  private answer(): Answer {
    if (this.failing === this.read) return { data: null, count: null, error: { message: `${this.read} failed` } };
    if (this.read === "count") return { data: null, count: this.rows.length, error: null };
    const data = this.rows.slice(this.from, Math.min(this.to + 1, this.from + MAX_ROWS)).map((r) =>
      Object.fromEntries(this.columns.split(",").map((c) => {
        const [name, path = name] = c.split(":");
        return [name, at(r, path)];
      })),
    );
    return { data, count: null, error: null };
  }
}

const event = (id: number, name: string, detail: Row) => ({ id, prospect_id: 7, event: name, occurred_at: "2026-12-28", detail });

async function hitsOf(events: Row[], failing?: Read) {
  const supabase = {
    from: (table: string) => (table === "outreach_events" ? new Query(events, failing) : new Query([])),
  };
  return (await loadRawData(supabase as unknown as Parameters<typeof loadRawData>[0])).hits;
}

describe("Email campaigns loader", () => {
  it("counts a person's opens and clicks and leaves out a machine's", async () => {
    const hits = await hitsOf([
      event(1, "sequenced", { tracking_id: "a" }),
      event(2, "opened", { tracking_id: "a", machine: "seconds after it left" }),
      event(3, "opened", { tracking_id: "a" }),
      event(4, "clicked", { tracking_id: "a", machine: "every link at once" }),
      event(5, "clicked", { tracking_id: "a" }),
      event(6, "opened", { tracking_id: "b", machine: "seconds after it left" }),
    ]);
    expect(hits).toEqual([
      { prospect_id: 7, tracking_id: "a", event: "opened" },
      { prospect_id: 7, tracking_id: "a", event: "clicked" },
    ]);
  });

  it("counts each person's open once when they fill more than one page", async () => {
    const opens = Array.from({ length: 2002 }, (_, i) =>
      event(i + 1, "opened", i % 2 ? { tracking_id: `t${i}`, machine: "seconds after it left" } : { tracking_id: `t${i}` }),
    );
    const hits = await hitsOf(opens);
    expect(hits).toHaveLength(1001);
    expect(new Set(hits!.map((h) => h.tracking_id)).size).toBe(1001);
  });

  it.each(["count", "page"] as const)("fails, rather than showing no opens, when the %s read fails", async (read) => {
    await expect(hitsOf([event(1, "opened", { tracking_id: "a" })], read)).rejects.toMatchObject({
      message: `${read} failed`,
    });
  });
});
