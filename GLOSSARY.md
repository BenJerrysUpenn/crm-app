# Withers Ventures operations

The CRM and Withers Time share one database and one language: catering deals, the staff who work them, and what staff are paid for that work.

## Systems

**CRM**:
The one Withers Ventures CRM, at crm.withers-ventures.com (this repo). "The CRM" always means this system; there is no other.
_Avoid_: Catering-Manager (the catering automation that reads and writes the CRM), Apollo, Salesforce

## Staff pay

**Travel Reimbursement**:
One request from a staff member to be paid back for travel on one Reason: mileage, tolls and parking, with any Receipts, or the fare of a Personally paid ride. Paid through payroll, untaxed.
_Avoid_: Claim, expense, expense report, mileage claim

**Reason**:
What a Travel Reimbursement was for: either Groceries / errands, or one specific Catering Event.
_Avoid_: Purpose, category

**Catering Event**:
One booked catering deal as staff recognise it: date, start time, venue or company, and address. Several can fall on the same day.
_Avoid_: Deal (in staff-facing language), job, gig

**Mileage**:
Miles driven in a staff member's own car for a Reason. For a Catering Event, the round trip stored on the event's deal (Catering-Manager's `round_trip_miles`); staff do not type them, and the form shows them read only (owner's ruling 2026-11-16; time-app migration 58). For Groceries / errands, typed by the staff member or computed from the stops they enter.

**Mileage rate**:
The IRS business standard mileage rate in effect on the trip date. For a Catering Event, never more per mile than the event's quote charged the customer: a quote that charged mileage caps it at its per-mile rate; a quote that charged no mileage caps it at 0c, as does one that charged mileage on a deal with no round-trip miles until the miles land (the time app queues a miles-only recalculation for that deal, `quote_jobs` kind `miles`); no quote and the Uber flat fee do not cap it (time-app migrations 49, 50 and 52). A Catering Event trip is paid its deal's round-trip miles at this rate; while the deal has none, the trip waits for them and cannot be approved.
_Avoid_: House rate

**Adjustment**:
An Approver's change to an amount on a Travel Reimbursement, backed by evidence such as a screenshot of the conversation that settled it.
_Avoid_: Correction, override

**Lyft ride report**:
A screenshot of a Lyft ride booked on the company card, uploaded against a Reason as the record of that ride. Nothing is paid back for it.
_Avoid_: Lyft receipt, Uber

**Personally paid ride**:
An Uber or Lyft strictly for business that a staff member paid for themselves, shown on the form as "Uber or Lyft (I paid)". A Travel Reimbursement of its fare, with a Receipt always (time-app migration 63). A just in case: whoever orders rides has a company card, and a ride on that card is a Lyft ride report.
_Avoid_: Personal ride (a ride that is not for business is never paid back)

**Receipt**:
Proof of a toll, parking charge or ride, uploaded with a Travel Reimbursement when one exists.

**Approver**:
A manager or owner deciding a Travel Reimbursement. Owners may decide their own.

**Submitted / Approved / Rejected / Paid**:
The life of a Travel Reimbursement: waiting for an Approver, accepted for the next payroll, sent back with a reason to fix, or included on a paycheck. An owner's approved reimbursement is instead **Paid outside payroll**.

**Filed**:
The only state of a Lyft ride report. It is recorded and sent to receipts@, with nothing to approve or pay.

**Claim** (a shift):
Picking up an open shift on the schedule. Reserved for shifts; never used for reimbursements.

## Labor planning

**Affordable hours**:
The hours a week's sales pay for: projected in-store sales plus concession event net sales, times the hourly goal in force each day, divided by the average hourly rate of active hourly staff. Projected in-store sales are last year's sales on the same weekday times the trend factor.
_Avoid_: Target hours (that is the whole bar), budget hours

**Open hours**:
When customers can buy: the weekly store hours, or the store-hours season in force, or a date's short hours. Sales projections and affordable hours are worked from open hours.
_Avoid_: Opening hours, trading hours

**Staffed hours**:
The open hours plus the open-up minutes before opening and the close-down minutes after closing, the values in force on the date: the time someone must be in the store for the work to get done, even with no sales. A closed day has none. Coverage is measured against staffed hours.
_Avoid_: Shift hours, labor window

**Coverage hours**:
The staffed hours in a week, for one person: the least the floor needs whatever sales are. Closed days count zero.
_Avoid_: Minimum staffing, floor hours, opening hours

**Catering booked hours**:
For a week ahead, the hours of the Catering shifts on its booked deals, marketing deals left out; a booked deal with no shifts yet counts its billed crew hours (labor hours times staff count).
_Avoid_: Catering labor (ambiguous between booked and estimated)

