# Staffing: adding and offboarding someone from the Team page

Managers and owners add people with **+ Add employee** and end their access with **Offboard**
on their row. Each opens the side panel (`components/StaffingDrawer.tsx`) and leaves a
checklist, a `staff_lifecycle` record with ordered steps. **In progress** at the top of the
page counts the open ones, and the person's row shows how far along theirs is. **Archive**
only hides a person from the list and the schedule; they can still sign in.

| Mode | Who does it |
|---|---|
| `auto` | the app: in the request, or from the five-minute check once its time has come |
| `worker` | a system whose sign-in the agent Chrome holds (Square, QuickBooks). Nothing runs these yet: a manager does them by hand and ticks them |
| `manual` | a manager, by hand, then ticks it |

What a step waits for is in its payload, read in one place (`stepWait` in
`lib/staffing/catalogue.ts`): `after` names steps to finish first, `not_before` is the
instant it may run from, `hold` waits for a manager to say go. An `auto` step runs only when it waits for nothing. A step waiting
for another cannot be ticked; one waiting for its time can, by hand.

A record closes itself once it has steps and every one is done or skipped. A Supabase error
while loading, listing or writing a record or its steps fails the request (a 500, or a 400
while creating them); inside an `auto` step it fails that step, with the message as its result.
If the checklists cannot be read, the Team page still loads and says so.

## The hard rules

- **Never delete a Withers Time user.** `time_entries.employee_id` cascades from `profiles`,
  so deleting a person deletes the hours they worked. Offboarding blocks the login instead.
- **Save, then switch off.** Everything is deactivated rather than deleted, which keeps
  Square sales and QuickBooks payroll history. Slack is on the free plan: messages and files
  older than 90 days are hidden and those over a year old are deleted, whoever wrote them, so
  anything needed is copied out first. A Google account is the one thing
  deleted, so its step is locked until its mail, files and calendar are saved. Google's own
  transfer moves files and calendar and leaves the mail; the mail copy leaves spam, deleted
  mail and Google Chat.
- **Never ask for a Social Security number, date of birth, home address or bank details.** The
  person enters those in QuickBooks Workforce.
- **Final pay comes before Terminated in QuickBooks and before leaving the team list.** Terminated
  first can drop them from the run that pays them; inactive first stops a manager adding a
  missed punch. Final pay cannot be skipped, only ticked, with a note if nothing is owed.

## Add employee

Name and email are required. Also asked: goes by, phone, first day worked, role, and pay (an
hourly rate, or a yearly salary, which only an owner may enter). `full_name` holds the legal
name; `preferred_name` ("goes by") is what the schedule shows.

| Step | Mode | What happens |
|---|---|---|
| `withers_time_invite` | auto | `inviteTeamMember` in `lib/team.ts`, below |
| `salary_record` | auto, with a salary | A `profile_salaries` row from the first day worked, to review in a year |
| `qbo_create_employee` | worker | The payroll record, pay and pay types. The QuickBooks employee id goes to `profiles.qbo_employee_id`, which the payroll sheet matches on |
| `qbo_invite_workforce` | worker, after the record | The Workforce self-setup invite |
| `square_invite` | worker | Their own team member, with the Shift Leader permissions, or General Manager for a manager |
| `slack_invite` | manual | #all-staff-updates and #attendance-chat; managers also #managers-chat |
| `google_group_add` | manual | upennscoops@withers-ventures.com |
| `google_account_add` | manual, managers | A @withers-ventures.com account |
| `yolink_share` | manual | From the phone app |
| `workforce_completed` | manual, after the invite | Sets `profiles.has_workforce`: they can be paid |

A new person's account is created confirmed, with the starter password in `STARTER_PASSWORD`
(Vercel, `time` project), which they change under Account. The password is never written to
the record. With it unset, or for someone who already has an account, they are emailed a
sign-in link, which works once, for 7 days, and not while their login is blocked or they are off
the schedule (`profiles.active` false, which includes everyone archived; `lib/inviteLink.ts`). The
emails need `RESEND_API_KEY`; without it Supabase sends the first invite, whose link lasts about an
hour, and refuses an existing address (`lib/authLinks.ts`).

**Someone coming back:** add them again with the same email. That lifts the login block, takes
them off the archived list, clears their last day, and stops an offboarding still open for them.
Left on Hourly with no rate, their pay type stays as it was.

## Offboard

Last day, reason, note, and when to block the sign-in: the night of the last day, now (someone
let go on the spot), or not yet, which leaves a **Block now** button on the checklist. Someone
already archived can be offboarded too, and keeps their archived date. Someone whose setup is
unfinished can be offboarded from the same row; that stops their setup checklist.

| Step | Mode | What happens |
|---|---|---|
| `shifts_release` | auto, at once | Records `last_day`; their shifts after it become open shifts |
| `sign_in_block` | auto, 3am after the last day, at once, or when a manager presses Block now | Bans the login for 100 years, ends their sessions (`revoke_user_sessions`), role to employee |
| `handover` | manual | Before they go: work files in their own accounts, ride receipts, the company card off their ride apps |
| `papers` | manual | Offer letter, resignation or termination note, I-9, certificates |
| `square_deactivate` | worker, from 3am after the last day (at once when the block is now) | Deactivate |
| `slack_deactivate` | manual | Search by name; one person can have two accounts |
| `google_group_remove` | manual | Out of the group |
| `google_data_save` | manual, for a manager or a company address | Mail copied and counted, files and calendar transferred, new mail redirected |
| `google_account_delete` | manual, after the save | Google can restore it for 20 days |
| `yolink_remove` | manual | From the phone app |
| `emails_check` | manual | No automatic email still goes to their address |
| `permits_check` | manual | No permit or license still names them |
| `final_pay` | manual | Every hour through the last day, submitted |
| `qbo_terminate` | manual, after final pay | Status Terminated with the last day |
| `mark_inactive` | auto, after the sign-in block and final pay | Inactive and archived; any shift given to them since is opened |

3am, because someone closing on their last day still has to clock out. The five-minute check
(`runDueOffboardings`, called by `/api/cron/missed-clockins`) runs the `auto` steps of open
offboardings that are ready. Each failure there is named in the check's `offboardingError`,
which fails that run. Once a step has failed three times, a manager's tries included, the check
leaves it for **Try again** on the Team page.

**Stop offboarding** cancels the checklist. A login already blocked stays blocked until the
person is added again.

Owners follow `canEditProfile` in `lib/roles.ts`: only an owner may offboard or re-invite an
owner, or give the owner role. The routes refuse before a record is created, and running,
ticking or unticking a step, or stopping or reopening the checklist, refuses again. Nobody can offboard themself, or start a second offboarding for
someone already leaving.

## API

All manager-only, all service-role writes after the check, all `no-store`.

- `POST /api/staffing` body `{ kind: "onboarding" | "reinvite" | "offboarding", ...form }` creates the record and runs the `auto` steps that are ready. `systems` limits it to some of `square`, `slack`, `qbo`, `google`. `reinvite` has no button on the page.
- `POST /api/staffing/:id/run` runs or retries the `auto` steps that are ready; `{ release: key }` first lets go of one held for a manager.
- `PATCH /api/staffing/:id/steps/:key` body `{ note?, skipped?, qbo_employee_id? }` ticks a step; `{ reopen: true }` unticks it.
- `PATCH /api/staffing/:id` body `{ status: "cancelled" | "open" }`.
- `POST /api/profiles` adds a person without a checklist, through the same `lib/team.ts`.

Tables: `supabase/migration_44.sql`.
