# Budget & savings

The plan-only, fortnightly budget: how money in (inflows) is classified for tax,
how it is allocated across grouped budget lines, how savings goals project
toward a target, and how short-lived temporary items run until an end date. It
replaces the
household's spreadsheet. The plan is projections only; the Spending
screen sets each group's actual spend from synced Up transactions beside it.

Amounts are integer minor units (cents). The fortnight is the primary period; the
household is a single shared container with money fully pooled.

## Inflows

Money in is modelled as **inflows**, split by taxability:

- **Taxable inflows** (income) — salary, wage, or other regular income. Each is
  attributed to one member and feeds the tax estimate, because AU tax is assessed
  per person. A taxable inflow requires a member tag. A recurring `other` inflow
  may instead be **joint** — income both partners are assessed on, such as joint
  interest or a jointly-owned rental — splitting its annualised amount between the
  member it names and the household's other member by a configurable percentage;
  the tax estimate assesses each share at that member's marginal rate, and every
  other figure still reads the whole amount.
- **Non-taxable inflows** — money in that is excluded from assessable income
  (a reimbursement, hobby income, a gift, or other) and adds directly to
  available cash. Non-taxable inflows do not require a member tag. The chosen
  `type` is a reporting label only; taxability, not type, decides whether an
  inflow is taxed.

