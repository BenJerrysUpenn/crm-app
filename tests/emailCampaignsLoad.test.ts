import { describe, expect, it } from "vitest";
import { loadRawData } from "@/lib/emailCampaignsPrototype/load";

// The loader against made-up tables. The fake answers the calls load.ts makes the
// way PostgREST does: eq, like and is on a column or a `detail->>key` path.

type Row = Record<string, unknown>;
type Answer = { data: Row[]; count: number; error: null };

const at = (row: Row, path: string) => {
  const [column, key] = path.split("->>");
  return key ? ((row[column] as Row | null)?.[key] ?? null) : (row[column] ?? null);
};

class Query implements PromiseLike<Answer> {
  constructor(private rows: Row[], private columns = "") {}
  select(columns: string) {
    this.columns = columns;
    return this;
  }
  private keep(test: (row: Row) => boolean) {
    this.rows = this.rows.filter(test);
    return this;
  }
  eq = (path: string, value: string) => this.keep((r) => at(r, path) === value);
  is = (path: string, value: null) => this.keep((r) => at(r, path) === value);
  like = (path: string, value: string) => this.keep((r) => String(at(r, path)).startsWith(value.replace("%", "")));
  order = () => this;
  range = () => this;
  then<A, B>(ok: (answer: Answer) => A | PromiseLike<A>, no?: (e: unknown) => B | PromiseLike<B>) {
    const data = this.rows.map((r) =>
      Object.fromEntries(this.columns.split(",").map((c) => {
        const [name, path = name] = c.split(":");
        return [name, at(r, path)];
      })),
    );
    return Promise.resolve({ data, count: this.rows.length, error: null }).then(ok, no);
  }
}

const event = (id: number, name: string, detail: Row) => ({ id, prospect_id: 7, event: name, occurred_at: "2026-12-28", detail });

async function hitsOf(events: Row[]) {
  const supabase = { from: (table: string) => new Query(table === "outreach_events" ? events : []) };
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
});
