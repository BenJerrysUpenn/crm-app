import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { pgReceiptReminderStore, withPgReceiptReminderStore } from "@/lib/receiptRemindersPg";

// The receipt reminders' real store (lib/receiptRemindersPg.ts) against a real
// Postgres with migration 67 applied. Everything runs in one transaction that is
// rolled back. Skipped unless RECEIPT_REMINDERS_TEST_DSN is set, so CI and a
// plain `npm test` need no database. Point it at a throwaway one
// (time-app/supabase/local/verify.sh shows how to build it), never at production:
//
//   RECEIPT_REMINDERS_TEST_DSN=postgres://... npx vitest run tests/receiptRemindersPg.test.ts

const DSN = process.env.RECEIPT_REMINDERS_TEST_DSN;

describe.skipIf(!DSN)("the receipt reminders' Postgres store", () => {
  let sql: postgres.Sql;
  let ana: string;
  let ben: string;
  beforeAll(async () => {
    sql = postgres(DSN!, { max: 1, prepare: false, onnotice: () => {} });
    await sql`begin`;
    // verify.sh's stand-in for the CRM's deals table has only the columns the migrations use.
    await sql`alter table public.deals
      add column if not exists stage text, add column if not exists event_date text, add column if not exists event_start_time text,
      add column if not exists event_end_time text, add column if not exists company text, add column if not exists venue_name text,
      add column if not exists archived integer`;
    const people = await sql<{ id: string }[]>`select id from public.profiles order by created_at, id limit 2`;
    [ana, ben] = people.map((p) => p.id);
    await sql`update public.profiles set active = false, company_card4 = null, has_car = null`;
    await sql`update public.profiles set active = true, has_car = true, company_card4 = '0001', role = 'employee' where id = ${ana}`;
    await sql`update public.profiles set active = true, role = 'manager' where id = ${ben}`;
  });
  afterAll(async () => {
    await sql`rollback`;
    await sql.end();
  });

  it("reads the crews who have a car, on the events that count", async () => {
    const store = pgReceiptReminderStore(sql);
    let next = 990000;
    const deal = async (stage: string, date: string, archived = 0) =>
      Number((await sql`insert into public.deals (id, stage, event_date, event_start_time, event_end_time, company, venue_name, archived)
        values (${(next += 1)}, ${stage}, ${date}, '15:00', '17:00', ' ', 'Test Hall', ${archived}) returning id`)[0].id);
    const wanted = await deal("Event Complete", "2030-01-02");
    const counted = [wanted, await deal("Closed Marketing Event", "2030-01-02"), await deal("Booked Unpaid", "2030-01-02"), await deal("Booked Paid", "2030-01-02")];
    const others = [await deal("Closed Lost", "2030-01-02"), await deal("Booked Paid", "2030-01-09"), await deal("Booked Paid", "2030-01-02", 1)];
    let slot = 0;
    for (const d of [...counted, ...others])
      for (const who of [ana, ben])
        await sql`insert into public.shifts (employee_id, starts_at, ends_at, published, deal_id, deal_slot)
          values (${who}, '2030-01-02 19:00+00', '2030-01-02 23:00+00', true, ${d}, ${(slot += 1)})`;
    const events = await store.events("2030-01-01", "2030-01-03");
    expect(events.map((e) => e.deal_id)).toEqual(counted);
    expect(events[0]).toEqual({ deal_id: wanted, event_date: "2030-01-02", start_time: "15:00", end_time: "17:00", name: "Test Hall" });
    const shifts = await store.carShifts("2030-01-01T00:00:00Z", "2030-01-04T00:00:00Z");
    expect(new Set(shifts.map((s) => s.employee_id))).toEqual(new Set([ana]));
    expect(shifts).toHaveLength(counted.length + others.length);
    expect(shifts[0]).toMatchObject({ deal_id: wanted, published: true });
    expect(Date.parse(shifts[0].ends_at)).toBe(Date.parse("2030-01-02T23:00:00Z"));
    expect(await store.carShifts("2030-01-02T19:00:01Z", "2030-01-04T00:00:00Z")).toEqual([]);

    expect(await store.forms([])).toEqual([]);
    await sql`insert into public.lyft_ride_reports (profile_id, reason_kind, deal_id, event_label, trip_date, screenshot_paths)
      values (${ben}, 'catering_event', ${wanted}, 'Test', '2030-01-02', array['x'])`;
    expect(await store.forms([wanted])).toEqual([{ deal_id: wanted, profile_id: ben }]);
    await sql`insert into public.travel_reimbursements (profile_id, reason_kind, deal_id, event_label, trip_date, mileage_mode, miles)
      values (${ana}, 'catering_event', ${counted[1]}, 'Test', '2030-01-02', 'typed', 4)`;
    expect(await store.forms([counted[1]])).toEqual([{ deal_id: counted[1], profile_id: ana }]);
  });

  it("reads a shift placed by hand whole, and no shift of someone off the schedule or without a car", async () => {
    const [{ id: cat }] = await sql<{ id: string }[]>`select id from public.profiles where id not in (${ana}, ${ben}) order by created_at, id limit 1`;
    await sql`update public.profiles set active = false, has_car = true where id = ${cat}`;
    for (const who of [ana, ben, cat])
      await sql`insert into public.shifts (employee_id, starts_at, ends_at, position, published)
        values (${who}, '2031-01-02 19:00+00', '2031-01-02 23:00+00', 'Catering', true)`;
    const store = pgReceiptReminderStore(sql);
    const shifts = await store.carShifts("2031-01-02T19:00:00Z", "2031-01-02T19:00:01Z");
    expect(shifts.map((s) => ({ ...s, starts_at: Date.parse(s.starts_at), ends_at: Date.parse(s.ends_at) }))).toEqual([
      { employee_id: ana, starts_at: Date.parse("2031-01-02T19:00:00Z"), ends_at: Date.parse("2031-01-02T23:00:00Z"), position: "Catering", published: true, deal_id: null },
    ]);
    expect(await store.carShifts("2031-01-01T00:00:00Z", "2031-01-02T19:00:00Z")).toEqual([]);
  });

  it("ties a charge to one reminder, and frees it when Slack refuses the post", async () => {
    // claim() opens its own transaction; inside this one it has to be a savepoint.
    const store = pgReceiptReminderStore(new Proxy(sql, { get: (t, k) => (k === "begin" ? nested : Reflect.get(t, k)) }));
    async function nested(fn: (tx: postgres.Sql) => Promise<unknown>) {
      await sql`savepoint claim`;
      try {
        return await fn(sql);
      } catch (e) {
        await sql`rollback to savepoint claim`;
        throw e;
      }
    }
    await sql`insert into public.receipt_charges (charge_key, card4, charged_on, merchant, amount_cents)
      values ('k1', '0001', '2030-01-02', 'Shop', 100), ('k2', '0009', '2030-01-03', 'Shop', 200), ('old', '0001', '2029-01-03', 'Shop', 200)`;
    expect((await store.newCharges("2030-01-01")).map((c) => [c.charge_key, c.charged_on, c.amount_cents, c.reminder_id])).toEqual([["k1", "2030-01-02", 100, null], ["k2", "2030-01-03", 200, null]]);
    expect(await store.cardPeople()).toEqual(expect.arrayContaining([{ id: ana, company_card4: "0001", manager: false }, { id: ben, company_card4: null, manager: true }]));

    const row = (subject_key: string) => ({ kind: "card" as const, subject_key, event_date: null, deal_ids: [], label: "2 card charges", profile_ids: [ana], slack_user_ids: ["U1"], channel_id: "C1" });
    const first = (await store.claim(row("card:k1"), ["k1"]))!;
    expect(await store.claim(row("card:k1"), [])).toBeNull();
    expect(await store.claim(row("card:both"), ["k1", "k2"])).toBeNull(); // k1 is taken, so k2 stays free too
    expect(await store.asked(["card:k1", "card:both"])).toEqual(["card:k1"]);
    expect((await store.newCharges("2030-01-01")).map((c) => c.charge_key)).toEqual(["k2"]);
    await store.drop(first);
    expect(await store.newCharges("2030-01-01")).toHaveLength(2);

    const id = (await store.claim(row("card:k1"), ["k1", "k2"]))!;
    await store.markPosted(id, { post_ts: "1.2", posted_at: "2030-01-04T15:00:00.000Z" });
    expect(await store.claimFollowup(id, "sending", "2030-01-05T15:00:00.000Z")).toBe(true);
    expect(await store.claimFollowup(id, "sending", "2030-01-05T15:00:00.000Z")).toBe(false);
    await store.settleFollowup(id, { followup_outcome: null });
    await store.recordReply(id, { replied_at: "2030-01-05T16:00:00.000Z", reply_by: "Ana", reply_text: "lost it" });
    const [open] = await store.open();
    expect(open).toMatchObject({ id, kind: "card", post_ts: "1.2", followup_outcome: null, profile_ids: [ana], slack_user_ids: ["U1"], deal_ids: [], event_date: null });
    expect(Date.parse(open.replied_at!)).toBe(Date.parse("2030-01-05T16:00:00Z"));
    expect(await store.chargesOf([id])).toHaveLength(2);

    expect(await store.claimFile("F1", id)).toBe(true);
    expect(await store.claimFile("F1", id)).toBe(false);
    await store.settleFile("F1", "sent");
    expect(await store.files([id])).toEqual(["F1"]);
    await store.dropFile("F1");
    expect(await store.files([id])).toEqual([]);

    await store.close(id, "settled", "2030-01-06T15:00:00.000Z");
    expect(await store.open()).toEqual([]);
  });

  it("opens its own connection from the DSN", async () => {
    expect(await withPgReceiptReminderStore(DSN!, (store) => store.migrated())).toBe(true);
  });
});
