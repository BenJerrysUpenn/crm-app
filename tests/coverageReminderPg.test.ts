// The direct-Postgres store's recipient read, through withPgReminderStore, with
// a stand-in for the postgres driver: no database is reached. The stand-in
// answers with the columns the statement selects and no others, and refuses a
// column the tables do not have, as Postgres does. So a column the recipient
// rule needs but the read leaves out shows up here as a missing recipient.
//
// Addresses are fake: this repository is public.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { selectRecipients } from "@/lib/coverageReminder";
import { withPgReminderStore } from "@/lib/coverageReminderPg";

type JoinedRow = Record<string, unknown>;

const db = vi.hoisted(() => ({ people: [] as Record<string, unknown>[] }));

vi.mock("postgres", () => ({
  default: () => {
    const tx = async (strings: TemplateStringsArray) => {
      const selected = /select ([^()]+?)\s+from public\.profiles p\s/.exec(strings.join("?"));
      if (!selected) throw new Error("the stand-in only answers the recipient read");
      const columns = selected[1].split(",").map((c) => c.trim());
      return db.people.map((person) => ({
        row: Object.fromEntries(
          columns.map((c) => {
            if (!(c in person)) throw new Error(`column ${c} does not exist`);
            return [c.slice(c.indexOf(".") + 1), person[c]];
          }),
        ),
      }));
    };
    return { begin: (_mode: string, fn: (sql: typeof tx) => unknown) => fn(tx), end: async () => {} };
  },
}));

// One person as public.profiles p joined to auth.users u.
function onFile(email: string, over: JoinedRow): JoinedRow {
  return {
    "u.email": email,
    "u.banned_until": null,
    "p.role": "manager",
    "p.active": true,
    "p.archived_at": null,
    "p.notif_prefs": {},
    ...over,
  };
}

const recipients = () =>
  withPgReminderStore("postgres://fake", async (store) => selectRecipients(await store.recipientRows()));

const OPTED_IN = { "p.notif_prefs": { schedule_gaps: true } };

beforeEach(() => {
  db.people = [onFile("owner@example.test", { "p.role": "owner", "p.active": false })];
});

describe("the recipient read", () => {
  it("brings back what makes an opted-in manager a recipient", async () => {
    db.people.push(onFile("manager-in@example.test", OPTED_IN), onFile("manager@example.test", {}));
    expect(await recipients()).toEqual(["manager-in@example.test", "owner@example.test"]);
  });

  it("brings back what leaves out an opted-in manager who is off the schedule, archived or banned", async () => {
    db.people.push(
      onFile("off@example.test", { ...OPTED_IN, "p.active": false }),
      onFile("archived@example.test", { ...OPTED_IN, "p.archived_at": "2026-09-01T00:00:00Z" }),
      onFile("banned@example.test", { ...OPTED_IN, "u.banned_until": "2999-01-01T00:00:00Z" }),
    );
    expect(await recipients()).toEqual(["owner@example.test"]);
  });
});
