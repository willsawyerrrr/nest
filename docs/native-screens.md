# Native screens

How a screen in `apps/ios` is built. Each native screen is one route that
returns `.native` from `Route.content` (see [`ios.md`](ios.md#navigation-shell)).
Every route is native.

## The pattern

A screen is four parts under `Nest/Screens/<Screen>/`, on shared plumbing in
`Nest/Screens/`:

1. **Rows** (`<Screen>Data.swift`) — a `Sendable` struct holding every row the
   screen reads, and `sources(…)`, a list of `TableSource`s naming each table
   (`NestRow` models in `Data/Models.swift`), its filters, and where its rows
   land. Scope year-bound tables (`tax_profile`, `super_contribution`,
   `deduction`) with `financial_year`, as the PWA hooks do.
2. **View model** (`<Screen>ViewModel.swift`) — a `@MainActor @Observable` class
   with `state: ScreenState<Content>`. `load()` merges the sources with
   `RowsCombiner.stream`, reduces each snapshot to the screen's content (through
   the `Engine` where the PWA uses a shared engine), and publishes it. Data,
   engine and clock are initialiser parameters, so tests inject a stubbed
   `NestData` and a fake engine.
3. **Presentation** (`<Screen>Presentation.swift`) — pure functions turning the
   engine's figures into labelled rows, chart segments and percentages, mirroring
   the PWA component, so both surfaces divide and label identically.
4. **Screen** (`<Screen>Screen.swift`) — SwiftUI built from design-system
   primitives, rendered through `ScreenStateView`. The content sits in a
   `NestPageSection` (the PWA's `PageSection`: display title, optional intro,
   scrolling body); `docs/design-system.md` maps each PWA primitive to its
   native equivalent.

Shared plumbing:

- `ScreenState` — `loading`, `loaded(value, isRefreshing, refreshError)`,
  `failed(NestError)`. `ScreenStateView` shows a spinner, `ErrorView` with the
  error's fixed `userMessage` and a retry, or the content under a slim banner
  while refreshing or when the refresh failed (the cached content stays).
- `RowsCombiner` — merges per-table `NestData.rows` streams. It emits nothing
  until every table has a snapshot (cached or fresh), then once per snapshot,
  with `isCached` until every fresh fetch has landed. The first failing table
  ends the stream with its `NestError`.
- `ScreenEngine` — the app's one lazily created `Engine`.

### Adding a screen

1. Add any missing `NestRow` models and extend `NestRowSchemaTests`.
2. Write the rows, view model, presentation and screen as above.
3. Return the screen from `Route.content` for its route.
4. Add a parity fixture (below), a view-model test (loaded, failed, failed
   refresh keeping the cache) and presentation tests.
5. Update these docs and `CLAUDE.md`.

## View period

The plan's figures show per week, fortnight or month. `ViewPeriodStore.shared`
(`Screens/ViewPeriod.swift`) holds two choices, in memory only and never shared
between members:

- `period` (`PlanPeriod`), the plan's figures, switched by `PeriodSwitch` (Week /
  Fortnight / Month) on Summary, Planning, Budget, Allowance, Inflows, Breakdowns and
  Tax estimate. One choice drives them all.
- `spendingRange` (`SpendingRange`), what actual spend is compared over, switched by
  `SpendingRangeSwitch` (Pay cycle / Calendar month) on [Spending](#spending). Allowance
  follows it.

Both start on the household's pay cycle, which the store reads through its `payCycle`
closure from `PayCycleStore.shared`, so a cycle that loads or changes moves the default
until the member chooses a period. `reset()` returns both there: on a fresh
launch, on sign-out, and on coming back after 30 minutes or more away
(`left(_:at:)` / `returned(from:at:)`). Away is time in the background on iOS. On the
Mac (`AbsenceObserver`) it is time with another app in front, asleep, or with the screen
locked; moving between Nest's own windows does not count. Overlapping absences are one,
from the first to begin until the last to end.

The engine returns every period's figure, so presentations take a `period` and pick
one; switching runs no engine call. Annual companions, shares of income and the
order of an amount sort are the same in every period. Goals and Net worth are
fortnightly; [Pay splits](#pay-splits), Siri, Spotlight and the buffer notification follow
the pay cycle.

## Pay cycle

`PayCycleStore.shared` (`Screens/PayCycle/`) holds the household's
`household_pay_cycle` rows, the engine's `payCyclePeriod` over them, and the change to
come, if any. It loads on sign-in, on becoming active and on a change of household, and
clears on sign-out. `change(to:payday:)` calls `set_household_pay_cycle` from the payday,
or from today where that has passed, keeping the payday as the anchor;
`cancelPending()` drops a coming change.

- **Setting.** `PayCycleCard` on Household shows the cadence, the next payday and any
  coming change with its start date. Any member may change it.
- **Offer.** `.payCycleOffer(_:store:)` asks to switch after a recurring salary or wage
  is added, or edited to another pay cadence, where the engine's `payCycleOffer` gives a
  cadence. It is compared with the coming cycle where a change is pending. The inflow is
  saved first and stays saved if the switch is declined or fails. An inflow that has
  ended, a one-off, any other type, and an edit leaving the cadence alone never ask.
  The payday starts as the confirmed payday, else a start date from today on, else the
  member picks it. Drafts in planning mode never ask; saving the plan offers once, for
  the first inflow that qualifies.

`PayCycleTests` covers the store, the offers and periods cut short by a change.

## Parity

A native screen shows the figures the PWA shows for the same household. The
engines are the same code (`@nest/js-core`), so parity reduces to feeding them
the same rows. Rows are read as stored: the database keeps breakdown- and
gift-derived budget lines' annual amounts canonical (the edge functions read them
the same way), so the screen does not re-derive them.

`apps/pwa/src/lib/summaryParity.test.ts` builds a household in full PostgREST row
shape, computes the Summary with the PWA's own `summariseHousehold` (derived-line
roll-up included), and snapshots rows and figures into
`apps/ios/NestTests/Fixtures/summary-parity.json`. The test fails when the
fixture drifts; `pnpm --filter @nest/pwa exec vitest run -u
src/lib/summaryParity.test.ts` rewrites it. `SummaryParityTests` decodes the same
rows into the Swift models, assembles the engine input exactly as the screen does
(`SummaryRows.input`), runs the bundled engine and asserts identical JSON.

`apps/pwa/src/lib/budgetParity.test.ts` does the same for the Budget and
Allowance screens: it computes `budgetOverview` over the PWA's mapped rows
(`toPlanBudgetLine`, `toPlanAllowance`, the shapes `BudgetLineList` uses), also
asserts each group equals the Summary's, and snapshots
`apps/ios/NestTests/Fixtures/budget-parity.json`. `BudgetParityTests` runs
`BudgetRows.input` through the bundled engine and asserts identical JSON.

`apps/pwa/src/lib/taxParity.test.ts` does the same for the Tax estimate and EOFY
screens: it computes, with the PWA's own lib functions, the estimate (withholding,
HELP, a capital gain, projected interest and a joint inflow included), each member's
super cap summary, HELP payoff and payslip count, the household year summary and
Medicare levy surcharge test, the private-hospital-cover what-if, a salary-sacrifice
what-if and the planning baseline, and snapshots
`apps/ios/NestTests/Fixtures/tax-parity.json`. `TaxParityTests` runs
`TaxRows.input` through the bundled engine and asserts identical figures.

## Onboarding

`HouseholdGate` (`Screens/Onboarding/`) sits between the sign-in gate and the
`NavigationShell`. It is not a route: until the signed-in user has a household, nothing
else can be saved. `HouseholdGateModel` reads `households` cache-first: a cached household
opens the app at once, even when the refresh fails; a fresh, empty read shows
`OnboardingView`; a failed first read shows `ErrorView` with a retry.

`OnboardingView` mirrors the PWA's `OnboardingScreen`: Create (household name of at most
100 characters, and your name) or Join (invite code, lower-cased as codes are issued, and
your name), calling `create_household` or `join_household`, and Sign out for the wrong
Google account. A call that fails is checked against `households`, so one that took effect
but lost its response counts as a success and never makes a second household. Success
empties the row cache and bumps `AuthModel.householdGeneration`, which reloads the gate,
the pay cycle and the push registration.

The new household then lands on the Summary's [Get started](#get-started) checklist.
`OnboardingTests` cover the gate, the calls and the form's validity; `OnboardingUITests`
run both forms over `OnboardingFixture` (`-onboarding-fixture`, Debug only).

## Summary