**Catering estimated hours**:
For a week ahead, last year's Catering shift hours in the same week, leaving out marketing deals and concession event days, less the catering booked hours, never below zero. Booking catering moves hours from estimated to booked.
_Avoid_: Forecast catering, catering pipeline

**Labor %**:
A past week's all-in labor (hourly wages, catering premium and solo close, salaried pay, employer taxes and workers' comp), over its sales: in-store, delivery and catering (the whole payroll target is the yardstick, and the scoopers make the delivery orders). Catering crews are in it. Concession events are never in it, sales or crew: each is read on its own (Concessions labor %). Marketing work is never in it: it is a separate marketing budget, taken off at the hours actually worked, as paid. Training work is never in it either: it has its own budget. Compared with the payroll target on the Labor vs target card. The Schedule page's labor line is narrower: scheduled hourly labor only, against the hourly goal and projected in-store plus delivery sales; it leaves out Catering, Marketing, Training and Concessions shifts, and every shift on a marketing deal.
_Avoid_: Labor cost % (that includes salaried pay), LER

**Catering work**:
Hours staff actually worked on catering, as the clocks recorded them: When I Work's Catering position before the time app, punches on Catering shifts after (marketing deals left out). Priced at each person's own paid rate, plus the catering premium. It is counted in the labor %, never the hours a quote billed. On the Schedule page, the scheduled Catering shifts (not on a marketing deal) are left out of the labor line.
_Avoid_: Catering offset, billed crew hours (those are the quote's estimate)

**Marketing work**:
Hours staff actually worked on marketing, as the clocks recorded them: punches on a Marketing shift or on any shift of a marketing deal (event type starting Marketing, or stage Closed Marketing Event; a Training or Concessions shift aside), When I Work's Marketing position before the time app. Priced at each person's own paid rate. It comes off the labor %, and is never also counted as catering. On the Schedule page, those same shifts, scheduled, are left out of the labor line.
_Avoid_: Marketing labor (ambiguous between worked and booked), marketing booked hours (those are the days ahead)

**Training work**:
Hours hourly staff spent training, trainees and trainers alike, as the clocks recorded them: punches on a Training shift, whatever deal it is on, When I Work's Training position before the time app. It comes off the labor %, and is never also counted as catering or marketing. On the Schedule page, Training shifts are left out of the labor line, and each month's are priced against the training budget (dollars of wages, before employer taxes). Salaried and overhead staff never count against it.

**Concessions labor %**:
What hourly staff were paid for a concession event's Concessions shifts (as the clocks recorded them, at each person's own paid rate, with employer taxes and workers' comp), over the event's net sales. A salaried manager working the event is never in it: their pay stays in the labor %. Concessions hours carry no catering premium. On the Schedule page, Concessions shifts are left out of the labor line.
_Avoid_: Labor % (that is the store's), catering work

**Store-hours season**:
A period of open hours with a first day (winter, summer). From that day its hours replace the weekly store hours until the next season starts; before the first season the weekly hours apply.
_Avoid_: Schedule, winter schedule

**Closed day**:
A date the store does not open, whatever the reason: a holiday, a snow day, a private event. It projects no in-store sales and needs no cover.
_Avoid_: Special day, closure exception

**Short hours**:
A date the store opens on hours other than its season's, such as an early close on Christmas Eve.
_Avoid_: Special day, special hours, exception

**Holiday**:
A closed day that falls on a yearly date rule (Thanksgiving, Christmas Day, New Year's Day).
_Avoid_: Special day, day off

**Concession event**:
An event at an outside venue (a convention show) where the business sells: its days and its net sales (what the venue leaves us after its share), spread evenly over its days. The figure is expected until the actual is entered, after the event. Not catering, and not in the catering CRM.
_Avoid_: Catering event, popup

**Marketing deal**:
A deal in the catering CRM for an event the business staffs to promote itself, with no sale to count (Free Cone Day, comp tabling). Its hours are marketing hours, never catering hours.
_Avoid_: Marketing event, crew event, comp event

**Marketing booked hours**:
For a week ahead, the hours of the shifts on its marketing deals (any stage but Closed Lost) and of every other Marketing shift; a marketing deal with no shifts yet counts its labor hours times staff count.
_Avoid_: Marketing labor (ambiguous between booked and estimated)

**Marketing estimated hours**:
For a week ahead, last year's marketing hours in the same week less the marketing booked hours, never below zero. Booking a marketing deal moves hours from estimated to booked.
_Avoid_: Forecast marketing

**Free Cone Day**:
The brand's yearly free-cone day, run as a marketing deal.
_Avoid_: Cone day promo

## Deal pipeline

**Snooze**:
A period of no communication on one Open or Sent Quote deal, until its wake date.
_Avoid_: Hide, archive, park

**Wake date**:
The day a snooze ends.
_Avoid_: Snooze-until, follow-up date

**Wake**:
To end a snooze before its wake date.
_Avoid_: Unsnooze
