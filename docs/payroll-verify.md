# Verify timesheets (Finance tab)

What the **Finance → Payroll** tab in the time app does, and the rules it holds
timesheets to. Implements §0 and §1 of the payroll pipeline spec
(`docs/specs/payroll-pipeline.md` in `BenJerrysUpenn/bj-finance`, issue #519),
which was recorded live from the 2026-09-23 pay run.

**No AI agents anywhere in this process** (Alina, 2026-09-21). Every judgement
below is either a rule in `time-app/lib/payroll/verify.ts` or a screen that asks
the person, with both options costed before they are shown.

## Where things are

| Piece | Path |
| --- | --- |
| The rulebook (pure, tested) | `time-app/lib/payroll/verify.ts` |
| The pay window | `time-app/lib/payroll/window.ts` |
| Choice rules, submittal snapshot (pure, tested) | `time-app/lib/payroll/choices.ts` |
| The page's order and words (pure, tested) | `time-app/lib/payroll/pageView.ts` |
| Loader shared by the routes | `time-app/lib/payroll/loadVerify.ts` |
| Findings endpoint | `GET /api/payroll/verify?window_end=YYYY-MM-DD` |
| Choices endpoint | `POST` / `DELETE /api/payroll/rulings` |
| Submittal endpoint | `POST /api/payroll/submit` |
| Event shift + punch, one save (from 2026-10-05) | `POST /api/payroll/event-punch`, shape in `time-app/lib/payroll/eventShift.ts` |
| The page | `https://finance.withers-ventures.com/payroll` (`/payroll` on localhost and previews), managers and owners only |
| Solo-close dropdowns | the **Schedule** view, managers and owners only (`components/SoloCloseNights.tsx`) |
| Tests | `time-app/lib/payroll/*.test.ts` — `npm test` |

The rulebook is pure and dependency-free, like `lib/coverage.ts`: the route
loads rows and hands them in, and everything it decides is decided in a module
`node --test` can run with fixtures. Nothing is computed in the browser.

## How the page reads

Top to bottom, in the order a person works. The checks run when the page opens and
when the period changes; "Check again" runs them again.

1. **Pay period and three steps**: Fix timesheets, Check the pay, Submit, each with
   what is left. Each step links to its part of the page.
2. **What holds the run** ("needs a fix", and a choice that names nobody), with its fix form.
3. **Choices** already standing on a default or an answer (older periods only).
4. **The pay table.** A column nobody has a figure in, other than Regular
   hours and Paycheck tips, is named under the table instead of shown, so the wages stay on screen. Open items and flags sit above the figures.
5. **Submit payroll**, or where a submitted run is.
6. **Nothing to do here**: everything resolved by rule, each check closed with its count.

Each check has a plain title and one line on what to do (`checkWords`). The spec's rule
text, punch and shift numbers, and the rows before and after a change are one click away,
under "The exact rule" and "Details". Every finding lands in exactly one part.

## The pay window

Pay periods end every other Sunday, on the cycle through 2026-09-20 (ruled
2026-09-27): 2026-09-20, 10-04, 10-18, 11-01 and so on. A period is the 14 days
ending on one of those Sundays, and the pay date is three days after it (a
Wednesday). The default window is the most recent period that has ended, so on
a period's own last Sunday the one before it is shown. `window_end` must be a
period end: any other day, including the Sunday in the middle of a period, is
refused rather than rounded, by `lib/payroll/window.ts`, by the verify, rulings
and submit routes, and by migration 27's CHECK constraints on `window_end` in
`payroll_run_submittals` and `payroll_rulings`.

QuickBooks' own upcoming-period list is **not** read: its dates are misaligned
with the periods this business runs, and the 2026-09-23 run had to correct both
the period and the pay date by hand on the QBO run screen.

## The three outcomes

Every finding is one of:

- **Resolved by rule** — reported so the person can see what the rule did. Does
  not hold the button.
- **A choice** — code cannot decide. Alina ruled on 2026-09-22 (bj-finance #519)
  that these are **per-case choices made in the app, each with a preselected
  default** (1.9, 3.5, 3.7). The default stands on its own; a manager changes
  it only when the case needs it, and the change is recorded with who and when
  in `payroll_rulings`. From the pay period starting **2026-10-05** none of
  the three is a choice: 1.9 is not asked, and 3.5 and 3.7 are fixes.
  From the pay period starting **2026-10-19** the 3.7 fix is about whether
  baking happened, not who gets the Olo tips.
- **Needs a fix** — the data is wrong and no choice can make it right. Fix it in
  the app and the checks run again. This includes **1.4** (a runaway punch with no
  scheduled shift, or an open punch with no scheduled shift, ruled 2026-09-27)
  and **1.5** (a punch under 25% of its scheduled shift, meaning the person's
  own shift or the one its `shift_id` names, never a 1.10 cover guess): they
  have **no default and no picker** (ruled 2026-09-22, ruling D). The punch is
  corrected on the Timesheets page. From the pay period starting
  **2026-10-05** this also includes a catering event whose crew did not
  punch: one **"Catering crew didn't clock in"** card per event (1.12 and 3.5
  merged, ruled 2026-10-05; the rulebook calls it "crew didn't punch"), with no default payee, and a period with **no
  bake shift worked** (3.7, ruled 2026-10-05, kept 2026-11-02), with no default
  payee either.

**Step 1 reads "done" when there is nothing to fix and every case is answered
by a recorded choice or its default.**

**Fixing a punch from the page** (2026-10-05). A finding a punch can fix
carries a fix form on its card: **edit the punch** (1.1 open punch with a
shift, 1.4 open or runaway punch with no shift, 1.5 short punch) or **add the
missing punch** (1.8 coverage gap, 1.12 a scheduled catering person with no
punch), with the employee, clock-in, clock-out and an optional shift
prefilled from the finding. It saves through the Timesheets routes
(`POST /api/time-entries`, which takes an optional `shift_id`, and
`PATCH /api/time-entries/:id`), so the manager check, RLS and `row_audit`
triggers are the same, and then the checks run again. Times are New York wall
clock whatever the browser's time zone (`nyInputToIso`). Adding a punch on the
person's Catering shift makes them the event's crew.

The "Catering crew didn't clock in" card (from 2026-10-05) carries **one form
per scheduled person with no punch**, each prefilled on their own shift. For
an event with **no Catering shift** on the schedule, its one form saves the
punch **and the event's Catering shift** together (`POST
/api/payroll/event-punch`, `lib/payroll/eventShift.ts`): an unassigned
Catering slot the CRM already made for the deal is filled, otherwise a new
shift is made over the punch's hours in the shape the CRM's catering shift
writer uses (`position = 'Catering'`, `deal_id`, the next `deal_slot`, live).
If the punch is refused, the shift write is undone. Nobody is texted about it.

The "No bake shift on record" card (3.7, from 2026-10-05) carries **one add-punch
form per Pastry Opener shift scheduled in the period that nobody worked**,
prefilled on that shift. With no Pastry Opener shift on the schedule there is
nothing to punch against, so the card says to put the bake shift on the
schedule first and add the punch on the Timesheets page.

## One submittal per run

There is **one submittal for the whole pay run**, not one per case, and **any
manager** can give it (`POST /api/payroll/submit`, the button on the Finance
tab). It is refused until nothing is left to fix. While any 1.4 or 1.5
punch is uncorrected, Submit is disabled and the reason names each punch; the
submit route refuses it (409), and migration 27's trigger refuses it in the
database (`payroll_punch_blockers()`, as migration 35 redefines it). It stores a snapshot of
every case's effective choice, defaults included, in `payroll_run_submittals`.
The payroll sheet (bj-finance `modules/payroll_sheet.py`) will not produce a
keyable sheet until the run is submitted.

**Submittal is final** (ruled 2026-09-22, reworded 2026-09-27). It sends
money, and it cannot be cancelled or undone. It submits and locks the run;
bj-finance's submit chain (below, "The seam to §6") then takes the run to QBO
on the Mac, or, while that chain is switched off, the run is keyed in QBO by
hand:

- **Only after the period ends.** Before the Monday after the period's last
  Sunday the button is disabled and says when it can be submitted. The submit
  route refuses it too (409), and so does migration 27's trigger.
- **A plain confirmation first.** The button opens a confirmation saying that
  submitting is final and cannot be undone; nothing is sent until the manager
  confirms.
- **Once.** There is no re-submittal and no "stale" state. A second submittal,
  an edit or a delete of a submittal is refused by the database.
- **It locks every choice in the period.** A locked case is read-only on the
  Finance tab and on the schedule, and migration 27's trigger refuses any
  insert, change or delete of a choice dated inside a submitted run. The
  trigger dates the case from its key: the night (1.9), the event (3.5), the
  window's last day (3.7).
- **No overlapping runs.** A window sharing a day with a submitted run cannot
  be submitted.

**The seam to §6.** The submittal row is written with
`status = 'submitted_pending_stage'`. bj-finance `modules/qbo_payroll_submit.py`
(#213) reads it on the Mac, once a minute from the runner daemon: it stages the
run in QBO's Run Payroll grid, opens Preview and compares it with the pay table,
presses QBO's Submit only while its switch (`SUBMIT_CONFIRMED_ON`) is set and
QBO lists no paycheck for the run, then saves the paystub PDF to the Drive and
emails it to the store's printer. Nothing in this app starts it or touches QBO;
the app only writes the row. Migration 53 lets the chain write what it did back
onto the row: `status` 'qbo_previewed' (waiting on a person at Preview),
'qbo_submitted', 'qbo_outcome_unknown' (Submit was pressed and QBO did not
confirm it: check QBO), 'qbo_stopped' (stopped before Submit, nothing sent) or
'qbo_paystubs_sent', with `qbo_outcome` in words and `qbo_outcome_at`. Once a
row reads 'qbo_submitted' it only moves on to 'qbo_paystubs_sent', which never
moves, and no qbo_ status goes back to pending. Until migration 53 is applied the chain writes
nothing here and its record on the Mac is the only trace. Once a run is submitted the page
shows this status in words in place of the button (`submittedView`), as of the last check.

**The confirmation says what Submit does** (`submitWarning`): it pays people, the Mac runs the
payroll in QuickBooks, do not run it there as well, and the Mac starts no run after 8 PM New
York the day before the pay date. If bj-finance's switch or cutoff changes, change these words with it.

**Flags** never block; they are shown to the submitter and on the sheet:

- 1.9 — a night paid to the manager who changed its dropdown.
- 3.5 / 3.7 — a crewless catering tip or stranded Olo tip (periods before
  2026-10-05 only) paid to the manager who submitted the run, whether by
  default or by a change.
- 3.4 — an invoice tip that joins to no deal, **from any point in history**
  (ruled 2026-09-22, ruling A). The Finance tab reads these from `held_tips`
  rows with no `deal_id` (migration 26); the payroll sheet lists every one it
  finds in Square.

Choices are keyed by case (`1.9:2026-09-18`, `3.5:deal:25188`,
`3.7:olo:2026-09-20`), not by pay window, so the schedule
(which shows calendar weeks) and the Finance tab write and read the same row.

## The pay table (2026-10-05)

Alina, the first live run: "I need a table that matches QBO for each person."
Above Submit, the page shows the sheet bj-finance `modules/payroll_sheet.py`
built on the Mac, published to `payroll_sheets` (migration 36) by
`modules/payroll_publish.py`. The page computes no pay
(`components/finance/PayTable.tsx`, `lib/payroll/paySheet.ts`):

- one row per person, columns in QBO's Run Payroll order (Regular hours,
  Overtime hours, Paycheck tips, Solo close, Catering premium, Travel
  reimbursement). Two info columns sit among them, never keyed into QBO and
  never in a pay total (2026-10-12): Marketing hours and Marketing cost
  (marketing labour booked toward the 2% marketing obligation), after Catering
  premium. Then the rate and the wages
  (rate × regular + 1.5 × rate × OT, from the sheet; "salary"; or "no rate");
  a totals row;
- each row opens onto its punches (date, in, out, paid-to when cut back,
  hours, the shift it is measured against), week 1 / week 2 hours, tips by
  source (pool, each catering event, Olo), the solo-close nights it earned, and
  how a Catering premium was worked out (`premiumDetailText`);
- the run's solo-close night table, open items and flags.

**The owner's pay table rulings of 2026-11-02:**

- **No Catering hours column.** "I only need Catering premium not catering
  hours." The column and its total are gone. The sheet still computes catering
  hours, because the premium needs them, and the expanded row still shows them.
- **No Catering premium OT column.** "Catering premium OT isn't a thing." QBO has
  no such pay type. A premium for hours worked is part of the overtime rate, so
  overtime weeks still owe extra on it. From the period starting 2026-10-19,
  bj-finance adds that amount into the row's Catering premium, one line, and the
  expanded row says how much (`evidence.premium_base_cents`,
  `evidence.premium_overtime`). That default is the owner's to veto: the
  alternative is to stop paying it. A pay table for an earlier period keeps its
  separate line in `premium_ot`; the expanded row shows it, and a note under the
  table says so when there is one (`separatePremiumOtNote`).
- **Salaried staff have no marketing cost.** This reverses 2026-10-12's salary /
  2,080. From the period starting 2026-10-19 the sheet publishes a salaried row's
  Marketing hours with no dollars, in the row or its total, and raises no finding
  for being salaried. Hourly staff are unchanged. This page computes nothing: a
  pay table built before bj-finance's change keeps showing the old figure until
  it is rebuilt.

Rule and evidence: bj-finance `docs/specs/payroll-pipeline.md` §2.9, §2.10, §5.1.
These land with bj-finance's change, in either order: the sheet keeps `premium_ot`
and `premium_ot_cents` empty and zero so a page that still reads them keeps
working, and this page reads a sheet with or without them.

**Rebuild pay table** (`POST /api/payroll/sheet`) inserts a `queued` row with
the service-role key; the bj-finance runner daemon on the Mac builds it within
a minute (`building`, then `built` or `failed` with the error), and the page
looks again every 8 seconds until it lands. Every build is kept.

**Submit gate.** Submit stays disabled, the first unmet condition shown, until
(a) there is nothing left to fix, (b) a pay table is built for the
period, (c) it has zero open items, and (d) it was built after the latest
change to a punch or shift (from the day before the period to 05:00 the day
after) or a payroll choice for the period (`row_audit`, which migration 36
extends to `payroll_rulings`). The submit route refuses (b)-(d) too, and so
does migration 36's submittal guard.

## The checks

| # | Check | Outcome |
| --- | --- | --- |
| 0.6 | `store_hours` edited inside the window | rule, warning |
| 1.1 | Open punch (`clock_out IS NULL`) with a scheduled shift | **fix** |
| 1.1 | Open punch with **no** scheduled shift | rule → 1.4 |
| 1.2 | Punch over 15h | rule → 1.4 |
| 1.3 | Clock-out within 5s of the same person's next clock-in | rule → 1.4 |
| 1.4 | Truncation — with a shift, cut to the scheduled end | rule |
| 1.4 | Truncation — with **no** shift, or an open punch with no shift | **fix**: correct the punch (no default) |
| 1.5 | Punch under 25% of its scheduled shift (the person's own shift, or the one its `shift_id` names; never a guessed cover) | **fix**: correct the punch (no default) |
| 1.6 | Under 5 min with nothing scheduled | rule: 0 hours, listed |
| 1.7 | Same person, overlapping punches | **fix** |
| 1.8 | Opening hours with no in-store punch running, ≥15 min | rule, warning |
| 1.9 | Solo-close eligible nights only: last in-store clock-out >2h before close, or a solo tail ≥4h with the closer out before 10 PM (2.4 qualifying) | periods before **2026-10-05** only: **choice on the schedule**: pay scheduled closer / pay unpunched manager / skip (**default: skip**). From 2026-10-05: **not asked** (see below) |
| 1.11 | Catering shift with no `deal_id` | rule (a scheduling-time flag) |
| 1.12 | Fewer crew punched than `deals.staff_count` | periods before 2026-10-05: rule, warning (never blocks). From 2026-10-05: a line on the 3.5 card |
| 1.12 | Each person scheduled on an event who did not punch for it, by name | periods before 2026-10-05: rule, warning. From 2026-10-05: on the 3.5 card |
| 1.15 | A punch or shift in a submitted run changed after its submittal | rule, warning (never blocks) |
| 3.4 | Invoice tip with no deal, any date | rule, **flag** (never blocks) |
| 3.5 | Periods starting **2026-10-05** on, **"Catering crew didn't clock in"**: one card per event (a booked event dated in the window, or a deal the window's shifts point at) where somebody scheduled did not punch, or a booked event with no Catering shift at all. From **2026-10-19** a marketing event is exempt (`isMarketingEvent`) | **fix**, no default: add each missing punch on the card (or the shift and punch together). Once the punch exists the tip splits by punches. A crew smaller than `staff_count` with nobody unpunched is not a card |
| 3.5 | Periods before 2026-10-05: booked event in the window that nobody punched for | **choice**: who is paid its tip (**default: the designated tip payee, `DEFAULT_TIP_PAYEE_NAME`**) |
| 3.7 | Periods before 2026-10-05: no Pastry Opener shift worked in an open period | **choice**: who is paid stranded Olo tips (**default: the designated tip payee**); a schedule anomaly (norm ≥ 4 a period) |
| 3.7 | Periods starting **2026-10-19** on, **"No bake shift on record"**: no Pastry Opener shift worked (scheduled AND punched) in an open period | **fix**, no default and no picker: put the bake shift that was worked on the schedule, with the person's punch. About whether baking happened, not the tips: the Olo tips go to the staff who make the cakes either way |
| 3.7 | The period starting **2026-10-05** only, **"No bake shift on record"**: no Pastry Opener shift worked (scheduled AND punched) in an open period | **fix**, no default and no picker: add the Pastry Opener punch (on the card or the Timesheets page). Once it exists the Olo tips split by bake shifts |

**Not reported**: 0.1 pay window,
1.10 cover punches, 1.13 deleted rows and 1.14 name hygiene. They are not
findings and do not count in the summary. The window is still computed by
`window.ts` and shown in the page header, and an unfinished period is still
not ready and cannot be submitted. Blank-`shift_id` punches are still matched
to their own shift or a cover (the 1.10 ladder), because pay depends on it.

**The 2026-10-05 cutover.** For a pay period
that **starts on or after `CREW_PUNCH_REQUIRED_FROM`**
(`time-app/lib/payroll/verify.ts`, 2026-10-05; bj-finance
`modules/payroll_sheet.py` uses the same date). Periods before it keep the old
rules exactly, so the 2026-09-21 to 10-04 run is paid as it was (pinned by a
test). Moving the cutover is a one-line change to that constant.

- **Everyone punches.** A
  catering event whose crew did not punch is a fix with no default, like 1.5,
  shown as **one card per event**, "Catering crew didn't clock in" (key
  `3.5:deal:<id>`), replacing the per-event "1 of 2 crew punched" line and the
  per-person 1.12 lines. Crew is a punch on the event's Catering shift; once
  the punch exists the tip splits by punches, so there is no payee to pick.
  These periods have no crewless-tip picker: `POST /api/payroll/rulings`
  refuses a 3.5 choice.
- **No 1.9.** The store never closes before 10 PM and has no early half days
  (it is closed instead), so a last in-store clock-out before 22:00 is always
  a gap before close: 1.8 reports it and its add-punch form fixes it. The $30
  solo-close bonus is **alone 4h or more and clocked out at or after 22:00**,
  computed from punches only by the payroll sheet. No dropdown and no manager
  pick: the solo-close card on the payroll page stays empty and the rulings
  route refuses a 1.9 choice for these periods. 1.8 is unchanged.
- **No stranded-Olo payee** (these words hold for the period starting
  2026-10-05; from 2026-10-19 nothing is stranded, see the 2026-11-02 cutover
  below). This is an upstream time clock problem: a period with no Pastry
  Opener shift worked is a fix with no default and no picker: the card says no bake shift
  was worked, so any Olo tips for the period have nobody to go to, and asks
  for the Pastry Opener punch. Once the punch exists the Olo tips split by
  bake shifts as normal. This app cannot see the Olo tips (the payroll sheet
  reads them from the Olo workbooks and names the amount), so it asks about
  every open period with no bake shift worked. `POST /api/payroll/rulings`
  refuses a 3.7 choice for these periods.
- **Pickup events are exempt.** A catering event whose `deals.event_type` is
  a pickup (`isPickupEvent`: "Pickup", "Pick up" or "Pick-up", any case) has
  no Catering shift by design and gets no "Catering crew didn't clock in" card.
  "Drop Off" and delivery events still need their crew's punches. A pickup's
  tip, if any, goes to that day's in-store pool on the payroll sheet; this app does not see tips.

**The 2026-11-02 cutover.** For a pay period
that **starts on or after `OLO_AND_MARKETING_RULES_FROM`**
(`time-app/lib/payroll/verify.ts`, 2026-10-19; bj-finance `modules/tips.py` uses
the same date). Periods before it keep their rules and their words exactly
(pinned by tests).

- **Olo tips go to the cake makers, and 3.7 stays.** They go to the staff who
  make the cakes, whether or not a Pastry Opener shift was worked: one payee
  for periods starting 2026-10-19 through 2026-11-16, and from the period
  starting 2026-11-30 a pool split between the two cake makers by hours worked
  (there are no cake opener shifts until summer). The
  card's words cover both, so the 2026-11-30 date lives only in bj-finance,
  which decides who and pays it on the sheet (rule recorded in its
  `docs/specs/payroll-pipeline.md`). The pay table's Olo line shows the sheet's
  own reason (`evidence.olo_evidence`). A period with no bake shift worked is a
  **fix with no default and no picker, holding Submit** (`bakeShiftFix`), about
  whether baking happened. The card tells the reader to put the bake shift that
  was worked on the schedule. What counts as worked is a Pastry Opener shift
  with the person's punch. Counting a punch with no such shift has not been
  ruled on. `POST /api/payroll/rulings` refuses a 3.7 choice.
- **Marketing events are exempt from the crew card.** Marketing events have
  marketing hours and no tips. `isMarketingEvent` reads the shift link, not
  `event_type` alone, because a marketing deal can be typed as anything: a deal
  with a `Marketing` shift linked by `shifts.deal_id` is exempt, and so is
  `event_type` "Marketing Event" (letters only, any case), for an expo not yet
  staffed. A linked Catering shift with somebody on it always keeps the card:
  they are crew or they owe a punch, whatever else is on the deal. An unassigned
  Catering slot does not, since nobody on it owes a punch. Another event's
  Catering shift on the same date does not count either: only this deal's links
  do. Any tip that did land on an exempt deal still surfaces on the payroll
  sheet, which holds a tip with no crew as an open item.

**The two sides move together.** The 3.7 card says the Olo tips go to the staff
who make the cakes on the assumption that the sheet pays them by the same
rule. Merge and deploy this with bj-finance's change, and move the two dates
together: with only this side live, the sheet still names the old payee for a
period with no bake shift; with only the bj-finance side live, the card still
says the Olo tips have nobody to go to, and a marketing deal still gets a card.

The database submittal trigger (migration 27) does not enforce the catering
rule or 3.7; the Submit button and route do.

Notes on the ones that surprise people:

- **1.5 is the only check that can make a day longer.** Every other rule here
  shortens a runaway.
- **1.9's default is skip** (periods before 2026-10-05
  only): no solo-close bonus unless a
  manager picks the scheduled closer or a manager who closed without punching.
  The dropdown is on the schedule, next to the week it happened in. It appears
  **only on solo-close eligible nights**: the last
  in-store clock-out more than 2h before close (1.9), or somebody alone for 4h
  or more who clocked out before 10 PM (2.4 qualifying, which the rule cannot
  pay). Any other night before 10 PM gets no dropdown and no bonus. The payroll
  sheet routes exactly the same nights. A day with no closing time is judged on
  2.4 alone.
- **Catering crew requires a punch.** A person is on an
  event's crew only if they punched for it: a punch on the event's Catering
  shift by `shift_id`, or a manual punch (no `shift_id`) by the person
  scheduled on that shift, on the same date, overlapping it. Scheduled with no
  punch is not crew: 1.12 names them (a block from the period starting
  2026-10-05, never before), and an event nobody punched for is 3.5's
  crewless case. The event's Catering shifts are the ones
  linked by `shifts.deal_id`, or when there are none, the Catering shifts on the
  event date. The payroll sheet in bj-finance uses the same definition for the
  tip split.
- **3.5 cannot see the tip.** The tip arrives on a Square invoice, which this app
  does not read, so it asks about every crewless booked event; the payroll sheet
  applies the pick only where there is a tip.
- **1.15 reports, it never refuses.** Writes to `time_entries` and `shifts` are
  never blocked, even for a submitted period: the clock-in path must not fail,
  and Withers-time closes a forgotten clock-out at the next clock-in. Every
  change to a submitted run's punches or shifts made after its submittal is
  reported to the next run instead, naming the punch or shift, the person and
  who changed it.
- **1.8 and 1.9 read `store_hours` and `store_hours_seasons`.** A season (migration 47)
  replaces the weekly hours from its first day; with none on file the weekly hours apply
  (`storeHoursFor`, `lib/coverage.ts`). For 1.8 a day whose hours nobody has set is
  reported, never judged — hours-not-set is deliberately different from closed,
  the same distinction `lib/coverage.ts` draws for the schedule's Check week button. Both
  rules use open hours (`resolveOpenWindow`), not the staffed hours (`staffedWindow`) the
  button and the coverage reminder measure.
- **Catering, Marketing, Training and Concessions shifts are not in-store**
  (`shift_types.in_store` false). They never cover the store and can never be the
  night's closer.

## Migrations

| Migration | What it is for |
| --- | --- |
| `time-app/supabase/migration_25.sql` | `row_audit` + triggers — 1.15 reads it |
| `time-app/supabase/migration_26.sql` | `profiles.qbo_employee_id`, `profiles.pay_type`, `held_tips` — spec 2.5, 3.6 |
| `time-app/supabase/migration_27.sql` | `payroll_rulings` (per-case choices, locked once their run is submitted) and `payroll_run_submittals` (final; `status` is the §6 seam) |
| `time-app/supabase/migration_28.sql` | extends migration 26's profile guard: an employee cannot change their own `hourly_rate` or `active` either (managers, owners and the service role still can) |
| `time-app/supabase/migration_35.sql` | redefines `payroll_punch_blockers()`: 1.5 measures a punch only against its own shift (explicit or the person's that day), never a 1.10 cover; a person's latest punch, which has no next punch, is not a runaway, so it is tested too |
| `time-app/supabase/migration_36.sql` | `payroll_sheets` (every pay table build and Rebuild request; service-role writes, manager reads, built rows frozen), `payroll_rulings` audited in `row_audit`, and the submittal guard's pay-table condition |
| `time-app/supabase/migration_42.sql` | the `owner` role: `is_manager()` is true for owners, so every manager policy here (rulings, submittals, sheets) admits them, and migration 37's travel-reimbursement guard and payroll views read the owner role; `is_owner()` and a profile guard keep the owner role and owners' rows to owners |
| `time-app/supabase/migration_46.sql` | `labor_paycheck_actuals`: one row per hourly paycheck as QBO Payroll paid it, written from the saved paystub PDFs by bj-finance (`modules.labor_actuals`), and `labor_daily_actuals`: a tied pay period's labor placed on its days (When I Work timesheets before the time app, punches after). Both read by managers only. Nothing in the verify reads them; see README, "Hourly payroll actuals" |
| `time-app/supabase/migration_47.sql` | `store_hours_seasons`: opening hours from a first day until the next season's, which 1.8 and 1.9 read beside `store_hours`; also `concession_events` and `catering_hours_history`, which the verify does not read. See README, "Labor Hours Planning" |
| `time-app/supabase/migration_49.sql` | redefines `travel_reimbursements_payable`, the view payroll pays travel reimbursements from: a Catering Event trip is paid at the lower of the IRS rate and `deal_mileage_cap()`, what its deal's quote charged a mile; every other trip at the IRS rate. Nothing in the verify reads it; see README, "Travel Reimbursements" |
| `time-app/supabase/migration_50.sql` | redefines `deal_mileage_cap()`, which the payable view reads: a quote that charged no mileage, or charged it on a deal with no round-trip miles, caps a Catering Event trip at 0c; the May 2026 quote keys for the Uber flat fee and a stored rate are read. Nothing in the verify reads it; see README, "Travel Reimbursements" |
| `time-app/supabase/migration_52.sql` | redefines `deal_mileage_cap()` again: a quote whose transportation subtotal is $0 caps at 0c before any stored per-mile rate is read, since a quote stores one even when it charges $0. Nothing in the verify reads it; see README, "Travel Reimbursements" |
| `time-app/supabase/migration_58.sql` | a Catering Event trip in the staff member's own car is paid on the deal's stored round-trip miles (`mileage_mode` `'deal'`): a trigger writes `deals.round_trip_miles` to the row on every write before it is Approved and at the Approve, so `travel_reimbursements_payable` (not redefined) pays the deal's miles as approved, at the same cap. Nothing in the verify reads it; see README, "Travel Reimbursements" |
| `time-app/supabase/migration_63.sql` | an Uber or Lyft a staff member paid for (`mileage_mode` `'ride'`, `ride_fare_cents`): redefines `travel_reimbursements_payable` to add the fare to `total_cents` and list it last; a ride's mileage is 0 and needs no Mileage rate. No other row's amounts change. Nothing in the verify reads it; see README, "Travel Reimbursements" |
| `time-app/supabase/migration_53.sql` | `payroll_run_submittals`: the bj-finance submit chain's statuses (`qbo_previewed`, `qbo_submitted`, `qbo_outcome_unknown`, `qbo_stopped`, `qbo_paystubs_sent`), `qbo_outcome` and `qbo_outcome_at`, and a trigger that keeps a submitted run from moving back. See "The seam to §6" |
| `time-app/supabase/migration_66.sql` | `utility_payments` and `approve_utility_payment()`: one landlord water and electric payment per bill, approved once by an owner. See "The utility bill approve link" |

All of these are applied by hand in the Supabase SQL editor, in order, and all are
safe to re-run. Each has a `migration_N_verify.sql` to run afterwards (in a
transaction that rolls back) and a `migration_N_down.sql` that reverses it;
the header of each down script says what data it loses. Roll back in reverse
order: 63, 58, 53, 52, 50, 49, 42, 36, 35, 28, 27, 26, then 25. Migration 43 (the control board,
not payroll; see README) rolls back before 42, whose `is_owner()` its policies call. Until 27
is applied, choices cannot be recorded and the run cannot be submitted.

## Not built yet

Of build items 9.5–9.6 of the spec, the QBO stage and submit and the paystub
PDF to the Drive and the printer are bj-finance `modules/qbo_payroll_stage.py`
and `modules/qbo_payroll_submit.py` (#213); the run summary email and the HP
ePrint receipt (§7.2, §7.4) are not built. Item 9.4, the staged sheet, is bj-finance `modules/payroll_sheet.py`
(bj-finance PR #541), which reads the choices and the submittal recorded here.

## The utility bill approve link

`finance.withers-ventures.com/payroll/utilities/<id>` is where the link in the water and
electric bill email lands. Opening it signed in as an owner **is** the approval: the page
(`components/finance/ApproveUtility.tsx`) posts to `/api/payroll/utilities/<id>/approve`
as it loads. There is no second button. Fetching the link approves nothing, so an email
scanner cannot, and signed out you are sent back to the link after signing in
(`lib/nextPath.ts`).

- The row says what is approved: payee, electric, water, total and the arrive-by date. The
  database freezes them, lets only an owner approve, only from `waiting`, and not after
  `approve_by`. A repeat shows the payment as it is.
- The bill job, which adds the row, emails the link and schedules the payment, belongs in
  withers-ventures-home `agent-chrome/` and is not built yet: until it is, nothing adds a
  row or pays anything. It must write `pressing` before the press that schedules the
  payment. A payment that reached `pressing` is never tried again: it ends `scheduled`, or
  `unknown` until a person has looked in QuickBooks.
- `failed` and `cancelled` are over. Trying again is a new row with a new link.
