# Withers Time: build and hosting guide

A start-to-finish guide for standing up the geolocation time clock + scheduling app on top of the **same** Supabase database the CRM already uses, served at `time.withers-ventures.com`. Written for someone doing this for the first time.

---

## The map (read this once, then forget it)

This is the same shape as the CRM. Three things live in three places and talk over the internet:

1. **Supabase** holds the data and runs the logins. It's the exact same project the CRM uses, already live. You're adding a few new tables to it and a handful of employee accounts.
2. **The app** is the time clock Claude wrote. It's a bundle of files sitting in a `time-app` folder inside your existing `crm-app` code. It needs somewhere to be served from. That somewhere is Vercel, as a **second project** separate from the CRM.
3. **The browser** (your phone, your staff's phones) loads the app from Vercel, then talks straight to Supabase.

No server to rent or babysit. One repo on GitHub, two Vercel projects pointing at two folders, two domains. The CRM at `crm.withers-ventures.com` is untouched. This new one lives at `time.withers-ventures.com`.

**The one rule that actually matters for safety:** this app uses one extra key the CRM didn't, the Supabase **service role key**. It's a master key that bypasses every security rule. It goes into Vercel as a plain (not `NEXT_PUBLIC_`) environment variable so it stays server-side only, and it must NEVER be hardcoded into the app or given a `NEXT_PUBLIC_` name, because anything `NEXT_PUBLIC_` is downloadable by anyone who visits the site. Keep that one line clean and you avoid the only mistake here that can actually hurt you.

---

## Part 1: Supabase prep

You'll do three things: run the database setup, make yourself a manager, and grab the keys.

### 1a. Run the schema (creates the tables and the locks)

The CRM already has Row Level Security turned on. This app adds its own tables (`profiles`, `locations`, `shifts`, `time_entries`, `notifications`, `availability`) and their own security policies in one script. Employees will only ever see their own data; managers see everything. That's all baked into the script.

1. Go to [supabase.com](https://supabase.com), open your project (the same one the CRM uses).
2. Left sidebar, click **SQL Editor**, then **New query**.
3. Open the file `time-app/supabase/migration.sql` from the code, copy the whole thing, paste it into the editor, and click **Run**.
4. It should say success. This creates every table, every security policy, a trigger that auto-creates a profile row whenever you add a new user, and it seeds one default store location you'll fix in Part 6.

You only run this once.

### 1b. Make yourself a manager

Everyone starts as an `employee`. You need to be a `manager` to see the schedule builder, team page, and everyone's timesheets.

1. Still in the SQL Editor, **New query**.
2. Paste this, swapping in your email, and **Run**:

```sql
update public.profiles set role = 'manager'
where id = (select id from auth.users where email = 'you@withers-ventures.com');
```

### 1c. Get the two public keys (same as the CRM)

The app needs the same two values the CRM uses.

1. Left sidebar, click **Settings** (gear icon), then **API Keys**.
2. Copy the **Publishable key** (starts `sb_publishable_`). Browser-safe; RLS is what makes it safe.
3. Click **Settings**, then **Data API**, and copy the **Project URL** (`https://....supabase.co`).

If you still have these from setting up the CRM, they're identical. You can reuse them.

### 1d. Get the service role key (new for this app)

This is the extra master key. It lets the missed-clock-in cron job read across all employees and look up email addresses.

1. Same **Settings → API Keys** screen.
2. Find the **service_role** key (under the secret/legacy keys section). Click to reveal, copy it.
3. Treat this like the master credential in `_secrets`. It goes into Vercel in Part 4 as a non-`NEXT_PUBLIC_` variable and nowhere else. Never paste it into code.

Keep all three values handy for Part 4.

---

## Part 2: The app already exists

Unlike the CRM, you don't need to prompt Claude from scratch. The app is already written and sitting in your code at `withers-crm/time-app/`. Skip straight to getting it on GitHub and Vercel.

If you ever want to change it, open a chat, point at the `time-app` folder, and describe the change.

---

## Part 3: GitHub (where the code lives)

The time app lives **inside the same repo as the CRM** (`crm-app`), in the `time-app` subfolder. So if the CRM is already on GitHub, the time app comes along with it the next time you push.

### If the CRM is already on GitHub (most likely)

1. Open **GitHub Desktop**. It will already show the `time-app` folder as a pile of new changes.
2. Type a short summary like `Add time clock app`, click **Commit to main**, then **Push origin**.
3. Done. The code is on GitHub. Don't worry that it's mixed in with the CRM; Vercel only looks at the folder you tell it to.

### If you used drag-and-drop before

Drag the `time-app` folder into the existing repo on github.com (the **Add file → Upload files** button). Skip the `node_modules` and `.next` folders if they appear; they're huge and rebuilt automatically.

---

## Part 4: Vercel (a second project)

The CRM is one Vercel project. The time app is a **separate Vercel project** that happens to read from the same repo but a different folder. This is the one step that's genuinely different from the CRM guide, and it's a single setting.

1. Go to [vercel.com](https://vercel.com), open your dashboard, click **Add New**, then **Project**.
2. Find the same `crm-app` repo you imported for the CRM and click **Import**. (Yes, the same repo. That's fine.)
3. **The important setting:** expand **Root Directory** and set it to `time-app`. This is what tells Vercel "build the folder, not the CRM." Get this right and everything else just works.
4. Vercel detects Next.js. Leave the build settings alone.
5. **Before you deploy**, expand **Environment Variables** and add these:

   | Name | Value | Notes |
   | --- | --- | --- |
   | `NEXT_PUBLIC_SUPABASE_URL` | your Project URL | from Part 1c |
   | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | your publishable key | from Part 1c |
   | `SUPABASE_SERVICE_ROLE_KEY` | your service role key | from Part 1d. **No `NEXT_PUBLIC_` prefix.** It also signs invite links, so changing it voids the unused ones (**Resend invite** makes a new one). |
   | `CRON_SECRET` | any random string you make up | e.g. mash the keyboard. Protects the cron job. |

   The email and SMS variables (`RESEND_API_KEY`, `QUO_*`) are optional. Leave them out for now; notifications still show up in the app's bell. You add those later in Part 7.

6. Click **Deploy**. Wait a minute or two. Vercel gives you a temporary address like `withers-time.vercel.app`. Open it on your phone, log in with your account, and you should land on the clock-in screen.

From now on, every push to GitHub redeploys **both** projects automatically. You never restart anything.

---

## Part 5: DNS (point the subdomain)

You own `withers-ventures.com`, so `time.` is yours for free. The CRM proved the pattern; this is the same move with a different word.

### 5a. Tell Vercel about the subdomain

1. In Vercel, open the **time** project, click **Settings**, then **Domains**.
2. Type `time.withers-ventures.com` and click **Add**.
3. Vercel shows a **CNAME** record: a **Name** (`time`) and a **Value** (something like `cname.vercel-dns.com`). Copy the Value exactly. Leave the tab open.

### 5b. Add the record where your DNS lives

1. Log in to wherever you manage `withers-ventures.com` DNS (Squarespace, same place you added the `crm` record).
2. **Add record:**
   - **Type:** CNAME
   - **Host / Name:** `time`
   - **Data / Value:** the Vercel value you copied
3. Save. **Don't touch any MX or TXT records** — those run your email.

### 5c. Verify

Back in Vercel's Domains tab it checks for the record. A few minutes, occasionally a few hours. Once it's valid, Vercel issues HTTPS automatically and `https://time.withers-ventures.com` loads the app. The CRM and your main site keep working untouched.

HTTPS matters here more than it did for the CRM: phone GPS only works over HTTPS, so once the domain is live, clock-in works from any phone.

### 5d. The finance site (finance.withers-ventures.com)

The finance pages (managers and owners only) are served by the same app on their own host (bj-finance #519, ruled 2026-09-27): `finance.withers-ventures.com/payroll` and `/metrics`, with `/` going to `/payroll`. Nothing new to deploy; it is one more domain on the same **time** project.

1. In Vercel, open the **time** project, **Settings**, **Domains**, add `finance.withers-ventures.com`. Vercel shows a CNAME value.
2. Where the `time` record lives, add **Type** CNAME, **Name** `finance`, **Value** the one Vercel showed (for `time` it is `9ac0daf55be63992.vercel-dns-017.com`).
3. Once Vercel marks it valid, sign in at `https://finance.withers-ventures.com` with your usual email and password.

How the two hosts split (the rules are in `lib/hosts.ts`, enforced by `middleware.ts`):

- On `finance.`: only `/payroll`, `/metrics`, sign-in (`/login`, `/auth/*`) and the APIs those use (`/api/payroll/*`, `/api/metrics/*`, `/api/time-entries/*` for the payroll page's punch forms, `/api/auth/*`, `/api/logout`). A staff page such as `/schedule` redirects to the same path on `time.`; a staff API answers 404.
- On `time.`: `/finance` is a permanent redirect to `https://finance.withers-ventures.com/payroll` (`/finance?tab=metrics` goes to `/metrics`). The time app has no menu entry for it; open the finance site by its address.
- Sign-in is per host. The session cookie belongs to the host that set it, so signing in on `time.` does not sign you in on `finance.`, and a staff session is never sent to the finance host. Opening a page signed out goes to `/login?next=<page>`, and signing in with a password returns there (`lib/nextPath.ts`). Only managers and owners see any finance page or API (`active` is not checked: `lib/financeAccess.ts`); anyone else signed in gets a "managers only" page or a 403.

Testing without the real domain: every other host serves both sites, so on `localhost:3000` or a Vercel preview URL open `/payroll` and `/metrics` directly (`/finance` redirects to `/payroll`). To try the host split itself locally, run `npm run dev` and open `http://finance.localhost:3000` and `http://time.localhost:3000`; those two names behave like the production hosts.

---

## Part 6: First-run setup inside the app

A few things you do once, from the app itself, as a manager.

### 6a. Add your employees

1. In the app, open the **Team** page and click **+ Add employee**.
2. Fill in their email and legal name (both required; the name shows on timesheets and alerts, and on the schedule unless you also fill in **Goes by**), phone (needed for text alerts), role (leave as employee unless they're a manager) and pay rate, then click **Add employee**. A checklist of the other systems opens; tick each as you do it ([docs/staffing.md](docs/staffing.md), which also covers **Offboard**).
3. If `STARTER_PASSWORD` is set in the Vercel project, a new person can sign in at once with their email and that password, and changes it under **Account**. If it is unset, or they already have an account, they get an email with a link. Opening it (and, on the page the app's own invite opens, pressing **Choose my password**) signs them in and asks them to choose a password; after that they land in the app and appear in the Team list, where you can adjust anything. Changes save as you type.
4. An invite link the app emails works once, for 7 days; signing in any other way uses it up too. A password-reset link, and an invite Supabase sends (`RESEND_API_KEY` unset), lasts about an hour. If someone's link expired, click **Resend invite** on their row.
5. Anyone who forgets their password can use the **Forgot password?** link on the sign-in page.

Adding someone from the Team page stores their name. If you create them in the Supabase dashboard instead (**Authentication → Users → Add user → Create new user**, with **Auto Confirm User** ticked), that account has no name. Open the **Team** page right away: their row shows a **Name missing** badge next to their email. Type their full name in the Name box. Until you do, they show as "No name set" on the schedule and timesheets (in lists and totals it is followed by the first 8 characters of their id, so two unnamed people stay apart), and as "An employee" in alerts — never a blank and never their login email.

One-time setup for this: in Supabase, **SQL Editor**, run `supabase/migration_21.sql` (after `migration_20.sql`). It stops new accounts from getting their login email as their name, and fixes the one old account whose real name is known. Safe to re-run.

#### Supabase URL configuration

In Supabase, **Authentication → URL Configuration**, set **Site URL** to `https://time.withers-ventures.com` and add `https://time.withers-ventures.com/auth/callback` and `https://finance.withers-ventures.com/auth/callback` to **Redirect URLs**. (The finance one covers a manager who asks for a password reset from the finance sign-in page while the fallback is in use.) This only matters for links Supabase itself sends (the dashboard's **Invite user** / **Send password recovery**, or the fallback used when `RESEND_API_KEY` is unset) - the app's own emails link straight to `/auth/invite` and `/auth/confirm` and don't depend on it.

### 6b. Set the store geofence

This is what makes clock-in location-aware. Easiest way:

1. Stand inside the store, on your phone.
2. Open the app, **Team** page, scroll to **Locations**.
3. Tap **Use my location** on the store row. It captures your exact coordinates.
4. Set the **radius** in meters. 150 is a sensible default (about a block); tighten it to 75 if you want them physically at the shop, loosen it if GPS is flaky indoors.

From then on, the app refuses any clock-in further than that radius from the store, and records the measured distance on every punch so you can spot-check it in Timesheets.

### 6c. Clock-in reminders (messages people must acknowledge)

Use this when everyone needs to see something before their next shift: a policy
change, a new closing checklist, a schedule note.

1. One-time setup: in Supabase, **SQL Editor**, run `supabase/migration_19.sql`
   (after `migration_18.sql`). It creates the two tables the feature needs.
2. In the app, **Team** page, **Clock-in reminders**. Type a title and a message
   and press **Publish reminder**.
3. The next time each employee opens the app, the message pops up full screen.
   There is no close button: the only way past it is the **Acknowledge** button,
   and until they press it they cannot clock in (the server refuses the clock-in
   too, not just the screen). Clocking *out* is never blocked.
4. Back on the Team page each reminder shows **Acknowledged X of N**, with a
   **Who acknowledged** list and a list of who still hasn't.
5. When a message has run its course, press **Retire**. It stops popping up but
   stays on the page with its record intact.

Acknowledgments are permanent, on purpose. Each one stores the person, the
timestamp, and a copy of the exact wording they agreed to, and it cannot be
edited or deleted by anyone, including you. For the same reason a published
message can't be edited: if the wording needs to change, retire it and publish
a new one.

### 6d. Clock-out reminders (nudge people who forgot to clock out)

If someone is still clocked in a while after their shift was due to end, the
app reminds them to clock out. They get a notification (bell, plus text and
email if those are switched on), and an amber banner above the clock button the
next time they open the app.

1. One-time setup: in Supabase, **SQL Editor**, run `supabase/migration_20.sql`
   (after `migration_19.sql`). It adds the setting and three bookkeeping columns.
2. On the **Team** page, under **Timing & alerts**, set **Clock-out reminder
   (minutes after shift end)**. The default is 30 minutes.
3. Nothing else to schedule: the reminder rides the existing 5-minute
   `missed-clockins` check (Part 8), so if that is running, this is running.

On the banner they can **Snooze**, which hides it and holds the reminder for
the same number of minutes before nudging once more, or **Dismiss**, which
stops the reminders for that shift entirely (they may genuinely still be
working). Either way the clock keeps running; the reminder never blocks
anything, and clocking out is always available.

Anyone who finds it noisy can switch it off for themselves: **Notifications**
settings, *Reminder if I'm still clocked in after my shift ends*. It only fires
for entries the app can match to a scheduled shift, and it works the same for
punches made on the fob clock at the shop.

### 6e. Shift types (what shows on the schedule)

Shift types are rows in the database, not a hardcoded list, so you add and
retire them yourself: **Team** page, **Shift types**. Each one has a name, a
colour (used on the schedule board) and an order, and can carry default start
and end times so a manager can drop a standard shift in one click.

The current set is Catering, PENN Opener, PENN Closer, PENN Swing Shift,
PENN Pastry Closer, Staff Meeting, Pastry Opener, Marketing, Training and Concessions.

**Marketing** covers marketing events and marketing work - tabling, samplings,
campus activations, content days. For payroll it counts as **not in-store**, the
same as Catering: those hours never share the in-store tip pool. That rule lives
in the payroll process, not in this app; the app's job is to keep the label on
the hours all the way through to the timesheet.

Marketing already exists in the live database. Any other environment gets it by
running `supabase/migration_22.sql` in the Supabase SQL editor (after
`migration_21.sql`). It only inserts the row if it is missing, so it is safe to
re-run.

**Training** is for the trainee and the trainer: put each of them on a Training
shift. Neither counts as running the store, so *Check week* still asks for
someone on an in-store shift at the same time. Training hours stay out of the
hourly labor target and Labor vs target, and count against the training budget
on the Targets tab instead (salaried and overhead staff never do; the training
line names them). Set each
trainee's and trainer's pay type on the Team page: the training line leaves out
anyone with none, and names them. They do not share the in-store tip pool. `supabase/migration_62.sql` adds the type.

**Concessions** is for the crew of an outside event, such as a convention show,
the salaried manager included. It does not count as running the store, shares no
in-store tips and carries no catering premium. Labor vs target reads each
event's hourly crew against that event's own sales; the salaried manager's pay
stays with the store. `supabase/migration_65.sql` adds the type.


---

## Part 7: Turn on text and email alerts (optional, do it later)

The app always shows notifications in the in-app bell (the little bell in the top bar). Text and email are extra channels that stay off until you add keys. Nothing breaks without them.

### Text messages (Quo)

Texts go out from the shop's Quo number, and replies land in the Quo inbox.

1. In Quo, **Settings → Trust center**, the carrier registration must say **Approved**. US carriers block every text until it does.
2. In Quo, **Plans & Billing**, buy API credits (1 cent per 160 characters). Texts fail when they run out.
3. In Quo, **Workspace Settings → API**, make a key for this app. Save it in Supabase Vault as `quo_api_key`.
4. In the Vercel **time** project, **Settings → Environment Variables**, add `QUO_API_KEY`, `QUO_PHONE_NUMBER_ID` (the number's id, `PN...`, from Quo's API), and `QUO_TEXT_TO`. Redeploy (Vercel → Deployments → Redeploy, or just push any change).
5. `QUO_TEXT_TO` says who may be texted. List the phone numbers of people who agreed to texts, separated by commas. Nobody else is texted, and there is no setting for all staff yet: the app first has to record that each person agreed.
6. Make sure each employee's phone number is filled in on the Team page. To check your own, press **Send test notification** on My account.

If Quo or Resend refuses a message (a bad key, a closed account), the `missed-clockins` check still answers 200 but names the failed alerts in an `alertError` key, which marks that run as failed in the checker's log (Part 8). Unset keys are not failures.

### Email (Resend)

1. Make a [resend.com](https://resend.com) account, verify your domain (or use their test sender to start).
2. Copy the **API key**.
3. In Vercel add `RESEND_API_KEY` and optionally `NOTIFICATIONS_FROM_EMAIL` (e.g. `Withers Time <time@withers-ventures.com>`). Redeploy.

Email also needs the service role key (Part 1d) to be set, because that's how the app looks up each person's email address.

### Shift notices come once a day, at 8pm

New, changed and removed shifts are not emailed or texted one by one. Saving a
shift puts it on the person's bell straight away; the email and text come in
**one summary at 8pm New York time**, listing every shift of theirs saved since
their last summary, each as it stands at 8pm. Every line starts with the day,
for example `Thu, Oct 22 · Changed · 12:00 PM–5:00 PM`. A shift edited five
times is one line with the final times. A shift they had that a manager deleted,
or moved to someone else, is a `Removed` line with the day and times they had.
A shift that was new to them since their last summary and then taken away
again is left out (their bell shows both). Everything waits for 8pm, even a
change to a shift starting that evening, so if something is urgent, call or
message the person yourself.

1. One-time setup: in Supabase, **SQL Editor**, run `supabase/migration_38.sql`
   (after `migration_37.sql`). It adds the queue and the once-a-day record.
   `supabase/migration_48.sql` (after `migration_47.sql`) adds the Removed
   lines, the schedulers' availability email and weekly repeat-until dates
   below. Its availability claim fails on every run until
   `supabase/migration_55.sql` (after `migration_54.sql`) is also run.
   `supabase/migration_64.sql` (after `migration_63.sql`) adds a weekly block's
   first date; weekly availability can't be saved until it is run.
2. Nothing else to schedule: the summary rides the `missed-clockins` check
   (Part 8). It goes out on that check's first run from 8:00 to 8:14pm, once per
   person per day. If the check does not run in that window, that day's summary
   goes out the next evening instead.

Each person's **Notifications** settings still apply: switching off *A new shift
is posted for me* or *When my schedule changes or a shift is removed* leaves
those shifts out of the summary, and the email and text switches choose how it
arrives.

### Schedulers get one availability email a day, at 8pm

When someone changes their own availability (a day, a week, copy last week, a
weekly block, or removing one), each scheduler sees it on their bell straight
away, and at 8pm New York time gets **one email** listing who changed their
availability and which dates or weekdays, for example
`Sam Lee: Tue, Oct 13 · every Thursday`. A date already gone by when the email
goes out is left out (an "every Thursday" change always stays). No changes, no
email. The schedulers
are every owner plus every manager on the schedule, leaving out anyone archived
or banned. Time-off requests keep their own alert, and a scheduler is not told
of their own changes. It rides the same `missed-clockins` check, once a day.
Switching off *When someone changes their availability* (or email) in
**Notifications** stops it for that scheduler.

### Weekly availability repeats until a date

Ticking **Repeats every …** on the Availability calendar asks for an
**Until** date, filled in three months from the day clicked; it can't be saved
without one. The block starts on the day clicked (`migration_64.sql`), not
before. After its last date the weekly block stops counting everywhere: the schedule's
availability warnings and cells, auto-fill, the Team availability view and the
person's own calendar. Weekly blocks saved before `migration_48.sql` have no end
date and keep repeating until the person saves them again; ones saved before
`migration_64.sql` count in the schedule checks and team view from the day they
were saved; the person's own calendar shows them on earlier dates too.

### Cash count reminders in Slack #cash-count

A job on bj-box (the always-on server) reminds staff in the public Slack
channel #cash-count to post the cash counts: the opener once they clock in,
one closer just after closing, and that same person once more 30 minutes later
if nobody has posted. Each reminder is written by Claude from the "Cash count
steps" message posted in the channel, on your Claude subscription, so it
follows any change to the steps; if that fails, a plain message goes out
instead. Nothing is set in Vercel.

What you do, once:

1. Create the "Cash Count" Slack app (scopes `chat:write`, `channels:history`,
   `users:read`, `users:read.email`) and save its bot token to Supabase Vault
   as `slack_cash_count_bot_token`. Done 2026-10-29.
2. In Slack, open #cash-count and send `/invite @Cash Count`.

The job reads the Slack token and your Claude subscription token
(`claude_usage_token`, already in Vault) from Vault each time it runs. Staff
are matched to Slack by the email they sign in with, else by their name on the
Team page. To stop it, ask for the `bj-cash-count-reminders.timer` kill switch
on bj-box.

### Cake order packing reminders in Slack #cake-orders-and-ideas

A job on bj-box reads the copy of each Olo order that Olo emails to the order
address, and for each custom cake order @mentions everyone clocked in on a store shift
in #cake-orders-and-ideas, asking them to pack it and react or reply when done.
Under that line the post shows only the customer's name, as you ruled on
2026-11-04: the cake itself is on the tablet and the wall. If nobody is clocked in
(an overnight order), it waits until 30 minutes after the first person clocks
in. If nobody marks it packed within an hour (a 📦 ✅ 👍 reaction, a reply in
the thread, or their next message in the channel), it replies once in the
thread. Cake ideas from people it did not mention do not count. The words are
written by Claude on your subscription, with a plain message if that fails.

Only custom cake orders are posted ("Custom Order Cake" on the Olo menu), as
you ruled on 2026-11-03: custom cakes are the ones that need to be made and
tracked. Named cakes (Celebration Cake, the ready-made cakes, the seasonal
ones) are refilled from stock, so they are skipped, and so are shakes, pints
and any other order without a cake on it, whichever app it came through.

It is not switched on yet: you decide when, and then ask for the
`bj-cake-order-reminders.timer` to be turned on in bj-box.

What you do, once:

1. Create the "Cake Orders" Slack app (scopes `chat:write`, `channels:history`,
   `reactions:read`, `users:read`, `users:read.email`) and save its bot token
   to Supabase Vault as `slack_cake_orders_bot_token`.
2. In Slack, open #cake-orders-and-ideas and send `/invite @Cake Orders`.

The job reads the mailbox with the Gmail login already in Vault and changes
nothing in it. To stop it, ask for the `bj-cake-order-reminders.timer` kill
switch on bj-box.

### Receipt reminders in Slack

A job on bj-box asks staff for two things, in fixed words
(`lib/receiptReminders/message.ts`):

- **Mileage, in #event-prep.** An hour after a catering event ends (10am the next
  day if that is past 9pm), whoever had a shift on it, or a Catering shift
  covering it, and has a car is asked for
  their mileage. Tick **Has a car** on the Team page for anyone who should be asked.
  Two events in one day are one ask.
- **Card receipts, in #managers-chat.** When a charge on a manager's card reaches
  the books without its receipt, the person whose card it is gets asked, between
  9am and 9pm. A charge on a card in nobody's name asks every manager.

Sending in the form, a ride record or the receipt ends it, whether or not anyone
answers in Slack. A photo posted in the thread is sent on to receipts@. An ask
with nothing sent in and no answer in its thread gets one follow-up at 10am the
next day; after 3 days it is on the missing-receipts email.

What you do, once:

1. In Supabase, **SQL Editor**, run `supabase/migration_67.sql` (after
   `migration_66.sql`). Until then the **Has a car** box is greyed out.
2. Create the "Receipts" Slack app (scopes `chat:write`, `channels:history`,
   `files:read`, `users:read`, `users:read.email`) and save its bot token to
   Supabase Vault as `slack_receipts_bot_token`.
3. In Slack, send `/invite @Receipts` in #event-prep and in #managers-chat.
4. For a card in someone's name, have its last 4 digits set as
   `profiles.company_card4`.
5. Read the messages in `lib/receiptReminders/message.ts`. Once you approve
   them, ask for `bj-receipt-reminders.timer` to be turned on in bj-box. Nothing
   posts before that.
6. Card receipts are asked for only once `bj-receipt-reminders.service` sets
   `RECEIPT_REMINDERS_CARDS_SINCE=YYYY-MM-DD`; no charge before that day is
   asked about. Ask for it when card asks should start. Mileage does not wait
   for it.

To stop it, ask for the `bj-receipt-reminders.timer` kill switch on bj-box.

---

## Part 8: The missed-clock-in checker

The app checks every few minutes for anyone who was scheduled but hasn't clocked in, and alerts them and you. The one exception is **Event Temp**, the account that holds the shifts of temporary workers paid as contractors at concession events: they never clock in here, so its shifts get no missed clock-in alert and no pre-shift reminder (`lib/placeholderAccounts.ts`). The same check runs the offboarding steps that have come due, such as blocking a leaver's sign-in at 3am after their last day ([docs/staffing.md](docs/staffing.md)). Nothing on Vercel schedules this: `vercel.json` has no `crons` entry, because the Hobby plan only allows a cron once a day, which is useless for shift alerts.

The check runs from bj-box, the always-on server: `bj-clockin-cron.timer` (withers-ventures-home `droplet/clockin_cron.sh`) calls this route every 5 minutes, sending `CRON_SECRET` as a Bearer token. Any other scheduler, such as [cron-job.org](https://cron-job.org), can call it with the secret in the URL instead:

  `https://time.withers-ventures.com/api/cron/missed-clockins?secret=YOUR_CRON_SECRET`

(swap in the `CRON_SECRET` you set in Part 4). On Vercel Pro you could instead add a 5-minute cron for that path to `vercel.json`.

---

## Order of operations, quickest path

1. Supabase: run `migration.sql`, make yourself a manager, grab URL + publishable key + service role key. (Part 1)
2. Push the `time-app` folder to GitHub (it rides along in the existing repo). (Part 3)
3. New Vercel project off the same repo, **Root Directory = `time-app`**, add the env vars, deploy, test on the `.vercel.app` address. (Part 4)
4. Add the `time` and `finance` subdomains in Vercel and your DNS. (Part 5)
5. In the app: add employees, set their details, set the store geofence. (Part 6)
6. Later, when you want them: text/email keys (Part 7) and confirm the missed-clock-in checker is running (Part 8).

Roughly free at your scale, plus a few dollars a month if you add texts.

---

## A note for later

The geofence stops the common case (clocking in from home). It can't stop someone who deliberately fakes GPS at the phone's operating-system level, which is a much higher bar and rare for hourly staff. If you ever want tighter proof, the next step up is requiring a photo at clock-in or a manager-present code. Not needed for v1. Ask Claude when you get there.
