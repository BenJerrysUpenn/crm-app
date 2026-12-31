// Staff to Slack users, for the bots that @mention them: the cash count
// (lib/cashCount), the cake orders (lib/cakeOrders) and the receipt reminders
// (lib/receiptReminders).

import type { Addressee } from "./cashCount/message";
import type { Person } from "./cashCount/store";
import type { SlackAnswer, SlackUser } from "./cashCount/slack";

export type PeopleStore = { people(ids: string[]): Promise<Person[]> };
export type PeopleSlack = {
  userByEmail(email: string): Promise<SlackAnswer<SlackUser>>;
  users(): Promise<SlackAnswer<SlackUser[]>>;
};

export type Resolved = Addressee & { slackId: string };

const norm = (s: string | null | undefined) => (s ?? "").normalize("NFKD").replace(/\s+/g, " ").trim().toLowerCase();

/** How someone is named when they are not matched to a Slack user. */
const shownName = (p: Person | undefined) => p?.preferred_name?.trim() || p?.full_name?.trim() || "Team";

/**
 * Matches staff to Slack users: by the email they sign in to the time app
 * with (users.lookupByEmail), else by name when exactly one Slack member has
 * that full name or display name. Someone who matches neither is addressed by
 * name, without a mention.
 */
export class PeopleResolver {
  private directory: SlackUser[] | null | undefined;
  private store: PeopleStore;
  private slack: PeopleSlack;
  constructor(store: PeopleStore, slack: PeopleSlack) {
    this.store = store;
    this.slack = slack;
  }

  /** Names and sign-in emails. A failed read leaves everyone unnamed rather than holding up the message. */
  private async names(ids: string[]): Promise<Map<string, Person>> {
    try {
      return new Map((await this.store.people(ids)).map((p) => [p.id, p]));
    } catch {
      return new Map();
    }
  }

  private async users(): Promise<SlackUser[]> {
    if (this.directory !== undefined) return this.directory ?? [];
    try {
      const got = await this.slack.users();
      this.directory = got.ok ? got.value : null;
    } catch {
      this.directory = null;
    }
    return this.directory ?? [];
  }

  async forProfiles(ids: string[]): Promise<Resolved[]> {
    const names = await this.names(ids);
    const out: Resolved[] = [];
    for (const id of ids) {
      const p = names.get(id);
      let slackId = "";
      const email = p?.email;
      if (email) {
        try {
          const got = await this.slack.userByEmail(email);
          if (got.ok && !got.value.deleted) slackId = got.value.id;
        } catch {
          /* fall through to the name match */
        }
      }
      if (!slackId) {
        const wanted = [norm(p?.full_name), norm(p?.preferred_name)].filter(Boolean);
        const hits = (await this.users()).filter(
          (u) =>
            !u.deleted &&
            !u.is_bot &&
            [u.real_name, u.profile?.real_name, u.profile?.display_name].some((n) => n && wanted.includes(norm(n))),
        );
        if (hits.length === 1) slackId = hits[0].id;
      }
      out.push({ slackId, token: slackId ? `<@${slackId}>` : shownName(p) });
    }
    return out;
  }

  async fromRow(row: { profile_ids: string[]; slack_user_ids: string[] }): Promise<Resolved[]> {
    const names = await this.names(row.profile_ids);
    return row.profile_ids.map((id, i) => {
      const slackId = row.slack_user_ids[i] ?? "";
      return { slackId, token: slackId ? `<@${slackId}>` : shownName(names.get(id)) };
    });
  }

  /** The name of a Slack user, for quoting what they wrote. */
  async nameOf(slackId: string): Promise<string> {
    const u = (await this.users()).find((x) => x.id === slackId);
    return u?.profile?.real_name?.trim() || u?.real_name?.trim() || "Someone";
  }
}