`Route.summary` is native (`SummaryScreen`): the "N to review" card
(`TransactionReviewCard`, linking to [Transaction review](#transaction-review)),
shown while the member's `transaction_review` preference is on (an absent row
means off) and N > 0, where N is a head count (`SupabaseAPI.count`) of the
transactions the review screen lists (`TransactionReviewRows.awaitingReview`);
the allocation donut (Swift Charts
`SectorMark`) with a take-home/gross toggle (persisted in `UserDefaults`), stat
tiles and legend; allowance progress per member; the cash-flow Sankey (below);
the reconciliation ledger; and the one-off money note, all in the
[view period](#view-period). The figures come from the engine's `summariseHousehold`.
While planning mode is on, the figures are computed from the sandboxed rows and
the ledger reads `was → now (±change)` against the real rows' figures (see
[Planning mode](#planning-mode)).

### Get started

While the household has no income or no budget, a "Get started" card (`GetStartedCard`)
sits below the review card in place of the empty message. Its steps link to their screens
and tick from the household's own rows, never planning mode's, so nothing is stored:

| Step              | Links to    | Done when                                                                                    |
| ----------------- | ----------- | -------------------------------------------------------------------------------------------- |
| Add your income   | Inflows     | there is an inflow                                                                           |
| Add your budget   | Budget      | a budget line has an amount above $0 (a breakdown's or gifts' line can sit at $0)          |
| Connect your bank | Connections | a member has connected Up, or there is a Redbark or openfeed connection; optional, so it never holds the card open |

`redbark_connection` and `openfeed_connection` are read only while the card shows, and a
failed read leaves the step unticked. The PWA shows the same card (`GetStartedCard`, `lib/getStarted.ts`).

### Cash-flow Sankey

The Summary's cash-flow card is native (`CashFlowSankeyCard`), on the same
income basis as the donut, with the PWA's "Show budget lines" switch and, once
drilled, its "Order budget lines" picker (default order, largest first,
smallest first). The graphs come from the engine's `cashFlow` (`packages/js-core`
`cashFlow.ts`, the PWA's `cashFlowGraph` reading the Summary bundle): both bases,
grouped and drilled, from the same (sandboxed, in planning mode) input as
`summariseHousehold`, once for each [view period](#view-period). Each inflow landing now is a source, a negative buffer is a
Shortfall source, and an allowance stands in for its drawn lines. Geometry comes
from the engine's `sankeyLayout`, the PWA's `sankeyFrame` and `sankeyLayout` at
the chart's measured width: one value-to-pixel scale, the PWA's node ordering and
ribbon routing, and the frame's height, label margin and clipping. `SankeyCanvas`
draws it on a `Canvas` with the tokenised chart colours (`ChartColorKey`):
translucent ribbons in their source's hue, solid bars, and over them each bar's
name and value where the layout places its label, with a halo in the card colour. VoiceOver skips the drawing and
reads one element per flow (`Available to Needs: $2,000.00`), as the PWA's hidden
list does.

Parity is held by `apps/pwa/src/lib/cashFlowParity.test.ts`, which draws the
graphs and the chart's frame and layout with the PWA's own functions for the
Summary parity household and an overspent copy of it (a Shortfall), and
snapshots them into `apps/ios/NestTests/Fixtures/cash-flow-parity.json`.
`CashFlowParityTests` runs the same rows through `SummaryRows.input` and the
engine and asserts identical graphs, screen-reader lines and geometry.

## Breakdowns

`Route.breakdowns` is native (`BreakdownsScreen`): the household's breakdowns, each
with its group and rolled-up totals for the [view period](#view-period) and the year,
pushing a detail screen with the breakdown's items (amount, cadence, figure in that
period) and its totals.
The list and the detail share one `BreakdownsViewModel` (`breakdown` and
`breakdown_item`, each ordered by name as the PWA reads them, plus `members` for the
household a new breakdown joins), so opening a detail loads nothing more and shows
the same snapshot, cached then fresh.

Both levels write, mirroring the PWA's `BreakdownsScreen` and `BreakdownDetail`:

- **List** — "Add breakdown" opens `BreakdownFormView` (name, and the group its
  rolled-up item belongs to, Needs by default), inserting a `generic` breakdown.
  Each row carries an edit pencil, opening the same form in its place, and a
  delete control behind the PWA's "Delete breakdown?" confirmation.
- **Detail** — the toolbar's Edit toggle shows `BreakdownSettingsView` (name and
  group with Save changes, enabled once something changed, and Delete breakdown,
  which pops back to the list once confirmed). "Add item" and each item's pencil
  open `BreakdownItemFormView` (`BreakdownItemForm`: name, frequency with its
  whole-number interval for an every-N cadence, amount of at least zero, a new
  item fortnightly); each item's delete asks "Delete item?" first.

`BreakdownFormState` and `BreakdownItemFormState` hold the rules and the columns a
save writes (an item's `interval_count` always stated, so a fixed cadence clears
it). Every write invalidates `budget_line` and the spend reads, since the
`budget_line` reconcile trigger rewrites the breakdown's derived line; deleting a
breakdown also drops its cascaded items. Breakdowns are never sandboxed by planning
mode, so their writes are always real.

Totals come from the engine's `summariseBreakdowns` (in `packages/js-core`), which
annualises every item with `@nest/plan`'s `annualCents`, sums per breakdown, and
draws each period's figure with `periodAmountsFromAnnual`.
`BreakdownsPresentation` only looks the figures up and labels them (group and
cadence labels mirror `groupLabel` and `formatFrequency`). Parity is held by
`apps/pwa/src/lib/breakdownsParity.test.ts`, which computes the totals with the
PWA's `derivedAmountContext` and `breakdownTotalsByBreakdownId` and snapshots rows
and figures into `apps/ios/NestTests/Fixtures/breakdowns-parity.json`;
`BreakdownsParityTests` runs the same rows through `BreakdownsRows.input` and the
bundled engine and asserts identical figures.

A detail is pushed with `NavigationLink(value:)`, so both shells host the route in a
`NavigationStack` (the sidebar shell's detail column is wrapped in one, as each tab
already is).

## Budget and Allowance

`Route.budget` and `Route.allowance` are native (`BudgetScreen`,
`AllowanceScreen`), sharing `BudgetViewModel` and `BudgetPresentation` with
[Spending](#spending). Budget shows the plan alone; Allowance also shows its
items' actual spend and rules, as Spending does.
Budget lists the six groups with the engine's subtotals in the
[view period](#view-period) (a line
drawn from an allowance counts inside the allowance, which joins Discretionary
in full, so the subtotals equal the Summary's), each line's amount, cadence and
figure in that period, where it routes (allowance, goal or account), and every
member's allowance. The signed-in member (the `members` row
whose `user_id` is the session user) alone sees what is drawn from their
allowance; their allowance links to Allowance, which lists the items drawn from
it. Other members' drawn items never reach the device (row-level security), so
their allowances show only the amount and cadence.

The overdraw guard is fixed copy on Allowance
(`BudgetPresentation.overdrawGuard`): the database refuses an item that draws
more than is left, and an allowance lowered below what is drawn.

A household with one member budgets with plain items and has no allowance
surfaces. `MemberAllowance.budgeted` (as `@nest/plan`'s `budgetedAllowances`)
drops every allowance when the household's `members` hold one row, and every
screen reads allowances through it: Budget's engine input and rows
(`BudgetRows.allowances`), so no allowances block, progress bar or "Draw from
allowance" choice shows; Pay splits' routes; the Summary bundle, so no allowance
row or Sankey node shows; and `SpendTargets`, so no Counts toward picker, Payees
screen or rule offers the allowance. Allowance, reached only from the
allowance row on Budget and Spending, says such a household budgets with plain items
(`AllowanceCopy.soleMember`). The database's `allowance_sole_member` refusal
shows the same copy.

Both screens edit as the PWA does, inline in place of the row
(`BudgetForms.swift`, rules in `BudgetFormState.swift`):

- **Budget lines.** "Add item" at the top and "Add <group> item" in each group open
  `BudgetLineFormView` (`BudgetLineForm`): group, name, frequency (every-N weeks or
  months with its interval), amount, then by group a goal (Savings/Investments), a
  "Draw from allowance" choice (Discretionary, the signed-in member's own allowance
  only) or a "Funded from" account (every `account_directory` account but a super
  fund's balance account), and the management link (a bare domain gains
  `https://`; any other scheme is refused, as `managementUrl.ts`). A group change
  clears what the new group cannot carry. A drawn item that would draw more over a
  year than is left (counting back what the line already draws) shows the fixed
  overdraw copy and cannot be saved; a database `allowance_overdrawn` refusal
  (`NestError.refusal`) shows the same copy. Edit and delete (behind "Delete budget
  item?") sit on each manual line; a line with a management link opens it from
  an icon right after its name, leaving the amounts aligned.
  A manual line can be priced in another currency: once `exchange_rate` holds a
  rate, a **Currency** picker (AUD first, then each rate's currency) sits before
  the amount, whose prefix becomes the currency code, and a note under it gives
  the converted figure and the rate's day ("About $42.41, at the rate on 15 Dec
  2026."). A foreign line's row subtitle shows its price (`USD 27.50`) after
  its cadence and route, so the details every line has stay aligned. Writes carry `foreign_currency` and
  `foreign_amount_cents`; an update of a foreign line omits `amount_cents`,
  leaving the conversion to the database, and choosing AUD clears the foreign
  price.
  As the PWA's, the form also takes **Starts** (default today; backdated or future) and,
  on an edit, a **Change from a date** switch with its day: saving then calls
  `change_budget_line_from`, stopping the item that day and starting a replacement
  with every field the form shows (funding account, goal, allowance and link
  included) and copies of its rules, while
  leaving it off edits in place to correct the item for every period. A line
  spending has counted toward (`budget_lines_with_counted_spend`, read through
  `NestData.rpcRows`) has **Stop budgeting** instead of delete: an inline
  `BudgetLineRetireFormView` takes the stop day (default today, after the start)
  and, when the line is the household default then
  (`household_default_budget_line`), the item that takes over, and calls
  `retire_budget_line`. A future item lists as "Starts <date>" and stays out of
  the subtotals (`budgetOverview` reads `today`); a retired item is hidden. Both
  are real, dated writes, withheld in planning mode.
- **Derived lines** (a gift line or a generic breakdown's) carry an edit pencil and
  a chevron to Gifts or Breakdowns instead of delete. `DerivedLineFormView`
  (`DerivedBudgetLineForm`) edits the group (Needs, Wants or Discretionary), the
  name (read-only on a gift line) and the funding account (a note on a gift member
  line); the amount shows locked. A generic line's name and group are written to
  its breakdown and the line, a gift line's group to the line alone
  (`useDerivedLineEditor`). In planning mode a derived line is read-only.
- **Allowances.** Each allowance row has an edit pencil opening
  `MemberAllowanceFormView` (`MemberAllowanceForm`): amount, cadence and funding
  account, refused below what is drawn (pre-validated, and the refusal's fixed copy).
- **Allowance** lists the member's drawn items with edit and delete, and "Add
  allowance item" opens the form in Discretionary drawn from their allowance.
- **Temporary items** are budget lines in the Temporary group, so everything above
  applies to them. In that group the form adds a required **Ends**, the last day the
  item counts, on or after its first day; it writes `retired_on`, the day after.
  Moving an item out of Temporary clears the end, and moving one in asks for it.
  The row reads "Ends <date>", and an ended item is hidden from Budget. The end
  can be edited, and an item that has not ended can still be stopped or
  changed from a date before it does (`BudgetLine.isOpen`).
- **Maybuy instalments** (`BudgetLine.isManagedInUp`) are a Temporary item with no
  controls, whose subtitle ends "Managed in Up" and names its goal to a member who can
  see it. Spending lists it without actuals or rules, and holds the group's spending to
  its plan without it.

Budget-line writes go to the database, or into the planning sandbox while it is on
(a create included); allowances and breakdowns are never
sandboxed. `BudgetScreen(draft:)` opens a prefilled add form (name and amount,
Discretionary) above the list with the PWA's wishlist note, the entry point for a
promoted wishlist item.

Above the groups, as the PWA's `BudgetLineList`, sit a "Search budget items" box
and a sort control (`SortBar`: Default, Name or Amount, ascending or descending,
persisted in `UserDefaults` under `budget-line-sort`). `BudgetPresentation.groups(search:sort:)`
lists each group's lines whose name contains the trimmed search, ignoring case,
ordered by stored order, name, or fortnightly amount. While searching, groups with
no match, the allowances block, the empty-group copy and the per-group add buttons
are hidden. `apps/pwa/src/lib/budgetLineListParity.test.ts` runs the PWA's own
`visibleBudgetLines` (`lib/budgetLineSort.ts`) over a set of searches and sorts into
`apps/ios/NestTests/Fixtures/budget-line-list-parity.json`;
`BudgetLineListParityTests` must list the same groups and lines for each.

`apps/pwa/src/lib/budgetFormParity.test.tsx` opens the PWA's own `BudgetLineForm`
and `MemberAllowanceForm` on stored rows, records whether each can be saved and the
columns it writes, and runs `normaliseManagementUrl` and `annualCents` over a set of
inputs, into `apps/ios/NestTests/Fixtures/budget-form-parity.json`;
`BudgetFormParityTests` opens the native form state on the same rows and must agree.

`Route.allowance` is outside the nav, so it is reached by `NavigationLink(value:)`
from Budget and Spending; the sidebar's detail pane is a `NavigationStack` for the push.

## Spending

`Route.spending` (`/spending`, the first item of the Review nav group, as in
the PWA) is native
(`SpendingScreen`): actual spend against the plan. It lists Budget's six groups
with their planned subtotals, and Budget's search box and sort, over
`BudgetViewModel` for the plan and `ActualSpendViewModel` for the spend. Each
item (`SpendingRow`) shows its name, any start, stop or end day, its rules button and
its spend; the plan is edited on Budget. The member's own allowance links to
Allowance.

At the top sits the actual-spend bar (`ActualSpendBar`): the Pay cycle / Calendar
month switch (see [View period](#view-period)), "Spent this fortnight"
(or "Spent that fortnight"; "week" or "pay month" on those cycles) over the reconciled
pay-cycle period (`12 Nov 2026 – 25 Nov 2026`), outlined back and forward steppers
(forward disabled on the current period), the period's "$… not budgeted" total
(with any pending part), and a "Not budgeted rules" button. Each group card shows
"$… spent" and "$… left" (positive colour) or "$… over" (negative) beneath its
subtotal once the spend has loaded (`GroupSpendLine`): the sum of its items'
spend in the period, a drawn item counting in its allowance and Discretionary adding
every allowance's.

Calendar month reconciles the 1st to the last day ("Spent this calendar
month"), steps by month, and compares groups with their monthly subtotals. Items on a
cadence shorter than a month are compared over the month at their monthly planned
amount (`SpendWindow.within`). Each range keeps its own place when stepped back.
Everything below about the period holds for the month.

A change of pay cycle cuts a period short (`BudgetSpendPeriods.isCut`). The bar notes
"Shorter than usual, from a change of pay cycle", planned amounts are the cycle's
prorated to the days the period holds of its whole `turn`, and each group states what
it is compared with ("$120.00 of $300.00 spent").

Stepping the bar back to an earlier period (`ActualSpendViewModel.viewing`)
lists the lines in the plan on any of its days (`BudgetPresentation(viewing:)`,
`BudgetLine.overlaps`), each group's subtotal and each item's window plan
prorated by the days each line was in it (`BudgetLine.activeShare`), a line
starting or stopping inside it noted "Started <date>" or "Stopped <date>", and a
line retired by today without a rules button.

Beneath each item started by the period, and each allowance, `ItemSpendLine`
compares its actual with its plan over its own window (`SpendWindow`): cadences no
longer than the pay cycle per pay-cycle period, longer ones up to monthly per calendar
month,
quarterly per quarter, biannual and annual per financial year, every-N cadences
per the shortest of those holding a whole turn. The month, quarter and year are
the ones holding the period's last day, or today in the current period
(`BudgetSpendPeriods`). A second line compares the financial year to date with
what should have accrued: the annual amount's share of the year's days run, from
the item's start where that falls in the year, through the day before it retired. Pending spend counts and is named
(`incl. $… pending`). An allowance's actual is what counts toward it plus its
drawn items the member can see.

Each manual or derived item, and the member's own allowance, has a rules button
(withheld in planning mode) opening `SpendRulesSheet` for that target, as does
"Not budgeted rules": the target's live rules in the household's order, each
condition in words with "Applies from <date>", moved up or down among the
target's own rules (`reorder_spend_rules`, the others keeping their places),
edited, stopped, or added. Its Rule order link opens `SpendRuleOrderSheet`:
every live rule the member can see, in the household's order, each naming its
target above its conditions in words, moved up or down across targets
(`reorder_spend_rules`, from now; a co-member's private rules keep their slots). The rule form ANDs payee (contains or is), Up
categories, accounts, amount (any, exactly, or between) and Up message / Up note
/ Nest note text, and previews the spend from the last 90 days it matches
(`SpendRuleConditions.matches`, mirroring `spend_resolution`'s tests) and would
take, headed "Would count N transactions from the last 90 days here", with where
each counts now: not spend a member sent somewhere (a split
included), nor spend a live rule ahead of it takes. A new rule goes last in the
household's order and an edited one keeps its place; a co-member's private rule,
known only by its claim, is ahead of a new rule and of an edited one whose saved
conditions it beat. Where visible rules ahead take some of the draft's matches,
the form names them (target and conditions) and how many they take, with "Put
this rule ahead of them": on, the preview counts those matches too, and saving
moves the rule just ahead of the earliest of them, from now (after creating a
new rule; an edit with unchanged conditions and no backdate writes only the
order). "Also apply to earlier transactions" backdates an
add, edit or stop to a chosen day (the financial year's start by default); the
first press previews what would move (`preview_spend_rule`) and the second saves.
Refusals show fixed copy (`SpendRuleCopy`). Closing the sheet reloads the spend.

An item with an implicit rule (`item_spend_rules`: every manual Needs, Wants, Discretionary
and Temporary item) shows it read-only at the top of its sheet, above "The
household’s rules": "From the item’s details" with its conditions in words
(payee contains its name, its funding account, amount 10% either side of its
amount) and "Starts <date>" or "Until <date>" outside an open lifespan, then a
footer saying it is built from the item's name, amount and funding account, so
there's no need to add it as a rule, and that the household's rules below win
where both match. Editing the item changes it; a budget-line write (including a
planning commit) drops the cached `item_spend_rules`, spend reads and counted
spend (`SpendReads.lineWrites`).

`ActualSpendViewModel` loads independently of `BudgetViewModel`, so a failed
spend read shows `NestError`'s fixed copy in the bar and leaves the items in
place. The period comes from the engine's `payCyclePeriod` entry over the
stored pay cycles and `inflows` (planning mode cannot move it), a calendar month from today alone, and the spend from
`actual_spend_by_target` for each distinct period at once via
`NestData.rpcRows`; see
[`up-ledger-sync.md`](up-ledger-sync.md#3-reconcile-actual-spend-vs-budget).
A budget-line write drops the cached spend reads and reloads them.

## Goals

`Route.goals` is native (`GoalsScreen`), laid out as the PWA's Goals page: the
Refresh button (an `up-sync` edge-function call, also on pull-to-refresh), the
funded goals, the full-width lime "Add goal" button, an Upcoming section for
queued goals, and a collapsed Reached section, headed with its count, for queued
goals at their target. A goal is a bordered card below 768pt (name, status badge, `$balance of
$target`, percent, progress bar, ETA line, synced-saver note, linked contribution)
and a dense table row from 768pt (name and badge, percent, progress, target,
fortnightly funding, controls, ETA caption), as `GoalList` renders by width.

Rows are `savings_goal` (ordered by `queue_position`, `name`), `budget_line`,
`accounts_with_balance` (`source != manual`, `type = savings`, the savers a goal
links to) and `members`. `GoalsEngine` reads each goal's funding from the engine's
`budgetOverview` (a line's fortnightly figure without its interval, as the PWA's
`contributionForGoal` reads it) and projects the whole list with `projectGoalQueue`;
`GoalsPresentation` partitions funded from queued goals (queued by position then
name), splits the queued ones by `alreadyMet` into Upcoming and Reached, and builds
each status flag and ETA line, mirroring `goalDisplay` and `queuedGoalDisplay`. Under planning mode the sandboxed rows are projected and the
real rows are projected again as the baseline, so a funding or ETA the sandbox moved
reads `real → proposed (±change)`.

A goal Up manages (`SavingsGoal.isManagedInUp`) carries a "Managed in Up" badge and
one control, Planning settings. It opens `ManagedGoalForm`: Up's name, target, date
and balance read-only, "Open Up", then the modelled rate and planned contribution,
which alone are written (`GoalSettings`). `UpApp` holds the `up://` link, which opens
the app rather than one saver (Up documents no link to a saver), and falls back to
Up's App Store page when nothing opens it; the Mac shows "Make changes in the Up app
on your phone." instead.

An Up Maybuy (`SavingsGoal.isMaybuy`) is always listed with the active goals, its ETA
line naming the instalment and the last one's day, or that it is paused or saved. Its
form shows the price, instalment and last instalment, and keeps the modelled rate
alone; it has no "Add budget item". The other goal pickers leave it out.

Writes use the PWA's calls: `POST`, `PATCH` and `DELETE` on `savings_goal`, the form
sending every column it edits (`null` included) so clearing a field clears it. The form
(`GoalForm`/`GoalDraft`) has the PWA's fields, validation (name and target required)
and copy; delete asks for confirmation. A queued goal's grip drags it, without a long
press, onto the outlined row, and the menu beside the grip (and VoiceOver actions)
moves it up or down a place; reached goals keep their slots
(`GoalsPresentation.reordered`). The drag is a `DragGesture` on the grip alone, so a swipe
elsewhere scrolls. Either writes `queue_position` alone on the goals that moved (as
`reorderQueue` does, and the MCP `reorder_savings_goal_queue`). The order shows at once
and holds until its save and reload land; a failed save restores the stored order and
shows an error above the list. While planning mode is on, create, edit, delete and
reorder go to the sandbox (`PlanningStore.create`/`update`/`delete`), not the database.

Each goal's "Add budget item" (a labelled button on the card, a plus icon on the
row) opens `GoalBudgetLineForm` beneath it: `BudgetLineFormView` seeded by
`BudgetLineFormState(funding:)`, limited to the groups that can link a goal, and
saved through its own `BudgetViewModel`, which also loads the rates and goals it
offers and sandboxes the item in planning mode. The goals reload once it saves.

The page title is the shell's navigation title. `GoalsScreen(draft:)` opens a
prefilled add form (name and target, no date, as `GoalDraft(promoted:)`) above the
list with the PWA's wishlist note, the entry point for a promoted wishlist item.

`apps/pwa/src/lib/goalsParity.test.tsx` computes each goal's funding, progress, status
flag and ETA with the PWA's own `goalProjection` helpers and snapshots rows and
figures into `apps/ios/NestTests/Fixtures/goals-parity.json`; `GoalsParityTests` runs
the same rows through `GoalsEngine` and `GoalsPresentation` over the bundled engine
and asserts identical figures. `NestUITests` drags, swipes and uses the menu on
`GoalsFixture`, an in-memory household a Debug build shows for `-goals-fixture`.

## Deductions

`Route.deductions` is native (`DeductionsScreen`): each member's deductions for a
financial year with a running total, groups of payments, the receipt-first Add card,
the bulk receipt review and drag-to-group filing, laid out like the web
`DeductionsScreen` (`FormKit.swift` in `DesignSystem/` holds the matching page title,
cards, inputs, segmented control, select, alert and Add button). Rows come from
`member`, `deduction` and `deduction_group` (scoped to the year, ordered as the PWA
hooks read them) and `deduction_receipt`. The financial-year picker offers the years the
engine reports (`financialYearOptions`), opening on the household's current one.

- **Add card.** Opens on the kind of deduction (work expense, donation, tax agent fee),
  the receipt input (a file, a photo, or files dropped on it) and "Enter details
  manually". One receipt is stored under the id the form minted and read through
  `deduction-extract` (primed for the kind), or by the on-device model first when Apple
  Intelligence is ready (see Uploads); the read pre-fills the description, amount
  and date the member has not typed (`DeductionFormState.prefill`), and every failure
  reads as its own note without blocking the save. Several receipts go to the bulk
  review instead. A deduction saves through `create_deduction_with_receipt`.
- **Suggested group.** A read also looks for the one of the member's standard groups the
  receipt clearly belongs to, and the form preselects it in the Group picker for the member
  to confirm, in the single form and the bulk review alike (`DeductionExtraction.groupID`).
  No clear match selects none, and no group is ever created. A group the member picked, None
  included, is never replaced; a replacement receipt with no match clears only a suggested
  one. A donation, and a payment added from within a group, takes no suggestion. A server
  read sends `memberId`, and the function sends that member's group names and recent payment
  descriptions and dates to Anthropic with the receipt; an on-device read matches on the
  device from the rows already loaded (see [Uploads](#uploads)).
- **Bases.** A work expense is a dollar amount (apportioned by a work-use percentage), a
  distance (cents per kilometre, with the ATO cap warning) or hours worked from home
  (fixed rate). The figures come from the engine's `deductionFigures`; a donation or tax
  agent fee is always claimed in full. Editing keeps the basis and reopens on the full
  cost.
- **From a transaction.** `DeductionsScreen(draft:)` takes a `TransactionDeductionDraft`
  (Transaction review's "Create deduction") and opens the signed-in member's add form
  prefilled with the transaction's description (`Card purchase` when blank), absolute
  amount and local date, in that date's financial year
  (`DeductionsPresentation.financialYear(ofISODate:)`). The member picks the category,
  basis and work use as usual and can still attach a receipt; a receipt read never
  overwrites the transaction's figures, but can suggest a group. The save sends
  `transaction_id` in the `create_deduction_with_receipt` payload (`DeductionWrite.transactionID`, create only).
  A deduction with a `transaction_id` shows a `From <description> · <date>` link beneath
  its row, opening that transaction in review; the transactions are read by id after the
  deductions load (`DeductionsContent.sourceTransactions`) and a transaction the member
  cannot see is left unnamed.
- **Groups.** A group collapses to its name, payment count and total (summed from its
  payments). A payment's grip drags it onto a group, between groups, or onto the
  ungrouped list; valid targets are outlined while dragging (`DeductionDrop`, the rules
  of `deductionDrop.ts`). A donation files itself into the donations group and has no
  grip.
- **Uploads.** `Screens/Uploads/` holds the shared upload rules (25 MiB limit, stored
  content type, key names, HEIC to JPEG), the bulk queue (at most 20 files open, three
  read at once, independent failures, a halt when reading is off) and `BulkUploadPanel`,
  the review with Save selected. Receipts are stored in the private `receipts` bucket.
  Receipts not yet saved wait on the screen until saved or discarded (`ReceiptReviews`,
  see [Uploads](#uploads)). Leaving an add form with a receipt attached keeps it as a
  draft, in its group; Cancel deletes it, as does leaving a form opened from a
  transaction, which can be opened from that transaction again.
  The queue and review are reusable by any surface that reads uploaded documents.
- **Shared files.** Files shared from other apps reach the signed-in member's queue as
  described in [`ios.md`](ios.md#share-extension). Only Deductions takes them: a sheet
  over the shell opens it whichever screen is showing, and the Payslips screen never
  reads the inbox.

`apps/pwa/src/lib/deductionsParity.test.ts` computes the form figures (cents per
kilometre, fixed-rate hours, work-use apportionment), the year options, each group's
payments and total, and every drop's outcome with the PWA's own functions, and snapshots
rows and figures into `apps/ios/NestTests/Fixtures/deductions-parity.json`.
`DeductionsParityTests` runs the bundled engine and the screen's presentation over the same
rows and asserts identical results.

## Net worth

`Route.netWorth` is native (`NetWorthScreen`), laid out as the PWA's Net worth tab: the
page title, an Edit / Done button (shown when an other or excluded account exists), the
Total net worth card, the collapsible **Projected forward** card with the projected end
figure under it, then the Super, Other accounts, Equity (with its valuation note),
Liabilities and collapsed Excluded from net worth groups. An account is a dense row (name,
balance, a "Deleted at source" pill and caption for one its source dropped); the glyphs
and chart bands use the PWA's net worth hues (`NetWorthColor`). Equity lists each grant at
its vested value and each held share or ETF at its last traded price; liabilities show the
home loans and each member's HELP debt as negative figures.

Rows are `accounts_with_balance` (by name), `members`, `super_profile`,
`super_contribution`, `tax_profile` and `deduction` (scoped to the financial year),
`help_debt`, `inflows`, `savings_goal`, `budget_line`, `equity_grant`, `equity_exercise`,
`equity_sale` and `trade`. The figures come from the engine's `netWorth`
(`netWorthOfRows` in `@nest/household`, which the PWA's `computeNetWorth` and
`NetWorthSection` use too): the super balances accrued by the contributions the inflows
imply, each grant valued by `@nest/plan`, held shares valued by `@nest/tax`, the HELP
payoff schedule, and `projectNetWorth` year by year. `NetWorthPresentation` only words and
groups them. Under planning mode the sandboxed inflows, goals and budget lines are
computed and the real rows are computed again, so the total and the projected end figure
read `real → proposed (±change)`.

The projection chart (Swift Charts: stacked areas for super, cash and other, and equity
when any vests, with the net worth line) has the horizon control (5y, 10y, 20y, 30y, To
retirement), persisted in `UserDefaults` under `net-worth-projection-horizon`; touching the
chart shows that year's itemised assets and liabilities, as the PWA's tooltip does. The
screen projects under the assumptions saved on the Super screen (the defaults until any
are), and To retirement runs to the retirement age of the member furthest from it, by their
date of birth (30 years when none is recorded).

In Edit mode an other or excluded account's eye control saves
`accounts.exclude_from_net_worth` (a household-wide flag). Removing an account its source
dropped stays in the web app.

`apps/pwa/src/lib/netWorthParity.test.ts` assembles the Net worth tab's figures the way
`NetWorthSection` does (a household with super, a home loan, a credit card, an excluded
and a dropped account, a HELP debt, option and share grants with an exercise and a sale,
and trades) and snapshots rows and figures into
`apps/ios/NestTests/Fixtures/net-worth-parity.json`; `NetWorthParityTests` runs the same
rows through `NetWorthRows.input` and the bundled engine and asserts identical figures.

## Accounts

`Route.accounts` (`/accounts`, the Grow group after Net worth) is native
(`AccountsScreen`), laid out as the PWA's Accounts tab: the title and intro, then every
account the member can see grouped by type (Spending, Savings, Offset, Credit, Home loan,
Other; empty types omitted), each group headed by its label and summed balance. An
account is a dense ruled row on iPad and Mac (icon and name, owner, source, balance) and a
bordered card on iPhone (name over `owner · source`, balance beside); the icon is the
name's leading Up emoji or a wallet glyph, the owner a member's name or Joint, and
"Deleted at source" and "Not in net worth" pills qualify the name. Balances are neutral
unless negative. With no accounts it shows the PWA's empty state, pointing at
Connections. Read-only: net-worth inclusion is set on Net worth.

It reads `accounts_with_balance` and `members`, each ordered by name, through
`AccountsViewModel`. There is no engine figure: `AccountsPresentation` groups and labels
the rows as the PWA's `groupAccountsByType`, `accountOwnerLabel` and `ledgerSourceLabel`.
`apps/pwa/src/lib/accountsParity.test.ts` snapshots rows and the groups the PWA lists
into `apps/ios/NestTests/Fixtures/accounts-parity.json`; `AccountsParityTests` asserts
`AccountsPresentation` lists the same.

## Planning mode

Planning mode is native: `Route.planning` (`PlanningScreen`) and
`Route.planningMode` (`PlanningModeScreen`, the on/off switch in Settings).
`PlanningStore` (`Screens/Planning/`) holds the signed-in household's sandbox on
the device, in `UserDefaults` under `planning-mode:<household id>`, in the same
shape the web app keeps in `localStorage`: per table (`inflows`, `budget_line`,
`savings_goal`) a `PlanningLayer` of field patches by row id, created rows and
deleted ids. It is a separate sandbox from the web app's, which lives in the web
view's own storage, so a change held in one does not appear in the other.

`PlanningLayer.apply(to:)` lays a layer over a table's rows: hidden rows dropped,
patches merged by column name, created rows appended. `SummaryRows.sandboxed(by:)`
and `BudgetRows.sandboxed(by:)` apply all three layers. Screens read
`PlanningStore.revision` as their `.task(id:)`, so they reload (cached rows, then
fresh) whenever the sandbox moves.

- **Summary** computes the engine's `summariseHousehold` twice while the sandbox
  is on, once from the sandboxed rows and once from the real ones; `LedgerCard`
  shows `ComparedAmount` per row. The cash-flow Sankey draws the sandboxed rows. **Budget** and **Allowance** read and write the
  sandboxed lines and read the sandboxed goals, and **Spending** reads the sandboxed lines. Breakdowns are not sandboxed, as in the web app.
- **Planning** shows the projected impact (buffer, available, outgoings, saving:
  real vs proposed vs change), the pending changes (an Edited / New / Removed pill,
  `was → now`, and a Reset per row), a what-if list (an inflow's stated amount, a
  manual budget line's amount, a goal's target; a line derived from a breakdown or
  gifts, and a goal or budget line Up manages, are read-only), and Save, Discard and Exit. `PlanningBanner` tops Summary,
  Budget and Spending while the sandbox is on and links to Planning.
- **Save** calls `commit_planning_changes` with the same nine arguments as the web
  app (`CommitPlanningParams`), invalidating the three tables' cached rows. A
  failed save keeps every pending change and shows the error's fixed message. A saved
  salary or wage may offer a [pay cycle](#pay-cycle) switch.
- Goals creates, edits, deletes and reorders into the sandbox, Budget and
  Allowance create, edit and delete manual budget lines in it, and Inflows creates,
  edits and deletes inflows in it; Planning lists, applies and saves each created row.

`apps/pwa/src/lib/planningParity.test.ts` applies a sandbox (an edited and a hidden
inflow, edited, hidden and added budget lines, an edited goal) with the PWA's own
`applyOverrides`, computes `summariseHousehold` for the real and the sandboxed rows,
and snapshots rows, sandbox and both figures into
`apps/ios/NestTests/Fixtures/planning-parity.json`. `PlanningParityTests` applies
the same sandbox with `PlanningLayer.apply(to:)`, runs the bundled engine, and
asserts both Summaries are identical.

## Wishlist

`Route.wishlist` is native (`WishlistScreen`), laid out as the PWA's: the page title
and intro, a sort control (title or amount, ascending or descending, persisted in
`UserDefaults` under `wishlist-sort`), each item as a dense row on iPad and Mac and a
bordered card on iPhone (name, owner pill, note, amount, a promote menu, edit and
delete), the inline add and edit form, and a confirm alert before a delete. It reads
`wishlist_item` and `members`, each ordered by name, through `WishlistViewModel`.

Writes go through `NestData` as the PWA's hook does: an insert carries the household
(from the members rows), an update sends `name`, `amount_cents`, `member_id` and
`note` (the last two as `null` when cleared), and a delete filters by id. The form
requires a name and a positive amount and trims the name and note, as `WishlistForm`.

"Make a savings goal" and "Add to budget" push the native Goals or Budget screen
(`navigationDestination(item:)` on a `WishlistPromotion`) with the item's
`PromoteDraft` (name and amount), which opens that screen's add form prefilled, as
the PWA's `takeGoalDraft` and `takeBudgetDraft` do. The wishlist item stays.

There is no engine figure: parity is the order, owner and amount of each row.
`apps/pwa/src/lib/wishlistParity.test.ts` snapshots rows and, for all four sorts,
the rows `WishlistScreen` lists into `apps/ios/NestTests/Fixtures/wishlist-parity.json`;
`WishlistParityTests` asserts `WishlistPresentation` lists the same.

## Tax estimate and EOFY

`Route.tax` (`TaxScreen`) and `Route.eofy` (`EofyScreen`) are native, sharing
`TaxRows`, `TaxViewModel` (`Mode.tax` / `Mode.eofy`) and `TaxPresentation`, laid out
as the PWA's `TaxEstimateView` and `EofyScreen` (cards, type, spacing and copy).
Rows are scoped to the financial year as the PWA hooks scope them (`tax_profile`,
`super_contribution`, `super_profile`, `deduction`, `payslip`, and on EOFY
`deduction_group`), and the figures come from the engine's `taxScreen`
(`packages/js-core/src/taxScreen.ts`), which runs the same estimate, super cap
summary, HELP payoff and payslip withholding the PWA runs; the screens only label
and split them.

- **Tax** shows the Household card and a card per member: take-home headline,
  gross and total tax, the take-home-versus-tax bar, the one-off and capital-gain
  notes, the withholding position, the HELP payoff line, the gross-to-take-home
  waterfall and income and tax build-up tables behind "Show breakdown", the
  salary-sacrifice what-if (`salarySacrifice`), and the Medicare levy surcharge
  what-if for private hospital cover (`mlsWhatIf`). While planning mode is on the
  estimate is computed from the sandboxed inflows and goals and from the real ones,
  and each card shows `real → proposed (±change)`.
- **EOFY** reads the selected financial year (any year with a tax config): the
  share control, the Household year summary with the Medicare levy surcharge test
  (`householdYear`, the dependent-children count is local state), and a card per
  member with the tax estimate and withholding position, deductions (grouped, each
  with its receipt link and workings), super caps, HELP debt and payslip documents.
  Receipt and payslip links sign a short-lived Storage URL on tap and open it.
- **Share link** creation calls the `share-create` edge function and revoking calls
  `revoke_share_grant`, as the PWA does (see [`eofy-sharing.md`](eofy-sharing.md)).
  The plaintext link is shown once after creation, with Copy link; the share page
  `/share/eofy/:token` stays web.

The Tax estimate and EOFY entries in the nav are unchanged; the screens register
only through `Route.content`.
## Inflows

`Route.inflows` is native (`InflowsScreen`), read and write: the household's inflows
(ordered by name, with ended inflows and paid one-offs sunk to the bottom and dimmed),
and the add/edit form with every field the web form has (taxability, member, type,
recurring or one-off, frequency and interval, amount or a wage's rate and hours, the
pay cadence and its interval, arrives-every-pay-period, employer super, joint income
and its split, confirmed payday, effective dates, and a one-off's date, tax treatment
and years of service). It follows the PWA's look: a bordered card per inflow on a
compact width and a dense ruled row (name, type, amount, cadence badge, figure in
the [view period](#view-period)) on a wide one, the lime add button, the inline form on the elevated surface
with each field's label and dimmed description, and the delete confirmation. The form
controls live in `InflowFormControls.swift`.

`InflowFormState` holds the form's rules (what a change resets, `canSubmit`, the
columns a save writes) as the PWA's `InflowForm` does, so a save sends the same
`InflowInput` columns, with every unset one an explicit `null`. A create inserts with
the household id; an edit patches by id; a delete removes by id. While planning mode
is on the three writes go into the sandbox's `inflows` layer instead (`PlanningStore.create`
holds a created row), as the web app's household collection does, and the screen shows
the sandboxed rows. A saved salary or wage may offer a
[pay cycle](#pay-cycle) switch.

Figures come from two engine entry points in `packages/js-core`: `summariseInflows`
(each inflow's figure in every period from its annualised gross, `null` for a one-off) and
`previewInflowDraft` (the stated annual total, the per-payment note and a one-off's
tax-free, assessable and concessional split, shown under the fields as the web form
does). `describePerPayment` and `previewOneOffPaymentSplit` live in `@nest/plan` and
`@nest/household` so the web form and the engine share them. `InflowsPresentation`
mirrors `InflowList`'s labels and captions. Parity is held by
`apps/pwa/src/lib/inflowsParity.test.ts`, which computes the per-period figures and
the form's draft figures with the PWA's own functions and snapshots rows and figures
into `apps/ios/NestTests/Fixtures/inflows-parity.json`; `InflowsParityTests` runs the
same rows and drafts through the bundled engine and asserts identical figures.


## Gifts

`Route.gifts` is native (`GiftsScreen`), drawn to match the PWA's Gifts tab: the
display title with Refresh and Manage, the collapsible "From your card" inbox
(link a candidate to a gift, the ad hoc buffer or nothing yet, optionally split
into portions across several, set it aside as "not a gift", undo),
the Total, "Unassigned purchases" (add, edit, delete, assign to a gift or the ad
hoc buffer) and "Ad hoc gifts" (edit the buffer amount, add, edit, delete a
purchase with an optional recipient tag) cards, the By occasion / By person
control (persisted in `UserDefaults` as `gift-group-by`), and a collapsible card
per group whose rows expand to their purchases (add, edit, split, delete) and budget
edit and delete, with "Add gift budget" fixed to the group's occasion or person.
Manage reveals `GiftManagementView`, the PWA's `GiftManagement`: members'
permanent recipients as fixed rows, then external recipients and occasions (an
optional date) to add, rename and delete, each delete confirmed with its cascade
warning. `GiftBudgetForm` hides the pairing on an edit, blocks a duplicate
pairing, and swaps the date field for the occasion's own date where it has one.
Refresh calls the `up-sync` function, as the PWA does, then reloads. Writes are
the PWA's own PostgREST calls (`gift_recipient`, `gift_occasion`, `gift_budget`,
`gift_purchase`, `gift_transaction_dismissal`, `gift_discretionary_budget`) with
the same field rules. Splitting (`GiftSplitForm`, `GiftSplitDraft`; the PWA's
`GiftSplitForm` and `lib/giftSplit.ts`): any purchase row's Split action divides it — a linked purchase, its whole
card payment — into portions, each counting against a gift, the ad hoc buffer or
nothing yet, saved through `split_gift_purchase` once they add up; a linked
payment is inserted as one purchase per portion. A portion of a split payment
carries a `Split` pill, and a linked purchase's edit form keeps the payment's
amount and date.

Totals, grouping, ordering, the inbox, the link choices and the gift budget form's
check (`checkGiftBudgetDraft`) are plain arithmetic, so `GiftsPresentation` ports
`lib/gifts.ts` and `lib/giftCandidates.ts` to Swift
rather than adding an engine entry point. `apps/pwa/src/lib/giftsParity.test.ts`
snapshots rows and those figures into `apps/ios/NestTests/Fixtures/gifts-parity.json`;
`GiftsParityTests` presents the same rows and asserts identical figures.

### Privacy

A member's own recipient is permanent and has no edit or delete. On their own gift
(a budget for that recipient) they may edit the agreed amount, as the PWA allows,
but purchases for it, or ad hoc purchases tagged to that recipient, are
hidden by row-level security (`private_gift`). The device never widens that:

- `gift_purchase` and `transactions` (the tables RLS withholds) bypass `RowCache`
  (`cached: false`), so only a fresh read is shown and no stale row can outlive a
  change to what RLS hides. The cache is otherwise keyed per user and cleared on
  sign-out.
- `GiftsRows.visible(to:)` drops those purchases again, with the transactions and
  dismissals they claim, before the content reaches the view model, so nothing
  hidden can reach the figures even through a stale response.
- A budget for the member's own gift reports no spend (as MCP `list_gifts` does):
  its row shows only the budget, and a group or total made up only of such gifts
  shows only the budget. Such budgets are left out of the link choices.
- Gift rows are not exposed to Spotlight or App Intents. A "Gifts" App Shortcut
  only opens this screen.
- A gift-candidate notification's **Not a gift** action writes the same
  `gift_transaction_dismissal` as the inbox's set-aside control
  (`GiftDismissalValues`), without opening the app; **Link to a gift** opens this
  screen (see [`ios.md`](ios.md#push-notifications)).

`GiftsViewModelTests` covers hidden rows never reaching the content or
presentation, the cache never serving another user's rows, purchases and
transactions never being cached, the no-spend budget, members' recipients staying
fixed, and a recipient editing their own gift's agreed amount without its spend.

## Pay splits

`Route.splits` is native (`SplitsScreen`), laid out as the PWA's Splits page: the
"Paid into" chooser (spending accounts from `account_directory`, clearable), the
"Choose the account you're paid into" callout until one is set, a sort control
(title or amount, with a direction toggle, persisted in `UserDefaults`), the
"Stays in your pay account" panel, "Recommended pay splits" with its "N to
update" badge, and the Unassigned alert. Rows render as bordered cards on
compact widths and as dense ruled rows on regular widths, each expanding to the
budget lines behind its total. A drifted or never-confirmed row has the warning
stripe, an "Update" badge, the change (`was $350.00 → $400.00 / fn` or
`Not set yet`) and Confirm / Mark as set; one confirmed for another pay cycle has a
"Set again" badge and names both (`was $400.00 / fn → $870.00 / mo`); a confirmed row has the subdued clear
control.

Routing comes from the engine's `paySplitRoutes` (in `packages/js-core`), which
runs `@nest/plan`'s `assignmentsByAccount` over the budget lines, goals and
allowances and returns accounts in routing order, each with weekly, fortnightly and
monthly amounts; the screen shows the pay cycle's. `SplitsPresentation` mirrors
the rest of `SplitsScreen` in pure functions: rounding up to $5, drift,
recommended-versus-stays, sorting, and the PWA's copy. Rows are `budget_line`,
`savings_goal`, `account_directory`, `super_profile` (current financial year;
super-linked accounts are not split targets), `pay_split`, `households`
(`pay_account_id`), `members`, `member_allowance`, `household_pay_cycle` and
`inflows`. The budget lines routed are those active on the engine's `nextPay` day,
and the intro names the payday ("for your pay on 15 Jan 2027") when one is confirmed.

Confirm calls `confirm_pay_split` with the amount and the pay cycle's cadence, clear deletes by `account_id`, and the chooser calls
`set_household_pay_account` (a cleared account is sent as `null`). Each
invalidates its table's cache and reloads; a failed write shows a fixed message
and leaves the screen as it was. Nothing is left on the web.

`apps/pwa/src/lib/splitsParity.test.ts` computes the routing, rounded figures,
drift flags and grouping with the PWA's own plan functions for a household with
and without a pay account, and snapshots rows and figures into
`apps/ios/NestTests/Fixtures/splits-parity.json`. `SplitsParityTests` runs the
same rows through `SplitsRows.input`, the bundled engine and `SplitsPresentation`
and asserts identical figures.

## Payslips

`Route.payslips` is native (`PayslipsScreen`): one section per member with their
payslips for the current financial year, most recent pay period first, laid out as the
PWA's `PayslipsScreen`: the page title and intro, then per member the name and slip
count, the year-to-date grid (YTD gross, withheld, super, each with its variance and
coverage note), the reported-year-to-date cross-check, the year's position on pay no
period measures, their net pay received in Up, the upload review, the slips and an
**Add payslip** button, with a closing note on joint-account salary credits no member
can be tied to. A slip is
a collapsed card (a dense row on a wide screen) showing the period, pay date, gross
and one headline variance pill; expanding it shows the gross / tax withheld / super /
net quartet with variances, the Up credit that carried the net (or that none was
found), the per-inflow earnings groups, the per-component tax
groups, the part-cycle and unmeasured-gross notes, the note and a link to the stored
document (a signed URL; a type that is not safe to show inline is saved, not rendered).
Adding, editing and deleting happen on the screen.

Rows are `members` and `inflows` (by name), `tax_profile`, `super_contribution` and
`deduction` (scoped to the year), `help_debt`, `payslip` (scoped to the year, `period_end`
descending), `payslip_line` and `transactions` (`kind = income`, positive, posted from a
day before the year opens to a week past its close, in local time, as the PWA's
`useSalaryCredits`; each credit is dated on its local day). The figures come from the engine's `payslipsOverview`
(`packages/js-core/src/payslips.ts`): it runs the household tax estimate over the rows,
measures each slip with `@nest/plan`'s `payslipVariance` against the member's annual
liability, HELP repayment and concessional contributions, and returns each member's
variances, year-to-date totals, reported totals, positions and unmeasured positions, and
the household's net-pay corroboration (`corroborateNetPay`, null with no credits), the
measurements `PayslipsScreen` renders. `PayslipsPresentation` only looks them up and
words them (period and date labels, the headline pill, coverage and reported notes, the
PWA's `NetPayReceived` copy).
`apps/pwa/src/lib/payslipsParity.test.ts` computes them with the PWA's own
`lib/payslips.ts` and snapshots rows and figures into
`apps/ios/NestTests/Fixtures/payslips-parity.json`; `PayslipsParityTests` runs the same
rows through `PayslipsRows.input` and the bundled engine and asserts identical figures.

### Add and edit form

`PayslipFormView` mirrors the PWA's `PayslipForm`: pay period, paid-on date, the
gross / tax withheld / super / net quartet, earnings lines (each drawing on one of the
member's taxable inflows) and tax lines (each naming PAYG or STSL), salary sacrifice,
year-to-date figures and a note. The financial year is derived from the payment date, or
the period end where there is none, and shown back. `PayslipDraft` holds the state:
a read pre-fills only the fields and line kinds the member has not made their own (a
saved slip's figures are theirs from the start), an earnings line's inflow is matched
only by an exact name, and an unplaced tax line holds the save. `PayslipAttachmentModel`
stores a chosen document under the slip's id before reading it through `payslip-extract`
(the PWA's `usePayslipAttachment`): every failure is a note beside the editable figures,
and an object no saved row references is deleted when it is cleared, replaced or the
form is left. A slip and its lines save in one `upsert_payslip_with_lines` call under
the id the form minted, so a retry rewrites the same slip.

### Uploads

`Screens/Uploads/` holds what every surface that takes files shares:

- `UploadRules` — the PWA's `uploadFile.ts`: the 25 MiB limit and its message, content
  type and extractability decided by extension, safe storage key names, and HEIC/HEIF
  converted to an upright JPEG where it decodes.
- `PhotoStraightener` — the copy of a stored photo (JPEG, PNG, GIF, WebP) sent with every
  server read as `straightened`: opened upright by its recorded orientation, at most
  2400 px on its long edge, its page flattened (`VNDetectDocumentSegmentationRequest`,
  `CIPerspectiveCorrection`) and then turned level by the median angle of its recognised
  text, from 0.2 to 30 degrees. Each step is dropped when under 90% of the recognised
  characters survive it. A photo that needs nothing, holds no text or cannot be fetched is
  read as stored, and the stored file is never changed. PDFs, scanned ones included, are
  not straightened. See
  [`on-device-extraction.md`](on-device-extraction.md#straightening-photos-first).
- `OnDeviceExtraction` — routes a stored payslip or receipt (only receipts have
  an extractor) through a registered `OnDeviceExtractor` when the system
  language model is ready (an eligible device, Apple Intelligence on, model
  downloaded; checked through `SystemLanguageModel.availability`) and the
  per-device `OnDevicePreference` is on, and otherwise through the server
  functions. The preference
  (`UserDefaults`, on by default) is the "Read documents on this device" switch on the
  Documents settings route (`Route.documents`, `DocumentsSettingsScreen`, native only);
  with the model unavailable the switch is disabled and off, showing why
  (`OnDeviceUnavailability`: device not eligible, Apple Intelligence off, model
  not ready). The file is fetched from Storage, so only readable types route. An
  extractor's not-a-document and unsupported verdicts map to the same outcomes and copy
  as the server's; any other failure falls back to the server. Trade documents have no
  on-device route and always use `trade-extract`.
- `DeductionReceiptExtractor` — the registered receipt extractor. The text comes from the
  PDF's text layer (`DocumentText`; PDFKit), or Vision `VNRecognizeTextRequest` over an
  image, straightened first, or a scanned PDF's rendered pages (at most 3 pages); image input to the model is
  not used. The system model (`@Generable` `GeneratedReceipt`, every field nullable,
  greedy sampling) reports the description, date and amount as printed, and the app
  converts them as `fields.ts` does (`PrintedText`, `ReceiptReading`; a date printed
  `DD/MM/YYYY`, `6 Jul 2025` or without a year converts in Swift, a yearless one inside
  the financial year). `ReceiptPrompt` sizes the prompt against
  `SystemLanguageModel.contextSize` (covering prompt,
  schema and answer) and a too-long document goes to the server. A reading is accepted
  only when `ReceiptCheck` finds nothing doubtful: OCR confidence at least 0.6; the text
  looks like a receipt (a receipt word, no statement balances) since the model does not
  reliably decline other documents; an amount was read; the description, amount and date
  are each found in the text (a converted date in the order printed); nothing came back
  unconvertible or negative. The model claiming a document is not a receipt is not taken
  as a verdict. Any refusal or error leaves the receipt to `deduction-extract`. An accepted
  reading is then matched to one of the member's standard groups (`ReceiptGroup`: name and
  the five latest payments with distinct descriptions). `ReceiptGroupCheck` keeps the groups
  the receipt points to: a payment naming its merchant, or a group name sharing a telling
  word with its text. With any left, a second short request (`ReceiptGroupPrompt`) asks the
  model for a group's number or 0 for none. It is separate from the read so that groups
  leave the read's prompt and result unchanged: a prompt too long for the context window, an
  unknown number or a failure means no group, never a refusal. Parity
  with the server is held by `deduction-receipt-parity.json` (run through `fields.ts` by
  `fields_parity_test.ts` and through the port by `ReceiptFieldsParityTests`) and
  `deduction-corpus-parity.json` (the eval corpus's synthetic receipts and non-receipts;
  see [`on-device-extraction.md`](on-device-extraction.md)). The live model is not run in
  CI. Payslips and trade documents have no on-device extractor: a payslip's route is
  registered with none, so it is read by `payslip-extract`.
- `UploadQueue` — the native `useUploadQueue`: store, then read, then hand back a draft.
  At most three files are in flight and 20 open per panel (the rest are left out with
  the usual message); a failed, unreadable or unsupported file never stops the others;
  only a failure every file would meet (reading off) halts the queue; a retry does not
  store twice; a discarded, removed or abandoned file is deleted unless a saved record
  references it. Each file's id is minted when it is added and is the id of the record
  it becomes. A surface supplies `upload`, `discard`, `read`, `blank` and its
  unsupported-type message. The payslip and trade queues close with their screen,
  deleting what was not saved.
- `ReceiptReviews` — the app-lifetime store of each member's deduction receipt queue,
  scoped by signed-in user, so every Deductions screen shows the same drafts and closing
  one, or the app, loses none. Unsaved items are kept in Application Support under
  `PendingReceipts/<user>/<member>/` (`items.json`, and a copy of each file not yet
  uploaded); at the next launch a draft returns as it was read and an interrupted upload
  or read starts again. Only Discard, Remove and Discard all delete a stored receipt,
  and only once a look-up shows no saved deduction references it.
  Edits typed into an unsaved draft are not kept, and drafts stay on the device they
  were added on. A draft saves into the financial year showing.
- `BulkUploadPanel` — the review: a card per file with its status, the surface's own
  form once read, and **Save selected (n)**, which runs each selected card's own
  validating save in turn with a progress bar and a summary counting records saved. A
  file holding several drafts (a contract note with several trades) saves each with
  `saveOne` and ends its review with `finish` once the last is resolved.
- `FileImport` — copies picked or dropped files onto the app's disk (`PickedFile`) and
  turns a share-inbox item into one, so a surface can queue shared files.

Shared files from other apps join the deduction queue only (see
[`bulk-upload.md`](bulk-upload.md#receipts-shared-from-other-ios-apps)); the payslip
and trade-document queues take files picked or dropped on their Add card.

## Members and tax profiles

`Route.members` is native (`MembersScreen`), laid out as the PWA's: the page title,
a `Tax profiles (FY2027)` heading, and one item per member, a dense row on iPad and
Mac (name, residency pill, hospital-cover pill or a muted note, date of birth, an
`Edit <name>’s tax profile` pencil) and a bordered card on iPhone. The pencil swaps
the item for the inline editor (residency, private hospital cover, optional date of
birth with its termination-payment hint, Save and Cancel). A member with no profile
reads as a resident without cover.

It reads `members` (ordered by name) and `tax_profile` scoped to the current financial
year through `MembersViewModel`. Saving follows the PWA: the member's profile is
updated by member and year (inserted, with the household and year, when none exists),
then `set_member_date_of_birth` records the date (`null` clears it), then the rows
reload. There is no engine figure; the HELP debt balance is its own tab
([HELP debt](#help-debt)).

`apps/pwa/src/lib/membersParity.test.ts` snapshots rows and what `TaxProfileList`
shows (including the en-AU `Sept` abbreviation) into
`apps/ios/NestTests/Fixtures/members-parity.json`; `MembersParityTests` asserts
`MembersPresentation` lists the same.

## Connections

`Route.connections` is native (`ConnectionsScreen`), laid out as the PWA's Connections
page: four cards (Connect Up, Connect a bank with openfeed, Connect a bank, Calendar
feed). It reads `members`, `openfeed_connection`, `redbark_connection` (newest first) and
`calendar_feed` through `ConnectionsViewModel`. `openfeed_connection` and `calendar_feed`
are read with the columns the role may select (`NestRow.columns`), never the grant or
`token_hash`.

- **Up**: the signed-in member pastes a personal access token (a secure field, cleared on
  submit) and answers "How far back do you want to sync?" (`UpHistoryRange`, starting
  on Last financial year), both going to `up-connect`. Every member has one row whose status reads
  Connected, Needs reconnecting or Not connected; the signed-in member's own row carries
  an icon Disconnect action while connected (confirm alert, `up-disconnect`).
- **openfeed**: `openfeed-connect` returns openfeed's sign-in page, shown in the system's
  sign-in sheet (`webAuthenticationSession`). openfeed returns to the PWA's
  `/openfeed/return`, which closes the sheet on the `dev.willsawyerrrr.nest` scheme; the
  parameters go to `openfeed-connect-complete`, and a first-time member is shown the
  consent page it answers with the same way. A connected result runs `openfeed-sync`.
  Closing the sheet ends the attempt quietly. The card shows the member's own notice
  (reconnect, updates paused, balances not updated), a row per connected member, and a
  confirmed Disconnect on their own; when openfeed could not end the consent it links to
  openfeed. See [`openfeed-ingestion.md`](openfeed-ingestion.md).
- **Bank**: `redbark-connect` returns a link session id and Redbark's hosted consent URL,
  which opens in the system browser with the web Connections page as the return address.
  The session id is kept in `UserDefaults` (`redbark-link-session-id`); on opening the
  screen and whenever the app becomes active, a kept id is resolved through
  `redbark-connect-complete` and cleared whatever the outcome. A connected result runs
  `redbark-sync` and refreshes the connections and account rows. Failures show the PWA's
  copy keyed on the edge function's `code` (`NestError.upstreamCode`). Only the signed-in
  member can disconnect their own connection (confirm alert, `redbark-disconnect`).
- **Calendar feed**: `create_calendar_feed_token` returns the plaintext token, shown once
  as `https` and `webcal` URLs with copy buttons; Regenerate and Revoke
  (`revoke_calendar_feed_token`).

Secrets (the Up token, the feed token) are held only for the call that uses them and are
never logged or cached. Edge-function and RPC failures show the error's fixed
`userMessage`. The screen has no engine figure, so there is no parity fixture;
`ConnectionsViewModelTests` cover load, failure, failed refresh keeping the cache, and each
action's success and failure.

## Notifications

`Route.notifications` is native (`NotificationsScreen`), laid out as the PWA's
`PushNotificationsCard`: the device badge (`On`, since the native app registers its
own APNs token and has no web opt-in) with its explanation, the "Send test
notification" button, and a "Notify me about" list of switches for the nine
triggers the PWA offers, each with its label and description, under the
"These apply to every device you've turned on." note. While "An account balance is
low" is on, an "Alert me below" dollars field sits under it, showing the stored
threshold or the $100.00 default. A test result or failure shows as a tinted notice
below.

It reads `notification_preference` (row-level security returns only the caller's
rows; an absent row means on, except for the opt-in transaction review) and
`members` through `NotificationsViewModel`. A switch upserts `{ household_id, member_id, trigger, enabled }` on `member_id,trigger`
(`NestData.upsert`, `Prefer: resolution=merge-duplicates`), the member being the
`members` row whose `user_id` is the session user, then reloads; the switch shows its
new value while the write is in flight and reverts if it fails. A toggle omits
`threshold_cents`, which keeps the stored threshold. The alert amount saves on submit,
focus loss or leaving the screen, upserting `threshold_cents` with `enabled: true`, and
shows and reverts as a switch does; blank, zero or unparseable input reverts unsaved,
and an unchanged amount writes nothing. The test button calls
the `push-test` edge function and `NotificationsPresentation.describe` words the
counts as the PWA's `describeTestResult` does.

There is no engine figure: tests cover the copy, trigger order, defaults, thresholds
and test wording (`NotificationsPresentationTests`) and loading, failure, a failed refresh
keeping the cache, toggling, saving a threshold and the test send (`NotificationsViewModelTests`).

## What's new

`Route.whatsNew` is native (`WhatsNewScreen`), outside the nav and reached from the
shell's What's new button. It is laid out as the PWA's `ChangelogScreen`: the page
title, an "Update available" alert, an In progress section and an Implemented
section. Each change is a compact row (type emoji, description clamped to two
lines, date); a clamped row shows a chevron and expands on tap, and the date sits in
a 96pt right column from 768pt and under the description below.

The changelog is the PWA's own source: the `changelog` edge function, called
through `SupabaseAPI.invoke` and decoded as `Changelog`, every list newest first as
the function returns it. The request body is `RunningBuild`: the commit the app was
built from (`sha`, the Info.plist's `GitCommitSHA`; see
[`ios.md`](ios.md#deployment)) and its `UpdateChannel` (`testflight` on iOS,
`homebrew` on `NestMac`). Implemented is then what the running build contains, and
`available` what the channel's newest published build adds. A merged change whose
build is not published is in neither list. A local build has no commit: it is offered
nothing, and Implemented lists the published history.

While `available` holds a change, the update alert lists its rows with the way to get
it: an Open TestFlight button (Nest's page, `UpdateChannel.testFlightURL`) on iOS and
`brew upgrade --cask willsawyerrrr/tap/nest` on `NestMac`. A failed load shows the
PWA's inline error alert, not `ErrorView`. The changelog source is injected, so tests
stub it.

The shell's What's new button carries the PWA's 8pt lime dot, read to VoiceOver as
"Update available", while `available` holds a `feat` change. The screen and the button
share `WhatsNewViewModel.shared`. `NestApp` checks once signed in and whenever the app
becomes active, reusing a changelog loaded in the last ten minutes as the PWA's query
does; a failed check raises no dot and no error, and a dot already shown stays.

## Household

`Route.household` is native (`HouseholdScreen`), laid out as the PWA's `HouseholdScreen`:
a card with the household name and a Rename button, `Signed in as <email>` and Sign out,
and an "Invite someone" card. It reads `households` (the first row, as the PWA picks it)
through `HouseholdViewModel`; the email comes from the native session.

Rename opens an alert with a text field prefilled with the name; Save is enabled only
for a trimmed, non-blank name of at most 100 characters (`HouseholdPresentation.validName`,
the `households_name_valid` limits). It patches `households.name` by id through
`NestData.update`, which invalidates `households`, so every screen reading the
household picks up the new name, then reloads. A failed rename shows an alert with the
`NestError`'s fixed copy.
The PWA's Rename opens a dialog with the same copy and limits (`validHouseholdName`),
patching `households.name` through `useHousehold`'s `renameHousehold` and refetching;
a failed rename keeps the dialog open with "Couldn't rename the household".

Sign out unregisters the push token and clears the native session, as the web
view's `nestAuth` request does. The invite card shows the code, a Copy button
(which reads Copied for a second), the single-use hint with `Expires in N days`
(or `Expires within a day`), Regenerate and Revoke; with no code, or an expired
one, it offers Create invite code. Create and Regenerate call `create_invite_code`,
Revoke calls `revoke_invite_code`, each invalidating `households`. A failed call
shows a fixed alert.

It also reads `members`. While the household has another member, a "Leave household"
card offers a red Leave household button; the household's only member has nothing to
leave and sees no card. The button asks for confirmation in an alert naming what moves
(their income, payslips, tax and super, HELP debt, deductions, equity, investments, own
accounts and transactions, Up and bank connections, and their allowance's items, which
become plain budget items) and what stays with
the household (the budget, breakdowns, goals, gifts, wishlist and
household settings), that joint accounts stay and are copied with their transactions, and that joint income is split by each person's share. Leave calls
the `leave-household` edge function, empties the row cache, and bumps
`AuthModel.householdGeneration`, which `ContentView` keys the `NavigationShell` on, so
every screen reloads into the new household. A failed leave shows a fixed alert. The PWA's
`HouseholdScreen` offers the same card and confirmation, with the same copy; there a
successful leave resets every react-query query, so the household list reloads and
every screen reads the new household.

There is no engine figure and no parity fixture; `HouseholdPresentationTests`
pin the copy, the day rounding, the timestamp parsing and the name limits, and
`HouseholdViewModelTests` the rename patch, its refusals, the leave call and the
emptied cache.

## Equity

`Route.equity` is native (`EquityScreen`), laid out as the PWA's: the page title and
intro, then per member (by name) their grants, an Exercises list (shown when the
member holds an option grant) and a Sales list (shown when they hold any grant). A
grant is a dense row from 768pt (label with instrument and vesting-frequency badges,
`vested / quantity vested`, net value, and a caption of the option's vested value and
exercise cost joined with the exercised, sold and held units) and a bordered card on
a phone. An exercise or sale is a bordered card (`quantity × grant`, date, strike or
price per share, market price or fees). Every row carries edit and delete controls,
and each list ends in its add button (`Add grant`, `Record exercise`, `Record sale`).
It reads `equity_grant` (by grant date), `equity_exercise` and `equity_sale` (oldest
first) and `members` (by name) through `EquityViewModel`.

Adding and editing open the PWA's forms inline (`EquityForms.swift`), in place of the
row or the add button: a grant's label, options/shares toggle, quantity, grant date,
cliff and vesting period, vesting frequency, strike (options only), price per share and
an optional price-as-of date; an exercise's option grant, date, options exercised,
strike paid (a new exercise takes the picked grant's strike) and an optional market
price; a sale's grant, date, shares sold, price per share and fees. `GrantDraft`,
`ExerciseDraft` and `SaleDraft` hold the PWA's rules for when a form can save and how a
blank field reads, and `EquityLimits` gives the PWA's `exerciseError` / `saleError`
copy while a quantity would take exercises past the grant, below the shares already
sold, or sales past the shares held. The view model inserts into the household,
patches by id and deletes by id against the three tables, a grant's delete cascading to
its exercises and sales; a delete asks first (`Delete grant?`). The database triggers'
refusals (`equity_exercise_not_option`, `equity_exercise_exceeds_grant`,
`equity_sale_exceeds_holding`) reach the form as `NestError.refusal` and read as fixed
copy (`EquityPresentation.failure`); any other failure reads as the form's own
`Could not save this … Please try again.`

Figures come from the engine's `summariseEquity` (in `packages/js-core`): per grant, the
vested, exercised, sold and held units and the gross, exercise-cost and net values, from
`@nest/plan`'s `vestedQuantity`, `heldShareQuantity`, `grossVestedValueCents`,
`exerciseCostCents` and `grantValueCents` after the grant's recorded exercises and
sales, valued at the device's clock. `EquityPresentation` only looks them up and labels
them, as `EquityScreen` does. `apps/pwa/src/lib/equityParity.test.ts` computes the
figures and labels with the PWA's own helpers and snapshots rows, figures and labels
into `apps/ios/NestTests/Fixtures/equity-parity.json`; `EquityParityTests` runs the same
rows through `EquityRows.input` and the bundled engine and asserts identical figures and
labels. The fixture's `limits` are the PWA's `exerciseError` / `saleError` over the same
rows, editing included, which `EquityLimits` must give word for word.

## Super

`Route.superannuation` is native (`SuperScreen`), laid out as the PWA's: the
`Super (FY…)` title and intro; per member a profile row (name, an `Estimated` or
`Current` pill, fund name, effective balance, and for a dated baseline the
`$X confirmed on … + $Y accrued from contributions` caption), the concessional and
non-concessional cap lines with over-cap warnings and the co-contribution note, and
the contributions list (kind, cadence, FHSS pill, amount or `N% of salary`,
contributor); then the retirement projection (assumption inputs, and per member the
projected balance in today's dollars and nominal, the growth bar,
years to retirement and net contribution, or a prompt to add their date of birth in
Members & tax profiles).

Rows are `members`, `inflows`, `super_profile` and `super_contribution` (both
scoped to the current `financial_year`) and `accounts_with_balance`
(a member's balance is their profile's linked account). The engine's
`summariseSuper` (`packages/js-core/src/super.ts`) returns each member's cap
summary, net annual contribution and effective balance, plus the preservation age
and default assumptions, from the shared `@nest/household` and `@nest/plan`
functions at the screen's `now`; `projectSuper` projects each member
whose `date_of_birth` is recorded, at their age on the household's local day.
`SuperPresentation` only labels the figures.

The assumptions (retirement age, expected return, inflation, contribution growth)
are inputs persisted in `UserDefaults` under `super-retirement-assumptions`, the PWA's
`localStorage` key and shape; the retirement age defaults to the preservation age until saved.
Editing a field re-runs `projectSuper`.

Profiles and contributions are edited inline, as the PWA's: a profile row's
pencil opens `SuperProfileForm` in its place (fund name and balance, prefilled
with the effective balance today; a dated baseline reads as a true-up, with the
`Update actual balance` button and its note), and each contribution row has edit
and delete controls beneath an **Add contribution** button opening
`SuperContributionForm` (kind, contributor for a spouse contribution, amount or
percent of salary, frequency with its interval, FHSS). `SuperProfileDraft` and
`SuperContributionDraft` hold the PWA forms' rules. Writes use the PWA's calls: a
profile save renames the linked account (or `POST`s a manual savings account
named `<member> Super` when the fund is blank), upserts `account_balance`, then
upserts `super_profile` on `member_id,financial_year` with `balance_as_of` today;
contributions `POST`, `PATCH` and `DELETE` on `super_contribution` (delete behind
a **Delete contribution?** confirmation). Every save reloads, so the cap warnings
re-run through `summariseSuper`. The frequency control is the design system's
`FrequencyInput`.

`apps/pwa/src/lib/superParity.test.ts` computes the cap summaries, net contributions,
effective balances and projections with the PWA's own functions (at a fixed date)
and snapshots rows and figures into `apps/ios/NestTests/Fixtures/super-parity.json`;
`SuperParityTests` runs the same rows through `SuperRows.input` and the bundled
engine and asserts identical figures.

## Investments

`Route.investments` is native (`InvestmentsScreen`), laid out as the PWA's Investments
tab: the page title and intro, then a section per member (ordered by name) with
Holdings, Realised gains, a red note for oversold units, and Trades, each trade a
dense row from 768pt (side pill and ticker, date, units, price, brokerage pill or an
em dash, value, document, edit and delete controls) and a bordered card below it.
Holdings and each financial year's gains read as a title, muted cells and a
right-aligned figure over a caption.

Rows are `trade` (ordered by `traded_on`, `created_at`, every year, since a sale
matches earlier purchases), `members` and `trade_document`. The figures come from
two `@nest/js-core` entries: `portfolio`, which FIFO-matches trades into each
member's holdings (valued at each ticker's last traded price), gains per financial
year and oversold units, and values each trade before brokerage; and `tradeFigures`,
which parses the form's typed units, price and fee into units, integer microdollars
and integer cents (a price stays exact, so no microdollar or FIFO arithmetic is in
Swift). `InvestmentsPresentation` only labels them, mirroring the `lib/trades.ts`
helpers (`holdingLine`, `gainsLine`, `unitsText`, `brokerageLabel`).

Writes use the PWA's calls: `POST` (with the household from the members rows),
`PATCH` and `DELETE` on `trade`. The form (`TradeForm`/`TradeDraft`) has the PWA's
fields (side, ticker stored upper-case, date, units, price per unit, brokerage fee),
validation (ticker, positive units and a price required) and the repeat-trade
warning. A trade's **Document** control opens the stored file through a short-lived
signed URL from the `receipts` bucket.

The **Add trade** card (`TradeAddCard`) opens on the PWA's **Contract notes** prompt:
the file input (any type, one file or several, or dropped on the card), **Enter
details manually**, and the fields once the member chooses to type or once a note has
been stored and read, or could not be. It runs the shared queue (see
[Uploads](#uploads)) through `TradeDocumentsService`: each file is stored in the
`receipts` bucket under `<household_id>/<document_id>/…` (the document id minted when
the file is added), read through `trade-extract` with the current financial year, and
read into drafts by `TradeExtractionReader` (the PWA's `tradeExtraction.ts`, failures
included; reading being off halts the queue). One file with one trade prefills the
form, with the read-from note and the fields to check; picking again replaces it and
**Remove contract note** deletes it. Several files, or one document holding several
trades, open the bulk review: a draft form per trade (`TradeDocumentDrafts`), each
saved or discarded on its own or with **Save selected**, the document's review ending
once every draft is resolved, then **Close**. Each confirmed trade is written with its
document by `create_trades_with_document` under the id minted for its draft, so a
retry cannot duplicate it, and a document no saved trade references is deleted again.
A draft's price stays integer microdollars: it opens as the exact dollars text and the
engine's `tradeFigures` parses it back, as the PWA's form round-trips it; the
repeat-trade warning applies to drafts as to manual entry. Editing a trade takes no
document.

`apps/pwa/src/lib/tradesParity.test.ts` computes each member's holdings, gains,
oversold notes and trade labels with the PWA's own `memberPortfolio` and label
helpers and snapshots rows and figures into
`apps/ios/NestTests/Fixtures/trades-parity.json`; `TradesParityTests` runs the same
rows through the bundled engine and `InvestmentsPresentation` and asserts identical
figures and labels. `apps/pwa/src/lib/tradeDocumentsParity.test.ts` snapshots
`trade-extract` replies and failure bodies with what the PWA reads from them, the input
its form submits for each draft left as read and whether the repeat warning shows into
`trade-documents-parity.json`; `TradeDocumentsParityTests` asserts the native reader,
`TradeDraft` and `InvestmentsPresentation.isRepeat` agree.

## HELP debt

`Route.helpDebt` is native (`HelpDebtScreen`), laid out as the PWA's HELP debt tab:
the page title and intro, then one item per member, a dense row on iPad and Mac
(name, right-aligned balance, an `Edit <name>’s HELP debt` pencil) and a bordered
card on iPhone. The pencil swaps the item for the inline editor (a dollar balance,
Save and Cancel). A member with no row reads as `$0.00` with an empty editor.

It reads `members` (ordered by name) and `help_debt` (one standing row per member,
not financial-year-scoped) through `HelpDebtViewModel`. Saving upserts the balance
on `member_id` with the household, as the PWA does (empty input saves zero), then
the rows reload. There is no engine figure; the Tax tab's repayment and the Net
worth liability read the same rows.

`apps/pwa/src/lib/helpDebtParity.test.ts` snapshots rows, what `HelpDebtScreen`
shows (balance and the editor's starting value) and the cents typed balances save as
into `apps/ios/NestTests/Fixtures/help-debt-parity.json`; `HelpDebtParityTests`
asserts `HelpDebtPresentation` lists and saves the same.

## Transaction review

`Route.transactionReview` (`/transactions/review`, the To review item of the
Review nav group) is native (`TransactionReviewScreen`), laid out as the
PWA's review screen: the title and intro, then the member's unreviewed,
categorisable Up transactions, newest first and capped at the newest 100, as
bordered cards on iPhone and dense ruled rows on iPad and Mac. Each row shows the
description, signed amount, account (with "Covered from <saver>" for a purchase
Up covered from a saver, "a saver" where the member cannot see it) and date, a
Pending pill while Up holds it,
a Wrong category pill while a member's flag from the review notification awaits a fix,
the Up category (`Parent › Child`), Up's own note and message (read-only), and
an "Open in Up" link to the transaction's deep link, outside the disclosure.
The transaction a notification opens leads the list, expanded, even if it is already
reviewed, and leaves once it is reviewed from the screen. The list reloads whenever the app
becomes active and when a review notification's action changes a transaction
(`TransactionReviewRevision`), which also refreshes the Summary's "N to review" card.
Tapping a row expands the editor: a category menu (Up's child categories under
their parents), the Nest note prefilled from `notes`, and Save (enabled once
the category or note changes), Looks right (disabled while the category is
changed) and It's a gift, which files the transaction under `gifts-and-charity`
and shows a notice linking to Gifts. An outflow (negative amount) with no deduction
also offers Create deduction, which opens the Deductions form prefilled and linked to it
(see [Deductions](#deductions)); a transaction that already has a deduction shows a
Deduction pill instead, so a second cannot be created. The deductions that name a
transaction are read from `deduction` (`transaction_id` not null, bypassing the row
cache).

A spend transaction's row says "Counts toward <target>", and its editor has a
Counts toward picker naming why (Chosen by hand, By a rule, Matches the item’s
details, Suggested or By default, with "Counts while pending" while Up holds it). It offers each group's
items live on the transaction's posting day, the member's own allowance and Not
budgeted, plus Automatic once a choice is made; a pick saves at once through
`set_transaction_spend_target` (Automatic through
`clear_transaction_spend_target`) and reloads, a refusal showing
`CountsToward.failure`'s fixed copy. Where each shown transaction counts is read
fresh from `spend_resolution` once the rows land (`SpendTargets`); a transfer or
uncategorised income has no resolution and no picker.

Each transaction's payee (its description, trimmed, ignoring case) can raise a
prompt (`PayeeHistory`, from `payee_spend_choices` for the shown payees and the
live rules in `current_spend_rules`, both read fresh; a failed read raises none):

- **New payee**, while it counts automatically (by default or an unconfirmed
  suggestion), no live rule matches it and no member has placed the payee before.
  The row carries a New payee pill and the picker asks where spending at it
  counts, with "Always send <payee> there" ticked: a pick then makes a rule for
  exactly that payee (`create_spend_rule`, "Payee is", backdated to the
  transaction's posting day so it counts too) instead of a choice. Unticked, the
  pick is an ordinary choice.
- **Suggested rule**, when no live rule matches and every member choice for the
  payee sent it to one target, at least three times (`PayeeHistory.suggestAfter`),
  that target live today. Make it a rule adds the rule from now; Not now sets the
  suggestion aside on this device (`RuleSuggestionDismissals`, `UserDefaults`).

It reads `transactions` (`source = up`, categorisable, `reviewed_at` null,
bypassing the row cache as on Gifts), `up_category` (the `UpCategory` model) and
`account_directory` through `TransactionReviewViewModel`. Opened with an `id`
(a tapped notification's `?id=`, carried by `NotificationDestination`), it also
reads that transaction and leads with it, expanded and scrolled to, even once
reviewed. A category change calls `up-categorise` before `review_transaction`;
any failure, `save_failed` included (Up took the category, Nest's copy did
not), leaves the transaction unreviewed and shows
`ReviewFailure`'s fixed copy for the function's `code` (with a
link to Connections for `up_not_connected` and `up_auth_failed`), keeping the
picker's choice so saving again retries. Rows reload after each review. Unreviewed
rows carry a checkbox, and a bar above the list selects all of them and, once
any are selected, offers Mark reviewed (`review_transaction` with no note, five
at a time) and a category menu with Apply, which sends the selection to
`up-categorise`'s batch form (100 per request) and marks reviewed only those Up
and Nest both took. A transaction either step refuses stays selected and
unreviewed, and an alert names each one with its `ReviewFailure` copy.
Above the list, `BackfillReviewOffer` offers to mark a synced history reviewed
(All, Up to a day, or Since one), as on the PWA; see
[Marking a synced history reviewed](up-ledger-sync.md#marking-a-synced-history-reviewed).
`BackfillReviewModel` reads it fresh from `backfill_review_offer` whenever the
listed transactions change or the app becomes active, and answers through
`answer_backfill_review`, reloading the list.
Changing a flagged transaction's category clears the flag (a database trigger on
the category), as does Looks right. `UpCategories` (labels) and
`ReviewWrites.swift`'s request bodies are shared with the review notification:
its **Looks right** action makes the screen's Looks right write and its **Wrong
category** action calls `flag_transaction_category`, and a suggested category's
action sets it through `up-categorise` before marking the transaction reviewed,
all without opening the app, and its expanded view (the notification content
extension) shows the current category (see
[`ios.md`](ios.md#notification-content-extension)).

## Transactions

`Route.transactions` (`/transactions`, the Transactions item of the Review nav
group) is native (`TransactionListScreen`), laid out as the PWA's transactions
list: every transaction the member can see — any source, status, kind or review
state, row-level security limiting it to their balance-visible accounts — newest
first by the date the payment was made (`posted_at`, then `id`), 50 at a time with
Load more (`offset` paging). Filters sit above the list in a grid (two columns on
iPhone, three on iPad, six on a wide Mac window): Account, From and To (local
days, `To` including all of its day, compared against `posted_at` from local
midnight), Kind, Status and Category (Uncategorised, then each Up parent, matching
its children through `external_parent_category`, followed by its children), each
clearable, with Clear filters while any is set. They run server-side
(`TransactionFilters.query`); a change starts over at the first page and keeps the
shown rows under the refreshing banner until the new ones land.

Each row is the review screen's row (`TransactionReviewPresentation.row`) plus a
Transfer pill for a transfer and an outlined tag naming whose transaction it is: the account owner's name
(`member_id`), or `Joint` for a joint account, with Up's
`performing_customer_name` where present (`Joint · $alex`). Rows are bordered
cards on iPhone and dense ruled rows on iPad and Mac, and tapping one expands the
review screen's own `ReviewForm`, its writes going through the same
`NestData.reviewTransaction` (`up-categorise`, then `review_transaction`) and
Counts toward, with its payee prompts, through `NestData.perform`; a review,
spend choice or payee rule reloads every page shown. It's a gift shows the review screen's
`GiftFiledNotice`.

It reads `transactions` and `deduction` (`transaction_id` not null), both
bypassing the row cache, `up_category`, `account_directory`, `members`,
`budget_line` and `member_allowance`, and `spend_resolution`,
`payee_spend_choices` and `current_spend_rules` for the loaded transactions,
through `TransactionListViewModel`.

## Payees

`Route.payees` (`/transactions/payees`, the Payees item of the Review nav group)
is native (`PayeeSetupScreen`), mirroring the PWA's page: where
spending counts, set up a payee at a time. It lists the past three calendar
months of spending the member can see by payee (`payee_spend`, from three months
before today), net of refunds, payees with no net spend left out, in two cards,
each largest first:

- **To sort**: payees any of whose spend still counts automatically (by default
  or an unconfirmed suggestion), or that only member choices place. Each row
  names the payee, its payments, where it counts (one target's name, or how many
  places) and why (or Mixed), its spend, and a Send to… menu of the items live
  today, the member's own allowance and Not budgeted. A pick makes a rule for
  exactly that payee ("Payee is", `create_spend_rule`) backdated to the start of
  the window, or to the item's start where that is later, so the past three
  months count there too; a transaction a member placed by hand keeps its
  choice, and an earlier rule still wins where it matches. A refusal shows
  `SpendRuleCopy.failure`'s fixed copy. A payee members keep sending to one
  target (see [Transaction review](#transaction-review)) also offers that rule,
  or Not now.
- **Sorted by rules**: payees every transaction of which a rule or member choice
  places, at least one by a rule; read-only.

A Rule order link above the cards opens the household's rule order
(`SpendRuleOrderSheet`, as from a rules sheet), reloading the payees on close.

It reads `payee_spend` (bypassing the row cache), `budget_line`,
`member_allowance` and `members`, then `payee_spend_choices` for the listed
payees, through `PayeeSetupViewModel`, reloading after each rule.