The tax computation sums taxable inflows into assessable income, plus each
household member's share of projected savings-goal interest (see [Savings
goal](#savings-goal-persists)); non-taxable inflows never reach the tax engine.

A capped-but-always-spent work reimbursement is modelled as a fixed regular
non-taxable inflow at the cap amount.

A recurring inflow of either kind may carry optional effective dates
(`starts_on` / `ends_on`); blank both means it applies all financial year, blank
either side is open-ended. A fixed-term arrangement — a reimbursement that runs
to a project's end, hobby income for one season — is a single dated inflow. How
each side of the app reads the window differs: see the Summary section below and
[`tax.md`](tax.md).

An inflow is also either **recurring** or **one-off**, and states one or the other:
`schedule` is the cadence it recurs on, `paid_on` the single day it lands on, never
both and never neither. A one-off is severance, a bonus, or a gift — money that
arrives once — so it carries no cadence, no interval, and no effective dates, and
its amount is the whole payment rather than a figure expressed over a period.

## Schedules & normalization

Every inflow and budget line carries an amount and a frequency. All figures
normalize to a **fortnight** (primary) and to an **annual** total.

| Frequency       | Periods / year |
| --------------- | -------------- |
| weekly          | 52             |
| fortnightly     | 26             |
| monthly         | 12             |
| quarterly       | 4              |
| biannual        | 2              |
| annual          | 1              |
| every N weeks    | 52 ÷ N         |
| every N months   | 12 ÷ N         |

Fixed frequencies: annual amount = `amount × periods_per_year`. The `every N
weeks` cadence — an amount received once every N weeks, where N is a
user-supplied positive integer — annualises to `round(amount × 52 ÷ N)`, and the
`every N months` cadence — once every N months — to `round(amount × 12 ÷ N)`.
Each period's amount is drawn from the annual one and rounded on its own: weekly =
`round(annual ÷ 52)`, fortnightly = `round(annual ÷ 26)`, monthly =
`round(annual ÷ 12)`. A month is a twelfth of the year, not two fortnights, so a
monthly figure is an average rather than what lands in a given month. `Amounts` in `@nest/plan` carries all four figures, and
`amountIn` picks one by `PlanPeriod`. The clients show the
annual one beside a week's, fortnight's or month's, as the member chooses (see
[View period](#view-period)).

**A one-off normalises to nothing.** Its amount is already the whole payment, so
annualising takes it unchanged and there is no per-period reading of it at all: a
$40,000 redundancy is $40,000 of money in, and dividing it by 26 would tell the plan
it had $1,538.46 more to spend in every fortnight of the year on the strength of one
payment. It is reported on its own instead — see [Summary /
reconciliation](#summary--reconciliation) — and a pay period holds no expectation for
it either (see [`payslips.md`](payslips.md#money-that-lands-once)).

## Budget (plan-only, fortnightly)

A budget line allocates a recurring amount to a named purpose within one of six
fixed groups. There is one living budget per household; each item has a
lifespan (see [Item lifespan](#item-lifespan)) rather than the budget having
per-period versions. The Spending screen shows
each group's actual spend for the pay-cycle period from synced Up transactions beside
its planned subtotal (see [Actual spend](#actual-spend)). The UI labels a budget line a
**budget item** (Add item, Stop budgeting, Delete budget item, and so on); "line" persists only
in the schema (the `budget_line` table and its `line_group` column).

| Group             | Meaning                                            |
| ----------------- | -------------------------------------------------- |
| **Needs**         | Regular essentials                                 |
| **Wants**         | Regular quality-of-life                            |
| **Discretionary** | Budgets for non-regular discretionary purchases    |
| **Temporary**     | Short-term items with an end date (see below)      |
| **Savings**       | Money set aside toward a goal                       |
| **Investments**   | Money set aside to invest                           |

A budget line = `household_id`, `line_group`, `name`, `amount` + `frequency`
(normalized to fortnightly and annual), and its lifespan, `starts_on` and
`retired_on`. Like inflows, a line on the `every N weeks` or `every N months`
cadence carries its interval `N` in `interval_count`, the unit read from the
frequency.

### Item lifespan

Every item has a start date and an optional retirement date, and is active on
the household's local days from its start up to, not including, its
retirement. An end still to come can be cleared; once an item has retired it
never returns, so add a new one instead.

- **Start date.** Defaults to today; it can be backdated (to count earlier
  spending toward the item) or set in the future. A future item shows as
  "starts <date>" and stays out of today's plan, the fortnightly buffer, goal
  funding, the Summary, Siri and the calendar feed until then. Pay splits count it
  from the first payday on or after its start, with a notification when a dated
  change alters them.
- **Stop budgeting.** An item spending has counted toward can only be retired,
  from a day that defaults to today. It leaves the plan from that day, rules
  targeting it stop there, existing member choices keep pointing at it, and its
  past spending stays on it — past rent stays on a retired Rent item rather than
  falling to the default. A retired item cannot be chosen for a transaction
  posted after its retirement, and is hidden from the Budget screen and the
  Spending screen's current period (an earlier period still lists it; see
  below). An item no
  spending has counted toward can still be deleted.
- **A coming end shows.** Any item due to end, by Stop budgeting, a change from a
  date or a Temporary end, says "Ends <date>", its last active day, on the Budget
  and Allowance screens. One already due to stop offers no second Stop budgeting.
  Until a change from a date takes effect, the item lists once, naming what is
  coming ("From 10 Jan 2027: $199.99 annually"); the version that takes over
  (`budget_line.replaces_id`) is never listed beside it. **Cancel change**
  (`keep_budget_line`) removes that version and leaves the item as it was, its
  rules and default place included, and **Edit change** puts another in its
  place. Deleting the item takes its coming change along. An end still to come is
  cleared the same way with **Keep budgeting**; a default item handed to another on
  stopping stays there, and a Temporary item's own end is edited.
  Pay splits [name the items](pay-splits.md#the-next-pay) that end before the next pay.
- **Temporary items end.** An item in the Temporary group must have an end date,
  its last active day in the household's timezone, stored as `retired_on`, the day
  after. The end is stated when the item is added, can be moved later, and needs
  no Stop budgeting. The item counts in full on its last day and leaves the plan
  the next, keeping the spending counted toward it; Budget hides it then, and
  Spending's earlier periods still list it, saying "Ended <date>". Moving an item
  into Temporary asks for an end, and moving one out clears it, leaving the item
  open-ended. No other group has a required end.
- **Change from a date.** For a change that applies from a day (a rent rise, a
  new gym price, funding rent from another saver): the item retires that day
  and a replacement starts with the new details — group, name, amount, cadence,
  goal, funding account, allowance and management link — carrying copies of its
  rules,
  so earlier spending stays on the old item and later spending counts toward the
  new one. Editing in place stays, for correcting mistakes, and rewrites the
  item for every period.
- **Earlier periods.** Stepping the Spending screen back to an
  earlier pay-cycle period lists every item in the plan on any of its days —
  so each version a change from a date left shows in the periods it applied
  to — with its own figures: each group's planned subtotal counts each item at
  the share of the period it was in the plan (a changeover period counts
  each version over its own days, every allowance in full), and each item's plan
  over its own window is likewise its share of that window. An item that started
  or stopped within that period says "Started <date>" or "Stopped <date>"; an
  item starting after it is not listed. Only items still live today offer their
  spend rules. The current period reads today's plan as described above, and the buffer
  and Summary always do. Pay splits read the plan on the
  [next payday](pay-splits.md#the-next-pay).
- **Default item.** The household's default item is dated too: uncaught spend
  counts toward the default in force when it was posted. Retiring the default
  item asks for the item that takes over from the retirement day; changing it
  from a date hands the default to the replacement.
- **Outside the lifespan.** Spending counts toward an item only within its
  lifespan: a rule targeting it matches nothing posted before its start or from
  its retirement (the next rule is tried), a member choice outside it is
  refused, and a default whose item is inactive that day counts as Not budgeted.
- **Historical views** read the items active in each period.

Both apps offer all of this: the item form's **Starts** date and, on an edit,
its **Change from a date** switch; **Stop budgeting** (with the successor
default where needed) in place of delete on an item spending has counted toward
(`budget_lines_with_counted_spend`); and future items listed with their start.
In the PWA, `useBudgetLines`' `liveLines` feed the Budget and Allowance screens
and `useBudgetLineLifespans` reads counted spend and the default history and
calls `retire_budget_line` and `change_budget_line_from`; earlier fortnights are
native only.

Planning mode sandboxes edits in place; stopping an item and changing it from a
date are real, dated changes and are not offered while planning, nor is delete
on an item spending has counted toward.

### Foreign prices

A manual item can be priced in another currency, as charged: US$27.50 monthly
for Supabase. The item keeps the foreign price and an AUD amount converted from
it at the latest daily rate, and the AUD amount is the one the plan, the buffer,
pay splits, spend rules and allowances read.

- **Rates.** The European Central Bank's daily reference rates, read from
  Frankfurter every six hours and shared by every household. Each refresh
  reconverts every item in another currency that has not retired, so its AUD
  amount follows the rate. An item drawn from an allowance that cannot cover
  its new amount keeps its last one.
- **Editing.** Changing the foreign price reconverts it; typing a different AUD
  amount while leaving the foreign price as it was makes the item an AUD one.
  Changing an item from a date carries its foreign price to the replacement
  unless the amount changes.
- **Apps.** The native and PWA item forms have a **Currency** choice (AUD
  first, then each currency with a rate) before the amount, whose prefix shows
  the currency code; under it a note gives the converted amount and the rate's
  day ("About $42.41, at the rate on 15 Dec 2026."). Editing a foreign item keeps
  its foreign price; choosing AUD clears it. The item's row shows the foreign
  price (`USD 27.50`) beside its AUD amount. The MCP `add_budget_line` and
  `update_budget_line` take a foreign price and `list_budget_lines` reports it.

Derived (breakdown and gift) lines are always in AUD.

### Actual spend

Every spend transaction counts toward a **target**: a budget item, a member's
allowance, or **Not budgeted**. Where it counts, first that applies:

1. **Member choice** — a member sent it somewhere by hand, or confirmed a
   suggestion. It never changes on its own.
2. **Rules** — the household's ordered rules, under the versions in force when
   the transaction was posted; the first match wins.
3. **The item's own details** — every Needs, Wants, Discretionary and Temporary item
   typed by hand catches spend whose payee contains its name (ignoring case),
   within 10% of its amount, from (or covered from) its funding account when it
   has one.
4. **Suggestion** — one not yet confirmed.
5. **Default** — spend from a member's own account counts toward their
   allowance (in a household with one member, toward the item their allowance
   became, for spend posted before anyone else joined); anything else toward
   the household's default item in force when it was posted (say,
   Discretionary spend), or Not budgeted while it has none.

A rule sends spend to an item, the member's own allowance, or Not budgeted, and
matches on every condition it sets: the payee contains or equals a phrase
(ignoring case), the Up category is one of a set, the account is one of a set,
the amount equals a figure or falls in a range, or the Up message, Up note, or
the household's note contains a phrase. So rent is the landlord at the rent
amount, water is the landlord from the water saver or a note saying "water",
and gym is "Planet Fitness"; a servo purchase is sent to groceries by hand, and
a charity payment to Not budgeted against a gifts-and-charity category rule. A
rule, an edit, a reorder, or a retirement applies to transactions posted from
then on, earlier ones keeping where they counted; "Also apply to earlier
transactions" backdates it to a chosen day after a preview of what would move.
Rules are household-wide, in one order across every target, so a rule for
one item can sit ahead of another item's; the Rule order screen (native, and
the PWA's `/budget/rules/order`) moves
any rule ahead of or behind any other, and a rule's form offers to put it ahead
of the rules taking spend it matches. One sending spend to an allowance is that
member's alone, keeping its slot in the order unseen by the co-member.

A purchase Up covered from a saver (say, a 2Up purchase a member covers from
their Holidays saver) matches a rule's account condition as though it came from
that saver, so a rule on Holidays catches it. Its default still follows the
account it was made on. The Transactions and review screens show it as
"Covered from Holidays".

An item's own details work as a rule nobody has to write: a Spotify item at
$22.99 a month funded from Essentials catches Spotify charges of $20.70 to
$25.28 from Essentials. Nothing is stored, so renaming or re-pricing the item
changes what it catches, within its lifespan. The household's rules win where
both match; where several items match, the longest name wins, then the amount
closest to the spend. Its rules sheet shows the item's own rule at the top,
read-only, and a transaction it caught reads "Matches the item’s details".

The Payees screen, native and PWA, sets rules up a payee at a time: the past three months
of spending by payee, largest first, where sending a payee somewhere makes a
"Payee is" rule applied over those months. Review asks where a new payee's
spending counts (one an item's details caught is already placed), offering to make that a rule, and once members have sent a
payee to the same place three times, offers to make it a rule.

Pending transactions always count, shown as pending. Transfers between the
household's own accounts never count, so funding a saver is not spend and the
bill paid out of it is; uncategorised income never counts; refunds net off the
target they count toward. It covers the accounts the signed-in member can see.
The decisions behind each rule are in
[`up-ledger-sync.md`](up-ledger-sync.md#3-reconcile-actual-spend-vs-budget).

The Spending screen (`/spending`) in the Review nav group holds the
reconciliation and the Budget screen shows the plan alone, natively and in the
PWA. Above the groups, Spending names a period of
the household's pay cycle — the one holding today, with steppers back through earlier ones and
forward again, never past today's — and each group shows what was spent in it,
and what is left or by how much it went over its subtotal for the period: the sum
of its items' spend. Beside its plan, each item and allowance shows its actual
over its own cadence's period — the pay-cycle period for items on its cadence or a
shorter one, the calendar month for longer ones up to monthly, the quarter for
quarterly ones, the financial year for annual ones — and the financial year to
date against what should have accrued by then. Not budgeted shows as its own
total. Each item, the member's own allowance and Not budgeted has its rules,
edited with a preview of the recent spend they match, and a transaction's
review form picks where it counts. The PWA's Spending screen shows the same
actual spend, and its Allowance screen the allowance's and its items': the
period bar with its steppers and Not budgeted total, each group's spent and
left, and each item's and allowance's window and year-to-date lines
(`lib/spend.ts`, `hooks/useActualSpend.ts`).

Spending switches between the pay cycle, payday to payday, and a calendar month, 1st
to last day. Over a calendar month each group is compared with its monthly subtotal,
and weekly and fortnightly items with their monthly planned amount; longer cadences
keep their own period. Allowance follows the same choice. A period cut short by a change
of pay cycle is compared with that share of the cycle's planned amounts.

### View period

Summary, Planning, Budget, Allowance, Inflows, Breakdowns and Tax estimate share one
Week / Fortnight / Month choice, and Spending has its own Pay cycle / Calendar month.
Both start on the household's pay cycle. They are one
member's temporary view: held in memory, never stored, and back on the pay cycle after a
fresh launch or page load, a sign-out, or 30 minutes or more away. Shares of income and
the order of an amount sort come from the fortnightly figures, so they are the same in
every period. Goals, Net worth and notifications are fortnightly;
[Pay splits](pay-splits.md) follows the pay cycle.

In the PWA, `viewPeriod` (`lib/viewPeriod.ts`) holds both, read through
`hooks/useViewPeriod.ts` and switched by `PeriodSwitch` and `SpendingRangeSwitch`;
`useViewPeriodFollowsPayCycle` starts it on the stored cycle.
`trackPresence` times time away: a hidden page, or a sleeping computer, noticed as a gap
between the visible page's minute-by-minute check-ins. Natively, see
[View period](native-screens.md#view-period).

### Pay cycle

Each household has a stored pay cycle, weekly, fortnightly or monthly, dated so
past periods keep the cycle that applied then. Every household opens on
fortnightly. `payCyclePeriod` (`@nest/plan`) works out its payday-to-payday
periods, which Spending and Allowance reconcile over. Any member changes the cycle on
the Household screen: from its next payday when that is still to come, else from today. A
change still to come is shown there and can be cancelled. Natively, see
[Pay cycle](native-screens.md#pay-cycle); in the PWA, `usePayCycle`
(`hooks/usePayCycle.ts`) reads and sets it, `lib/payCycle.ts` holds its rules and copy,
and `PayCycleCard` and `PayCycleModal` show it.

- **Weekly and fortnightly** periods step in days from the cycle's payday.
- **Monthly** periods open on the payday's day of the month, or the month's last
  day where it has no such day: paid on the 31st, 31 January is followed by
  28 February, then 31 March.
- **With no payday of its own**, a cycle takes the earliest one confirmed on the
  household's salary and wage inflows, else 2020-07-01, which puts a monthly
  cycle on the 1st.
- **A change of cycle** ends the outgoing period the day before it and opens the
  incoming one that day, so no day is missed or counted twice. Either may be cut
  short; the period names the whole turn it belongs to.

Siri, Spotlight, the buffer notification and the [MCP server](mcp.md) also state
amounts for the pay cycle.

`payCycleOffer` gives the pay cycle a recurring salary or wage arrives on where it
differs from the household's, and the app offers the switch once an inflow is added or
moved to another cadence: once for a saved plan, and never for one still in planning mode.
The MCP server's inflow tools give the offer in their result.
The switch starts from the inflow's first payday, asked for when it is unknown. Cadences no cycle matches, such as quarterly or
every three weeks, give none.

### Member spending allowances

Every household member has exactly one **spending allowance**: a discretionary
envelope for that person, an amount on a frequency (the same cadence model as a
budget line, including `interval_count`) and an optional funding account. Money
stays pooled — the allowance is a planning envelope inside the Discretionary
group, not an account or a permission, and any member sets any allowance's
amount, cadence, and funding account. The items drawn from an allowance are
private to its member.

An allowance is permanent. It is created with its member, at zero until set, and
goes only when the member does. It can never be deleted: the Budget tab offers
only an edit, and the database refuses a delete, an insert, or a change to the
member it belongs to. Its amount, cadence, and funding account can be changed;
those are the only editable fields. Nothing can be drawn from a zero allowance.

A manual **Discretionary** item can be **drawn from** a member's allowance (the
item form's "Draw from allowance"). A drawn item is one person's expense paid out
of the allowance, so it counts against the allowance rather than on top of it:

- **Discretionary total** = undrawn Discretionary items + each allowance, whole.
- **An allowance cannot be overdrawn.** The database refuses saving a drawn
  item (creating or editing it, including through a planning save) or lowering an
  allowance (its amount, frequency, or interval) when the drawn items, annualised,
  would exceed the allowance annualised, so cadences compare like for like. The
  item form checks the amount against what is left and refuses it inline, and
  the allowance form refuses an amount below what is drawn; a refusal from the
  database shows fixed copy and names no amount. Trimming a drawn item is always
  allowed. A co-member can lower an allowance too, and is held to the same limit
  without seeing the items.
- **Per member** the Summary object reports the allowance, the drawn total, and
  the remaining. The Budget tab lists every member's allowance at
  the top of the Discretionary group; a co-member's allowance reads like any
  budget item, with its amount, cadence, fortnightly figure, and funding account,
  while the signed-in member's own is a card that also shows a progress bar and
  what is left.
- **Private items.** The items drawn from an allowance are readable and editable
  only by that member, enforced by row-level security on `budget_line`. They
  appear on the member's own allowance page (`/allowance`, reached from the
  chevron on their allowance's card in the Budget tab), which is where they are
  added (with the allowance preselected) and kept out of the Budget tab's
  groups; everyone else sees
  neither the items nor the drawn total or remaining. The household's figures
  count each allowance as its amount, so nothing about the drawn items is shared.
  The `budget-line` Siri query leaves a co-member's allowance items out.
- **Pay splits** route the allowance as a single line for its amount through
  its own funding account. Drawn items have no destination of their own and add
  nothing to any account: the allowance's line covers them, so the Splits tab
  lists the allowance, not its items.
- Only a manual Discretionary item can be drawn; a derived (breakdown or gift)
  item cannot, and moving a drawn item out of Discretionary releases it. Removing
  a member releases the items drawn from their allowance back to ordinary
  Discretionary items.
- The cash-flow Sankey's drill-down shows the allowance in place of its drawn
  items.

#### A household with one member

An allowance keeps a partner's spending private from the other, so a household
with one member has none; it budgets with plain items. Its allowance becomes
ordinary Discretionary items:

- Items drawn from it become ordinary items, live ones funded from the
  allowance's account.
- What it left undrawn becomes an item named after it (`Alex’s allowance`), on
  its cadence and funding account, starting on the household's first day of
  spend so past fortnights keep their plan. Nothing left, no item.
- Rules and choices aimed at it move to that item, or to Not budgeted when there
  is none. Uncaught spend from the member's own account counts toward the item.
- The allowance drops to zero.

This happens to every household with one member, and to both households when a
member leaves. While a household has one member the PWA, the native app and
the MCP server show no allowance (no Allowance screen, "Draw from allowance", "Your
allowance" section, or allowance as a target), `@nest/plan` summaries report
none, and the database refuses drawing from, setting, or targeting one
(`allowance_sole_member`). When a second member joins nothing converts back:
both members have zero allowances, the converted items stay plain shared items,
and spend from before the join stays where it counted.

### Derived budget lines

A line's amount is normally typed. It can instead be **derived** — rolled up from a
user-created **breakdown** (an itemised list) that owns the line via
`budget_line.breakdown_id`, so the line and its detail never drift. The summary
substitutes the breakdown's rolled-up amount for the typed `amount_cents`.
Medications and any other itemised budget are `generic` breakdowns the household
creates. Gift budget lines are a separate standalone roll-up keyed by
`budget_line.is_gift_line` (with no breakdown row): the Gifts tab manages the gift
data, and the reconcile derives the gift lines directly from it. The household's
ad hoc discretionary gift buffer — a planned amount not linked to any recipient's
or occasion's gift budget — folds its amount into the external ("Gifts (others)")
gift line rather than owning a line of its own. See [`breakdowns.md`](breakdowns.md)
and [`data-model.md`](data-model.md#breakdowns).

## Targets — goals & temporary items

A goal and a temporary item both complete,
but they differ in how completion is defined: a **goal is target-driven** (an
app-projected progress toward a target amount), while a **temporary item is
date-driven** (a budget line that runs through its end date, with no app-side
funding math).

### Savings goal (persists)

- Fields: `name`, `target amount`, optional `target date`, `current balance`,
  and an optional link to an Up saver (`linked_account_id`). When linked, the
  current balance comes from the synced saver's `balance_cents`; otherwise it is
  the manually entered `current_balance_cents`.
- A Savings budget line links to a goal. Allow **many lines → one goal**; the
  goal's fortnightly contribution is the sum of its linked lines. Only the
  contribution is entered, never derived.
- Every goal, funded or upcoming, offers **Add budget item**: the budget line
  form opens beneath it, in Savings, named after the goal, linked to it and at its
  planned contribution where it has one (fortnightly). Only Savings and
  Investments are offered, the groups that can link a goal.
- Progress and ETA are projected from `current + contribution × fortnights`.
- A goal may carry a **modelled interest rate** (`annual_interest_bps`, basis
  points, entered as a percent per annum). It is a household modelling
  assumption — Up publishes no clean per-account rate — and applies whether or
  not the goal links a saver. Treated as the effective annual rate, it compounds
  fortnightly: the per-fortnight growth factor is `f = (1 + bps/10000)^(1/26)`,
  and each fortnight the running balance grows by `f` before the contribution is
  added. Null or `0` models no interest and the projection is exactly the linear
  result. With a rate set:
  - the fortnights to target come from stepping the balance forward until it
    reaches the target (null past a ~200-year cap), so growth alone can reach an
    undated goal even with no contribution;
  - the contribution required to hit a `targetDate` is the closed-form annuity
    `(target − balance₀·fⁿ)·(f − 1)/(fⁿ − 1)`, rounded up and floored at zero.
  - The rate also feeds the **tax estimate**: interest earned in a saver is
    assessable, so a goal with `annual_interest_bps` above zero adds a projected
    annual figure — `startingBalance × annual_interest_bps / 10000`, a simple
    non-compounding estimate — as `other` income. The starting balance is the
    linked saver's real balance when `linked_account_id` resolves, else
    `current_balance_cents`. Attribution follows the linked saver: wholly to an
    individually-owned saver's owner, split 50/50 across the household's members
    for a joint saver or a goal with no resolvable link. It is a
    `@nest/household` adapter concern (`projectedInterestIncomeInputs`), so
    `@nest/tax` and `@nest/plan` are untouched.

#### Goals Up manages

An Up saver with a target is a goal already: `up-sync` keeps one goal per such
saver, created without asking and marked `managed_by = 'up'`, whether or not the
saver has reached its target. It keeps one for each [Maybuy](#maybuys) too. See
[`up-ledger-sync.md`](up-ledger-sync.md#savers-with-targets) for the sync.

- **Up owns** the name, target, target date, balance and saver link. Nest shows
  them read-only, labelled "Managed in Up", with "Open Up" on a phone and a note
  to use the Up app elsewhere. The goal cannot be deleted in Nest.
- **Nest keeps** the planning settings: the budget lines that fund the goal, its
  place under Upcoming, its planned contribution, and its modelled rate.
- A goal the household had already linked to the saver becomes Up's rather than
  gaining a twin, and keeps those settings. Where several goals link one saver,
  one becomes Up's (a funded one first, then the oldest) and the rest stay the
  household's.
- A goal on a member's individual saver is theirs alone to see. A budget line
  funding it stays in the shared plan; a co-member sees the line and its amount,
  but no goal on it.
- The goal goes when its saver loses its target or closes, leaving its budget
  lines unlinked. Disconnecting Up hands it back as an ordinary goal, still
  private to its owner; reconnecting returns it to Up.
- It never notifies as running late until a budget line funds it.

#### Maybuys

A Maybuy is an Up saver that puts money aside for one purchase in scheduled
instalments. Each becomes a goal Up manages plus one budget item for its
instalments, neither of which can be changed in Nest.

- **Goal.** The name is the Maybuy's, the target its price, the date its last
  instalment. It shows the instalment as Up takes it ("$50.00 a week · last on 14 Jan
  2027"), always sits with the active goals and projects to its last instalment. Its
  one planning setting is the modelled rate, which feeds the tax estimate. It never
  notifies as running late.
- **Budget item.** A Temporary item at the instalment's own amount and frequency
  (daily instalments as a weekly amount), ending on the last instalment, labelled
  "Managed in Up". It counts in the buffer, Summary, cash flow and the Temporary
  subtotal like any Temporary item.
- **Counted once.** The item is the goal's only funding: no other item can fund a
  Maybuy (`savings_goal_funded_by_up`). It is left out of pay splits, since Up moves
  the money. Instalments are transfers rather than spend, so no transaction, rule or
  default can count toward the item, it has no rule of its own, and Spending holds a
  group's spending to its plan without the item.
- **Finishing.** From its last instalment the contribution joins the
  [Upcoming](#queued-goals--the-upcoming-list) pool, as with any completed goal, even
  if the balance reaches the price sooner. Once Up reports it saved, the item has
  ended, the goal stays as reached and the money shows in the buffer. A paused or
  saved Maybuy frees nothing and draws nothing.
- **Pausing** ends the item and leaves the goal undated; resuming starts a new item.
- **Ending.** Bought, declined or deleted, the goal goes and the item ends, keeping
  the days it applied.
- **Privacy.** The goal on an individual Maybuy is its owner's alone. Its item stays
  in the shared plan, so household totals agree for everyone, under the name "Maybuy
  instalments"; the owner also sees which goal it funds. A joint Maybuy's item carries
  its name.
- **Handing back.** Disconnecting Up leaves both as ordinary, editable rows;
  reconnecting returns them to Up. A member leaving takes the goal, and its item ends
  in the household they left.

#### Queued goals — the "Upcoming" list

A goal with no linked Savings/Investments line, other than a Maybuy, is **queued**: it is saved
towards only once the goals ahead of it are met. Queued goals form one ordered
list (`queue_position`, rewritten `0..n` by drag-reorder; a client-managed sort
key, not unique-enforced, blank sorting last) rendered under the funded goals in
an **Upcoming** section. Linking a budget line to a queued goal activates it and
it moves up to the funded list; removing its last line drops it back into the
queue.

A queued goal at or over its target sits in a **Reached** section below Upcoming,
collapsed until opened, with its count in the heading. It keeps its settings,
delete and **Add budget item**, but takes no part in the drag order. Being reached
is read from the balance and never stored: spending from the saver or raising the
target returns the goal to its place in Upcoming, and reordering Upcoming leaves
every reached goal in its slot of `queue_position`. A reached goal a budget line
still funds stays in the funded list, since its contribution needs redirecting, and
so does a Maybuy.

The app projects each queued goal's start and completion from a **growing freed
pool** (`@nest/plan`'s `projectGoalQueue`):

- Active goals project independently at their linked-line rate, each with a
  projected completion date. One whose ETA runs past the ~200-year walk never
  joins the pool.
- The pool at fortnight `t` is the summed contribution of every active goal
  completed by then — it only grows.
- The queued goals, in order, waterfall the pool each fortnight: the first
  incomplete goal draws the whole remaining pool, or `planned_contribution_cents`
  when that cap is set, and the remainder **cascades** to the next queued goal
  (so a capped goal lets the goal below it fund concurrently). A goal that fills
  mid-fortnight passes its leftover draw down the same fortnight.
- Per queued goal: a projected start date (first fortnight it draws), a projected
  completion date, and — for a dated goal — the fortnightly contribution needed
  from that projected start to hit the date (with an "on track" / "behind" flag).
  When the pool is empty (no active goal, or none has completed) the row says
  there is no projected start.

Queued goals are **projection only** — they derive no budget line and no pay
split, and nothing is auto-created or retargeted when an active goal completes;
the household reallocates its budget lines by hand. The net-worth projection
funds queued goals sequentially too: a queued goal adds nothing to the projected
cash line until the goals ahead of it are met, then draws from their freed
contributions.

### Temporary item (date-driven)

- A budget line in the Temporary group with a required end date (see
  [Item lifespan](#item-lifespan)): any frequency, a start that may be in the future,
  a funding account and so a place in the pay splits, spend rules, transaction choices,
  and actual spend against the plan.
- The app does **not** calculate contributions, funding, or the end from a target
  amount. An **external source of truth** (e.g. an Up Saver) owns the
  actual balance saved toward the item, and there is no
  auto-expire-when-funded calculation.
- A [Maybuy](#maybuys)'s instalments are a Temporary item Up keeps, end date included.

## Wishlist

The **Wishlist** tab (`/wishlist`) holds the household's aspirational purchases —
things it wants to buy one day, kept apart from the budget. A wishlist item is a
name, a rough cost (`amount_cents`, always positive), an optional `member_id`
tag naming whose wish it is, and an optional `note`. The tab lists the items
sorted by title or amount as compact rows (an owner pill beside the name, the
note as a caption, the amount in an aligned column), with add / edit / delete.
The two promote actions sit in each row's overflow menu.

The `member_id` tag is a **display and reporting label only** — money stays fully
pooled, the tag creates no allowance, and it feeds nothing downstream. It
clears to null if the member is removed.

A wishlist item carries no cadence, funds nothing, and feeds no projection: it is
absent from the fortnightly buffer, the tax estimate, and pay splits. It sits
beside the plan until the household **promotes** it:

- **Make a savings goal** opens the Goals tab's add form prefilled with the
  item's name and `target_amount_cents`, no target date.
- **Add to budget** opens the Budget tab's add form prefilled with the item's
  name and amount, group defaulting to Discretionary, the frequency left for the
  household to choose (a wishlist amount is a lump sum, not a rate).

Promoting does not consume the item — it stays on the wishlist until the
household deletes it, and there is no "promoted" state.

## Summary / reconciliation

The Summary mirrors the household's existing spreadsheet: it reconciles available
money against outgoings and money set aside, leaving a buffer.

- **Available** = after-tax income (from the tax estimate over taxable inflows) +
  non-taxable inflows, both recurring only. A non-taxable inflow with an
  effective window (`starts_on` / `ends_on`) is gated fully in or out by whether
  it is active **today** in the household's timezone: counted at its full
  fortnightly and annual rate from `starts_on` through the whole of `ends_on`
  (either side open-ended), excluded entirely otherwise.
  - The **weekly, fortnightly and monthly** after-tax figures gate taxable inflows
    the same way. A
    second tax estimate runs over only the taxable inflows active today —
    each active recurring inflow at its **full** annual rate (its `starts_on` /
    `ends_on` cleared), each inactive one dropped, one-offs already excluded — and
    that estimate's after-tax (and, for the gross basis, its tax and salary
    sacrifice) is what the slices divide by 52, 26 or 12. A $130k salary that
    ended in March feeds the fortnightly buffer nothing; one that starts in three
    months feeds it nothing yet.
  - The **annual** after-tax figure stays the whole-year estimate, which prorates
    each dated taxable inflow by its FY-active share — the right basis for a
    whole-of-year progressive assessment. So the annual and per-period figures
    **deliberately disagree** for a dated inflow, exactly as they already do for
    one-off money: an annual figure is a whole-year truth, a per-period one is
    the income the household can count on landing right now. For such an
    inflow a monthly figure is therefore not the reported annual one ÷ 12. See
    [`tax.md`](tax.md#effective-dated-income).
- **Outgoings** = Needs + Wants + Discretionary + Temporary, where Discretionary
  counts a member's allowance once, with the items drawn from it inside it (see
  [Member spending allowances](#member-spending-allowances)).
- **Savings block** = Savings + Investments.
- **Remaining buffer** = Available − Outgoings − Savings block.
- **One-off money** = the gross one-off inflows landing in the financial year,
  taxable and non-taxable alike, reported as a single annual figure beside the plan
  and deliberately **not** added into Available. Every other figure here is money the
  household can count on each fortnight, and a payment that lands once is not; folded
  in, it would raise the buffer for all 26 fortnights and the plan would spend it
  twenty-six times over.

The dashboard shows each group's fortnightly, annual, and **portion** (share of
Available), plus the running "After Outgoing" and "After Saving" figures.

The allocation donut leading the dashboard can be viewed on a **take-home
(post-tax)** or **gross (pre-tax)** basis via a toggle (the choice persists per
device). Take-home is the default: the budget-group and buffer slices as shares
of Available — what the household does with each pay once it lands. Gross keeps
those same slices but prepends a **Tax** slice (income tax and levies, including
the 15% super contributions tax) and a **Salary sacrifice** slice (the
household's total pre-tax amounts sacrificed from pay — currently just the net
concessional super landing in the fund, but extensible to other sacrifices such
as a novated lease), so the donut sums to gross income — where every gross dollar
goes before the household is paid. The slices keep the
same fortnightly values in both modes; only the percentage denominator changes
(Available in take-home, the gross basis in gross), and the ledger and donut
share it so their percentages agree.

The basis also drives the stat tiles and the reconciliation ledger. Take-home
shows the three Income / Outgoing / Remaining tiles and a ledger that runs from
Available down through the groups to the buffer. Gross adds a Gross / Tax /
Salary sacrifice row of tiles above those three, and leads the ledger with a
**Gross** subtotal and the **Tax** and **Salary sacrifice** deductions before Available
(itself then read as after-tax, after-super cash); everything from Available
downward is identical in both modes.

Beneath the donut, a **cash-flow Sankey** (`cashFlowGraph` in
`apps/pwa/src/lib/cashFlow.ts`, a pure function) draws the path from income to
the groups, following the donut's basis toggle. Each recurring inflow landing
now (`inflowSources`; a one-off and an inflow outside its effective window are
left out) is its own source node, feeding Gross income on the gross basis or
Available on take-home. A non-taxable inflow carries its own amount for the
[view period](#view-period) and bears no tax. The rest of the basis is divided across the taxable inflows in
proportion to their gross amounts, to the cent, so the estimated tax
and salary sacrifice fall on each pro rata; this is a flat attribution, not a
per-inflow tax calculation, since the household's tax is assessed per member on
combined income. Any basis left once no taxable inflow remains, such as projected
savings interest, flows from an **Other income** node. Take-home
starts at Available; gross starts at Gross income, which splits into Tax, Salary
sacrifice, and Available. Available then flows to each non-empty group and to the leftover
Buffer, every node valued from the same `BudgetSummary` the ledger reads, so
the figures reconcile to the cent. A Sankey cannot draw a negative flow, so when
the buffer is negative a **Shortfall** source feeds the groups for the part
Available cannot cover, filling them in reconciliation order, and no Buffer node
is drawn. A "Show budget lines" switch drills each group down to its budget lines
(an **Other** node carries any unnamed remainder).
One-off money stays out, as it does of `available`. The chart is plain SVG laid
out by the pure `sankeyLayout` (`apps/pwa/src/lib/sankeyLayout.ts`, framed for
the card's width by `sankeyFrame`): one value
scale for the whole diagram, so a ribbon is as thick at both ends as the value
it carries and each node bar is exactly filled by its inflow and drained by its
outflow (Available fills Needs first, Shortfall tops Needs up and funds the
rest). Sources sit in the first column and leaves in the last; every node in
between sits one column before its nearest target, so Needs, Wants and
Discretionary line up whichever of Available or Shortfall feeds them. The scale
is the largest that fits the most crowded column with room for every node's label; a column of several nodes
is spread over the full height, so such columns share top and bottom edges, its
gaps equal except where small neighbours need a wider one for their labels, while a lone node (Available, when it is
the only node in its column) top-aligns with the highest node it feeds, so
Available sits level with Needs. While budget lines are shown, a dropdown orders the budget-line column in its default
order, largest first or smallest first within each category (Needs, Wants and so on),
so a category's lines stay together beneath it; sources and groups always keep their
default order, and the control is hidden while budget lines are. Ribbons stack inside their node
bars, ordered by their far end's position so flows don't cross. Nothing is
thickened to a minimum, so a tiny flow is a hairline, kept visible by a
sub-pixel stroke. First-column labels sit left of their bars
and the rest right, with long names clipped. A middle column's label sits at the
clear spot beside its bar nearest the bar's centre, and is left out where there
is none, as for some groups when budget lines are shown at phone width; every
source, budget line and other end node is always labelled. The chart is lazy-loaded, fills the card's width with a reserved
label margin (no horizontal scroll at phone width), grows with its most crowded
column so labels never collide, and is hidden from assistive tech in favour of a list
stating every flow in formatted cents. The native app draws the same graphs and
geometry on a `Canvas` (see
[native-screens.md](native-screens.md#cash-flow-sankey)).

| Line          | Composition                          |
| ------------- | ------------------------------------ |
| Available     | after-tax income + non-taxable in    |
| − Outgoings   | Needs + Wants + Discretionary + Temp |
| = After Outgoing | Available − Outgoings             |
| − Savings block | Savings + Investments             |
| = After Saving / Remaining buffer | running remainder |

## Data model sketch

Relational, cents, `household_id` on every row for RLS. Composite foreign keys on
`(id, household_id)` prevent cross-household references, matching the ledger and
income tables.

- **Inflow** — money in.
  - `id`, `household_id`, `name`, `taxable` (bool), `type`, `schedule`,
    `interval_count` (int ≥ 1, non-null iff `schedule` is
    `every_n_weeks`/`every_n_months`, else null), `paid_on` (the day a one-off
    lands; set exactly when `schedule` is null), `amount_cents` (or wage
    `hourly_rate_cents` + `hours_per_period`),
    `member_id` (required when `taxable`, else null).
  - Taxable inflows feed the tax estimate; non-taxable add to available cash.
- **BudgetLine** — a planned allocation.
  - `id`, `household_id`, `line_group` (`budget_group` enum: needs / wants /
    discretionary / savings / investments), `name`, `amount_cents`, `frequency`,
    `interval_count` (int ≥ 1, non-null iff `frequency` is
    `every_n_weeks`/`every_n_months`, else null), `goal_id` (nullable; set on
    Savings/Investments lines that fund a goal), `allowance_member_id` (nullable;
    the member whose allowance a manual Discretionary line is drawn from),
    `breakdown_id` (nullable; a derived line owned by a breakdown — see above),
    `is_gift_line` (bool; true on a gift-derived line rolled up directly from the
    gift tables, with `breakdown_id` null — see above),
    `destination_account_id` (nullable; the Up account funding the line, for the
    Pay splits tab), `management_url` (nullable; http(s) link to the
    subscription's management page, shown as an icon link on the line's row),
    `foreign_currency` and `foreign_amount_cents` (nullable, set together on a
    manual line priced in another currency — see
    [Foreign prices](#foreign-prices)), `starts_on` (its first day), `retired_on` (nullable; the first day it no
    longer applies — see [Item lifespan](#item-lifespan)).
  - A line in the Temporary group always has a `retired_on`, the day after its last
    active day. `managed_by` (nullable) is `up` on a Maybuy's instalments.
- **MemberAllowance** — a member's permanent discretionary allowance, one per
  member and never deleted.
  - `id`, `household_id`, `member_id` (unique), `amount_cents` (>= 0), `frequency`,
    `interval_count`, `destination_account_id` (nullable).
  - Budget lines drawn from it reference it by `allowance_member_id`.
- **SpendRule** — a household rule sending matching spend to a target.
  - `id`, `household_id`, target (`target_kind` with `budget_line_id` or
    `allowance_member_id`), and versions (`spend_rule_version`: `valid_from`,
    `valid_until`, `sort_order`, and the conditions).
- **TransactionAllocation** — where a member sent a transaction's spend, or a
  suggestion places it: target and `amount_cents` rows summing to the spend.
- The household's default item over time is `household_default_budget_line`
  (a row per `valid_from` day). See
  [`data-model.md`](data-model.md#spend-allocation).
- **SavingsGoal** — a persistent target.
  - `id`, `household_id`, `name`, `target_cents`, `target_date` (nullable),
    `current_cents` (manual fallback), `linked_account_id` (nullable → a synced
    Up saver; supplies the current balance when set), `annual_interest_bps`
    (nullable modelled rate), `queue_position` (nullable; orders the queued
    goals, blank sorting last), `planned_contribution_cents` (nullable; caps a
    queued goal's draw from freed capacity), `managed_by` (nullable; `up` for a
    goal Up manages), `owner_member_id` (nullable; the only member who sees it),
    `maybuy_status`, `instalment_cents` and `instalment_frequency` (nullable; set on
    a Maybuy).
  - Many budget lines link to one goal. A goal with none is **queued** and shown
    under "Upcoming", projected from the capacity freed as active goals finish.
- **WishlistItem** — an aspirational purchase kept apart from the budget.
  - `id`, `household_id`, `name`, `amount_cents` (> 0), `member_id` (nullable;
    a display tag only, `on delete set null`), `note` (nullable).
  - Feeds no projection; promotable to a savings goal or a Discretionary budget
    line, prefilled from the item, which leaves the item in place.

### Derived / computed (not stored)

- Weekly, fortnightly, monthly and annual normalization of every recurring inflow and budget line.
- Summary reconciliation (Available, Outgoings, Savings block, buffer, portions,
  and the year's one-off money reported beside them).
- Goal progress and ETA.

## Computation

Budget, summary, and goal math lives in a **new pure package, `@nest/plan`** —
unit-tested and consumed by the PWA, mirroring `@nest/tax`. It has no I/O and no
database access. It handles:

- **Schedule normalization** — any frequency → weekly, fortnightly, monthly and
  annual.
- **Summary reconciliation** — Available, Outgoings, Savings block, remaining
  buffer, and per-group portions.
- **Goal projection** — progress and ETA from current balance, summed
  contribution, target, and an optional fortnightly-compounding interest rate.
- **Lifespans** — whether a budget line is active on a local day, and a Temporary
  line's last active day.

## UI (Mantine, mobile-first)

Tabs are path-routed via `react-router-dom`, so each is deep-linkable and
reload-safe; keyboard shortcuts jump between them.

- **Budget screen** — grouped-line CRUD with a universal "Add item" button,
  search, and sort (Default / Name / Amount + direction, persisted to
  localStorage), listing each member's spending allowance at the top of the
  Discretionary group (with what is drawn and what is left for the signed-in
  member's own, with a chevron through to the allowance page listing the
  member's allowance items).
- **Spending screen** — each group's, item's and allowance's actual
  spend against the plan, by pay-cycle period, with Not budgeted and spend
  rules.
- **Summary screen** — the reconciliation dashboard, led by an allocation donut and a cash-flow Sankey.
- **Goals screen** — targets, dates, current balance, modelled interest rate,
  progress + ETA; link Savings lines to a goal.

## Build slices

1. **Inflows schema** — taxable flag; taxable kinds require a member tag,
   non-taxable do not. Extend the schedule enum with `quarterly` + `biannual`.
   Tax computation sums only taxable inflows. Migration, RLS, tests, regenerated
   types.
2. **Budget + goals schema** — budget lines with groups; savings
   goals. RLS, tests, types.
3. **`@nest/plan`** — pure computation package (normalization, summary, goal
   projection, lifespans) + tests.
4. **Budget CRUD UI.**
5. **Summary / reconciliation UI.**
6. **Goals UI.**

## Deferred

- **Netting non-taxable inflows against categories** — assign a non-taxable
  inflow to a specific budget category so it nets against that spend.
- **Linking temporary items to Up Saver accounts** — the Up API exposes account
  types `SAVER`, `TRANSACTIONAL`, and `HOME_LOAN`, including balances and
  transactions. Savings goals already link to a synced saver for their balance; a
  Temporary item linking to an Up Saver to reconcile real progress is still to
  come, bar a [Maybuy](#maybuys)'s.
