# CLAUDE.md

## Purpose

Budgeting app for separate households of one or more members: income tracking, full
AU income-tax modelling, spending plans, and savings goals. See [`README.md`](README.md) and
[`docs/`](docs/) for scope and design.

## Fixed scope decisions

- Platform priority: Nest is native iOS first. Every feature is built for the
  native iOS app (`apps/ios`). Native Mac (`NestMac`) ships
  alongside iOS or as the next piece of work. The PWA gets the matching change
  straight after, as part of the same piece of work, never as a backlog issue.
  iOS and macOS always take priority over the PWA.
- Platform: two clients over one backend. The native app (`apps/ios`: the `Nest`
  target is the iOS app, and `NestMac` is a native AppKit/SwiftUI macOS target
  compiled from the same sources, with its own macOS share extension) is a SwiftUI app: a navigation shell (burger menu
  and drawer on iPhone, persistent sidebar on iPad and Mac, both the PWA's
  collapsible nav groups) over a route registry (`Route.swift`) whose every route
  is a native screen. Native screens (Summary, Budget, Allowance, Breakdowns, Goals, Payslips, Deductions, Planning mode, Wishlist, Tax estimate, EOFY, Inflows, Gifts, Pay splits, Members, Household, Connections, Notifications, What's new, Equity, Net worth, Accounts, Super, Investments, HELP debt, Spending, Transactions, Transaction review and Payees) follow
  the pattern in [`docs/native-screens.md`](docs/native-screens.md) on the native
  design system (`apps/ios/Nest/DesignSystem/`) and data layer (typed Supabase
  access, a per-user row cache, `NestError`; see
  [`docs/ios.md`](docs/ios.md#native-data-layer)). The app
  runs the tax, plan and household engines in JavaScriptCore (`packages/js-core`
  bundles them into `apps/ios/Nest/Engine/nest-engines.js`, called through the
  Swift `Engine` actor) so native screens compute the PWA's figures, and
  adds Siri / App Intents access to key figures — the
  buffer over the pay cycle, savings-goal progress, a named budget line's planned
  amount so far, and how much of the pay goes to a named account; budget lines and
  pay-split accounts are named inline in the Siri phrase and indexed in Spotlight,
  and App Shortcuts open the Gifts, Summary, Goals, Budget and transaction-review
  screens. A gift-candidate notification offers Link to a gift and Not a gift
  actions; a transaction review notification offers Looks right and Wrong
  category (which flags the category wrong without changing it), with up to
  three other categories the payee has had between them, and expanding it on iOS
  (a notification content extension, `apps/ios/NotificationContent`, reading and
  refreshing the app's Keychain session through a shared keychain access group,
  never deleting it) shows the transaction's current Up category above those
  actions. The native app is the single session owner: one Google OAuth at
  launch (`supabase-swift`, Keychain-stored), so an in-process App Shortcut can
  answer with the app closed, and it mirrors that session into its `WKWebView`
  of the PWA (`WebRouteView`, kept for a `.web` route though none uses one; a `.atDocumentStart` `window.__NEST_NATIVE_SHELL__` marker, `setSession` on
  every `authStateChanges`, sign-out via a `nestAuth` message handler) so the
  member signs in once. Every shell branch in the PWA is gated on the marker, so
  a browser or Safari-PWA user is byte-identical. A free personal Apple team
  covers build, install, Shortcuts, and Spotlight on both platforms; on iOS only
  Siri voice invocation is unverified on the free tier, while on macOS Siri
  voice invocation of an App Shortcut is unavailable outright, confirmed by
  Apple DTS — a platform limitation, not an entitlement question. A share
  extension (`apps/ios/ShareExtension`, App Group `group.dev.willsawyerrrr.nest`)
  lets a PDF or image shared from Mail, Files, Photos, or Safari reach the member's
  deduction receipt queue as a work-expense draft: the extension copies files
  into the group inbox, and the native Deductions screen reads the inbox on the
  app's next foreground, deleting each file only once it is queued.
  See [`docs/ios.md`](docs/ios.md#share-extension). The native apps and their
  extensions export logs and traces (namespace `nest`) to Grafana Cloud through
  the telemetry relay, extensions via the App Group, and the apps report
  MetricKit crashes and hangs; see
  [`docs/ios.md`](docs/ios.md#telemetry). The PWA (installed via
  Safari on iOS, or the browser on web) stays in service alongside it, serving
  every screen. The native Mac app ships
  through the `willsawyerrrr/tap` Homebrew tap (`brew install --cask
  willsawyerrrr/tap/nest`) as a Developer ID–signed, notarised `Nest.zip`
  released on each `apps/ios/**` merge to `main`; see
  [`docs/operations.md`](docs/operations.md#deployment).
- Agent access: `packages/mcp` (`@nest/mcp`) is an MCP server that lets an
  agent act as a household member, over stdio or, hosted on Vercel at
  `mcp.nest.willsawyerrrr.dev`, over stateless Streamable HTTP as a Claude custom
  connector. Remotely, Supabase Auth is the OAuth 2.1 authorization server
  (dynamic client registration; consent at the PWA's `/oauth/consent`) and the
  server only verifies each request's bearer token and acts as that member; the
  deduction tool takes base64 `content` and `filename` there instead of
  `file_path`. Over stdio it signs in with that member's Supabase
  session (anon key plus a refresh or access token from the environment, the
  rotating session kept in a `0600` file) and reaches data only through
  PostgREST, RPC, Storage, and edge functions under RLS — never a service-role
  key. Read tools: `list_budget_lines` (including the `allowance_member_id` a line
  is drawn from, a foreign price, each line's lifespan and whether spending has counted toward it,
  retired lines on request; a co-member's allowance lines are not readable), `get_fortnightly_buffer` (the shared
  `summariseHouseholdFromRows` per week, fortnight and month, with the pay cycle's cadence, reporting each member's allowance, and for the member's own, drawn and
  remaining), `list_savings_goals` (each with `managed_in_up`), `list_wishlist`, `list_accounts` (balances only for
  the balance-visible set; a co-member's spending account by name only), `list_members`,
  `get_household` (with the pay cycle, its current period, and any pending change), `list_categories`, `list_transactions` (what RLS exposes, with Up's detail, the household's notes, review state and wrong-category flag, and unreviewed and note-text filters, where each transaction's spend counts and why, and the saver Up covered it from), `get_actual_spend` (per budget item, allowance, and Not budgeted, pending apart), `list_spend_rules` (each item's implicit rule from its details first, then the household's rules, which win where both match), `preview_spend_rule`, `list_trades`, `list_holdings` (FIFO, valued at the last traded price), `list_payslips`, and the gift tracker's `list_gifts` and
  `list_gift_candidates` (a budget for the member's own gift reports no spend, as
  RLS hides its purchases), and `list_up_categories` (Up's taxonomy). Write
  tools: `set_account_net_worth_exclusion`, `set_member_date_of_birth`, `rename_household`, `set_pay_account`, `set_pay_cycle` (only when the member asks or accepts the `pay_cycle_offer` an inflow save returns), `set_transaction_note` (also marks the transaction reviewed, via `review_transaction`), `add_budget_line` and `update_budget_line` (manual lines only; derived
  lines are refused; they also set a line's goal, funding account, own-allowance draw, foreign price, start date, and a Temporary line's end (`ends_on`), and `update_budget_line`'s `change_from` changes a line from a date through `change_budget_line_from`), `delete_budget_line` (only a line no spending has counted toward; `has_counted_spend` otherwise), `retire_budget_line`,
  `add_spend_rule` / `update_spend_rule` / `delete_spend_rule` / `reorder_spend_rules` (from now or a backdated day), `set_transaction_spend_target` / `clear_transaction_spend_target` (a budget item, the member's own allowance, or Not budgeted; a co-member's allowance rules and choices stay private to them), `set_default_budget_line`,
  breakdown and breakdown-item CRUD (generic only), `update_member_allowance`
  (an overdraw surfaces as `allowance_overdrawn`), savings-goal CRUD and queue
  reorder (a goal Up manages takes only its interest rate, planned contribution and queue place; `managed_in_up` otherwise, as for a Maybuy's budget line), temporary-item CRUD (fortnightly Temporary budget lines), `add_wishlist_item` / `update_wishlist_item` /
  `delete_wishlist_item`, `confirm_pay_split` / `clear_pay_split` (read back with
  `list_breakdowns`, `list_member_allowances`, `list_temporary_items`,
  `list_pay_splits`), deduction tools (`list_deductions`, `add_deduction` on the amount, distance, and hours bases with snapshotted rates, `update_deduction`, `delete_deduction`, receipt attach and remove, and deduction-group CRUD with the donations group read-only), the trade tools `add_trade`, `update_trade`, `delete_trade` (prices in integer microdollars) and `create_trades_from_document` (upload to `receipts`, `trade-extract`, `create_trades_with_document`), and `create_deduction_from_document` (upload to
  `receipts`, `deduction-extract` prefill, `create_deduction_with_receipt`,
  following the Uploads rules and filing it in the existing group the read matched), the payslip tools `create_payslip`,
  `update_payslip`, `delete_payslip`, `attach_payslip_document`,
  `remove_payslip_document`, and `create_payslip_from_document` (lines through
  `upsert_payslip_with_lines`, `payslip-extract` prefill, `payslips` bucket), the gift tracker's add / update / delete tools for
  external recipients, occasions, budgets, and purchases (hand-entered, card-linked,
  or ad hoc), `set_gift_discretionary_budget`, and `dismiss_gift_candidate` /
  `restore_gift_candidate`, and `split_gift_purchase` (a purchase or its card
  transaction across several gifts; portions must add up, `split_mismatch`); a
  member's own recipient is not editable and a purchase for their own gift is
  refused (`private_gift`). `categorise_transaction`
  recategorises an Up transaction through `up-categorise`. Credentials and outward-facing surfaces (Up/Redbark/openfeed
  tokens, push, calendar tokens, share grants, invite codes, household create/join/leave,
  Vault) are never exposed. Income, tax, super, and equity are managed in full:
  `list_inflows` / `add_inflow` / `update_inflow` / `delete_inflow` (recurring or
  one-off, joint split, effective dates, pay cadence, `attracts_super`,
  `arrives_every_pay_period`, one-off tax treatment, held to the PWA form's and the
  `inflows_*` checks' rules), `list_tax_profiles` / `set_tax_profile`,
  `list_help_debts` / `set_help_debt`,
  `get_tax_estimate` (the shared `estimateHouseholdTaxFromRows`),
  `list_super_profiles` / `set_super_profile`, `list_super_contributions` and
  `add_` / `update_` / `delete_super_contribution`, and `list_equity_grants` (with units
  exercised, sold, and held) and `add_` / `update_` / `delete_equity_grant`,
  `record_equity_exercise` / `record_equity_sale`, and
  `delete_equity_exercise` / `delete_equity_sale`. Money is integer cents; failures are stable
  `code`s with fixed copy, never an upstream body. See
  [`docs/mcp.md`](docs/mcp.md).
- Onboarding: a signed-in user with no household creates one or joins one by
  invite code before the app opens (`HouseholdGate` natively, `OnboardingScreen`
  in the PWA). Summary then shows a "Get started" checklist (income, budget, and
  optionally a bank) until the household has income and a budget, derived from its
  rows with nothing stored. See
  [`docs/native-screens.md`](docs/native-screens.md#onboarding).
- Backend: Supabase (Sydney, Pro) — Postgres, Auth, PostgREST, Edge Functions,
  Vault. Direct PostgREST + RLS for CRUD; edge functions for tax engine + Up sync.
  Schema migrations under `supabase/migrations/` auto-deploy to prod on merge to
  `main` via `.github/workflows/deploy-migrations.yml` — nothing is applied by
  hand. Prod having applied every migration in the directory is asserted, not
  assumed: `.github/workflows/check-migration-drift.yml` compares the two every
  six hours, and the deploy workflow re-runs the same check straight after its
  push (see [`docs/operations.md`](docs/operations.md#deployment)).
- Frontend: the native SwiftUI app is the primary client; the React PWA
  (TypeScript) serves the web.
- UI framework: Mantine (React components + theming) under a dark-first design
  system (custom brand/semantic colour scales, shared primitives, tokenised
  charts — see [`docs/design-system.md`](docs/design-system.md)). The primary
  device is the native iPhone app.
- Frontend hosting: Vercel (Root Directory `apps/pwa`, Vite preset, region
  `syd1` next to the Supabase database); auto-deploy
  on merge to `main`, preview deploys per PR.
- Auth: Supabase Auth via Google OAuth (consent screen published).
- Language: Swift for the native app; TypeScript across PWA and edge functions; tax engine is a shared
  package.
- Household & money: Nest serves separate households of one or more members, each
  isolated from the others, with money fully pooled within a household. Households of
  one and of several are both fully supported. The app works with a user's one
  household, with no picker or switcher, and there is no per-person splitting of
  money or income. The one per-person budgeting construct is the optional
  per-member spending allowance (see Budgeting): a planning envelope inside the
  pooled Discretionary spend, never a separate pot of money. All household members
  manage the shared planning data (a member's allowance items alone are private to
  them), and record attribution to a member is a
  tax/reporting tag, not a permission. `household_id`
  + RLS isolate the household's data from all other Supabase users; within the
  household, membership gates the shared and own data, with a per-account
  balance-privacy boundary on top — a member sees balances and transactions only
  for shared/joint, own, and household-super accounts, a co-member's spending
  account is visible by NAME ONLY (for routing) and their savers not at all, so a
  net-worth view sums only visible balances. Balances live in `account_balance`,
  split out of the identity `accounts` table so both account surfaces —
  `account_directory` (identity only) and `accounts_with_balance` (identity plus
  balance) — are plain invoker views needing no SECURITY DEFINER; the
  helper-function and view mechanics behind this live in architecture.md
  (Security) and data-model.md (the ledger tables, `account_directory`, and
  `accounts_with_balance`). A member joins via a temporary, opt-in, single-use
  invite code (`create_invite_code` mints one, `join_household` redeems and
  consumes it, `revoke_invite_code` clears it); no email infrastructure. Any
  member renames the household from the Household screen, native or PWA (a direct
  `households` update under the members' update policy; `households_name_valid`
  holds the name non-blank and at most 100 characters). A member
  of a household with someone else in it can leave it from the Household screen,
  native or PWA (`leave-household`, then `leave_household`): they keep their member id
  and take everything they own into a new household of their own (copying the
  timezone) — income, payslips, tax and super, HELP debt, deductions, equity,
  trades, their own accounts (and a super account only their super profile links)
  with their transactions, the goals made from their own savers, their allowance with its items and rules, devices,
  notification settings, and Up/Redbark/openfeed connections — with stored files moved to
  the new household's Storage prefix. The shared plan stays: budget lines,
  breakdowns, every other goal, gifts, wishlist, categories, joint accounts, pay splits, the
  calendar feed, share grant, and invite code. The member takes a copy of each joint
  account with its balance, transactions (notes, reviews, covers, gift dismissals, and
  spend placed toward their allowance) and saver goal, less any transaction claimed as
  a gift for them; their deductions, allowance and pay routing follow the copy. In a two-member household each
  joint inflow splits into two ordinary inflows by the shares it is assessed in;
  the member's own gift recipient becomes an external recipient of the same name
  so the household keeps its gift plans for them; shared rows stop naming them;
  and spend placed across the boundary (their card toward a shared item, or a
  shared card toward their allowance, which their copy keeps) is discarded. Each household left with one
  member turns its allowance into plain items (see Budgeting). The household's
  only member cannot leave (`household_sole_member`). See
  [`docs/data-model.md`](docs/data-model.md#rpcs).
- Inflows: the household owns many projection-based inflows, split by taxability
  — taxable income (salary, wage, or other regular income on a schedule — weekly
  through annual, or an arbitrary every-N-weeks or every-N-months cadence — each
  tagged to a member
  for tax) and non-taxable inflows (reimbursement, hobby income, gift, or other —
  the type is a reporting label, excluded from tax and added to available cash).
  A recurring taxable `other` inflow may be **joint** (`is_joint`): income both
  partners are assessed on — joint interest, jointly-held dividends, a
  jointly-owned rental. `member_id` is then the "primary" member and
  `member_split_percent` (0–100, configurable per inflow for an unequally-owned
  asset) is the share of its annualised amount assessed to them; the household's
  other member is assessed the remainder. Salary, wage, non-taxable, and one-off
  inflows cannot be joint (`inflows_joint_split`). The split is a tax-estimate
  reading only — the FY estimate emits two `other` income inputs for a joint
  inflow (`@nest/household`'s `splitByPercent` / `inflowIncomeInputs`) — and touches
  no projection: the whole amount is still the household's projected cash, out of
  a single pay split and the fortnightly buffer as one figure.
  **An inflow is either RECURRING or a ONE-OFF, and says which.** It states the
  cadence it recurs on (`schedule`) or the single date it lands on (`paid_on`),
  never both and never neither. A one-off is money that arrives once — severance,
  a bonus, a gift from a relative — which no cadence can say: given `annual` and
  an amount, every reader treats the money as arriving each year, so the
  fortnightly budget smears it into the buffer, a pay split routes a share of it,
  and a payslip period is measured against a slice of it, reporting a household as
  permanently ahead and then permanently behind. So a one-off carries none of the
  cadence machinery — no interval, no separate pay cadence, no effective dates —
  is never a `wage` (an amount paid once prices no hours), and is annualised as its
  whole amount in the financial year its date falls in and as nothing in any other.
  Nothing per-period is derived from it: it is excluded from the fortnightly budget
  figures and from pay splits, and no payslip period holds an expectation for it —
  the year is where it is read, in the same block as pay arriving in only some
  periods (see Payslips). The Summary reports the year's one-off money as its own
  annual figure BESIDE the plan rather than inside `available`, because dividing a
  payment that lands once into a fortnightly figure would raise the buffer for all
  26 fortnights on the strength of one. A TAXABLE one-off also states how it is
  taxed (`one_off_tax_treatment`), a genuine redundancy carrying the completed
  `years_of_service` its tax-free amount is priced from; see Tax.
  **How an amount is expressed and how often it arrives are separate facts, and
  both are stored.** `schedule` + `amount_cents` are the amount and the period it
  covers, so a salary defined as an annual number is `annual` + `130_000_00`
  losslessly however often it is paid; the nullable `pay_schedule` +
  `pay_interval_count` carry the cadence the money lands on, null meaning it lands
  on the frequency the amount is expressed in. The form asks the two questions
  separately, defaulting the second to the first so the simple case is unchanged,
  and shows back the per-payment figure it derives. Annualising always reads
  `schedule` — the FY tax estimate, its effective-date proration, the budget's
  fortnightly/annual normalisation, and pay splits all do. The pay cadence sets
  only the pay cycle a payslip's period is measured against, so a 14-day slip
  against a fortnightly-paid $130,000 salary is one whole turn expecting exactly
  $5,000.00 rather than part of a 365-day turn expecting $4,986.30. A per-payment
  figure is derived, never stored, and rounds to the nearest cent, so a year of
  payments can sit a few cents either side of the annual figure; the form names
  the gap where there is one. Salary or wage money arriving once a year draws an
  advisory note pointing at the pay-cadence picker, which never blocks a save.
  A recurring inflow, taxable or non-taxable, may carry optional
  effective-from/until dates (`starts_on` / `ends_on`); blank either side is
  open-ended and blank both means the whole financial year. The window is read as
  a whole-of-year fact and an as-of-now fact, and the two disagree by design. The
  ANNUAL figures — the Tax tab and the Summary's annual column — prorate a
  taxable inflow's rate by its active share of the year (by calendar days), so
  income that changes mid-year, a pay rise modelled as the old rate ending and a
  new dated inflow starting, is estimated correctly. The Summary's FORTNIGHTLY
  budget basis instead reads the income landing NOW: a non-taxable inflow is
  gated fully in or out by whether today, the household's local day, is within its
  window, first and last days included (full rate inside, nothing outside), and the taxable side runs a SECOND tax estimate over only the taxable
  inflows active today — each at its full annual rate, inactive ones dropped —
  whose after-tax (and, on the gross basis, tax and salary sacrifice) is what the
  fortnightly slices divide by 26. So a salary that ended months ago or starts
  months from now feeds the fortnightly buffer nothing while still shaping the
  annual figures, the annual/fortnightly split being the same one one-off money
  already draws. `@nest/tax` and `@nest/plan` are untouched — the active-now
  estimate is a `@nest/household` concern (`activeNowTaxableInflows`, threaded
  through `summariseHouseholdFromRows`).
  A taxable inflow also records whether it is ordinary time earnings
  (`attracts_super`, default true). An allowance paid on top of ordinary hours —
  on-call or standby pay, each tier its own inflow — is taxed in full but earns
  no employer super, so it is excluded from the SG and percent-of-salary bases
  and from a payslip's expected super. It is NOT excluded from the super
  co-contribution's income test, which is on total assessable income: an
  allowance is assessable in full, so the two bases are computed separately and
  leaving it out would over-state the entitlement. The flag touches super only;
  taxability is unaffected. A taxable inflow also records whether its money lands
  in EVERY turn of its pay cadence (`arrives_every_pay_period`, default true). On-call
  pay is paid on the fortnightly payrun but only for the fortnights a shift was
  worked, which no cadence can say — a cadence claims the money arrives every turn —
  so a smoothed per-period figure reports pay off plan in whichever direction the
  fortnight fell, neither being real. The household chose per-period payslip totals
  and no roster, so the app cannot know which fortnights carry a shift and stops
  pretending it does. Projections are untouched: on-call worth $6,600 a year is
  $6,600 of assessable income and $253.85 a fortnight of projected cash either way.
  What changes is a payslip period, which holds NO expectation for such an inflow
  (see Payslips).
- Tax: full AU income tax, versioned per financial year; estimate-only
  (actual-paid tracking deferred), per-person, modelling HELP debt and
  private-hospital cover; target financial year FY2027. Each member's HELP/HECS
  balance is a single standing figure (the `help_debt` table, not FY-scoped),
  edited on its own HELP debt tab, that feeds the tax estimate and counts as a
  net-worth liability. The HELP debt tab and the per-member tax profiles (residency,
  hospital cover, date of birth) are compact list rows on wide screens (name, aligned
  pill and figure columns, an `Edit <name>` pencil) and bordered cards on narrow ones;
  editing opens inline in place of the row. A savings goal's modelled interest rate
  (`annual_interest_bps`) is assessable: the estimate adds each goal a projected
  annual figure — `startingBalance × annual_interest_bps / 10000`, a simple
  non-compounding number, off the linked saver's real balance where the goal
  links one, else `current_balance_cents` — as `other` income, attributed wholly
  to an individually-owned linked saver's owner and split 50/50 across the
  household's members for a joint saver or a goal with no resolvable link. It is
  a `@nest/household` concern (`projectedInterestIncomeInputs`,
  `splitAcrossMembers`), threaded through `estimateHouseholdTaxFromRows` so it
  reaches the whole-year Tax/EOFY figures and, via the same adapter, the
  fortnightly buffer's active-now estimate; `@nest/tax` and `@nest/plan` are
  untouched. The `eofy-share` edge function serves each goal's rate, balance and saver link
  (never its name or target) and a minimal account set so the shared EOFY view estimates the same figure. A taxable ONE-OFF is assessed under the concession its
  treatment names rather than as ordinary salary, which would overstate a
  redundancy by thousands: a genuine redundancy's tax-free amount (a base limit
  plus a per-year amount for each completed year of service) is excluded from
  assessable income entirely and its excess is an excluded ETP capped by the ETP
  cap alone; a non-excluded employment termination payment is capped at the lesser
  of that cap and the whole-of-income cap net of the member's other taxable
  income; unused leave paid out on a redundancy is assessable in full with the tax
  on it capped at a flat maximum rate; and ordinary income is assessable in full.
  The concession is delivered as an OFFSET, never by holding the payment out of
  income: the assessable part joins taxable income like any other — lifting the
  LITO taper, the Medicare levy, the surcharge, HELP repayment income, and
  Division 293, all of which assess taxable income — and the offset brings the
  effective rate on the concessional part down to its capped rate by the ATO's
  difference method, applied alongside LITO and floored with it, so it can never
  create a refund on its own and leaves the Medicare levy untouched (the config's
  rates therefore EXCLUDE the levy, which is why they read 2% under the commonly
  quoted figures). The ETP rate turns on the member's age at the payment date, so
  `members.date_of_birth` — optional, entered on the Members & tax profiles settings
  page beside their tax profile, for any household member (`set_member_date_of_birth`
  is the only write path; tax profiles and HELP debts are household-wide CRUD) —
  is tested against the year's preservation age; unset reads as below
  it, the higher rate. **The annual and fortnightly figures deliberately disagree
  about one-off money**: the annual ones are whole-year truths that include it,
  the fortnightly ones are derived net of it, and the estimate reports the
  one-off gross and its own after-tax value separately so the gap is named rather
  than read as a bug.
- Household year view: the EOFY tab opens with a read-only Household card
  (`HouseholdYearSummary`, passed to `EofyScreen` as `householdSection`, on the
  shared advisor view too) of combined income, deductions, taxable income,
  tax, super, and take-home with a per-member breakdown, plus the Medicare levy
  surcharge family-income test (`mlsTest` / `householdYearSummary` in
  `@nest/tax`): family income, tier, liability, and distance to the next
  threshold, with an ephemeral dependent-children input (0 on load, local-only on the
  shared view). See
  [`docs/tax.md`](docs/tax.md#household-view-and-the-mls-family-income-test) for
  what MLS income does and does not capture.
- EOFY summary: a read-only filing-prep tab (`/eofy`) that gathers the
  household's already-tracked tax data — the tax estimate, the payslips' actual
  PAYG withheld, deductions, super contributions, and HELP debt — into one
  per-member view for a financial year picked from a selector built from the tax
  engine's published configs, so the selector scales as future FY configs are
  added. Every source is scoped to the selected year, payslips included, so the
  estimate's balance is that year's real refund or bill rather than a liability
  with nothing paid against it — the same figure the Tax tab shows for the same
  rows, in the same words. It aggregates existing data
  only: no new tables of its own (the net capital gain is derived from recorded
  trades), no actual-paid-tax tracking, and no checklist state. Each
  member's card condenses their filing-relevant tax figures, states the withheld
  total and the number of payslips behind it (a year with no payslips says so,
  rather than reading as a year that withheld nothing), lists their claimed
  deductions grouped as on the Deductions tab (each group, the automatic donations
  group included, a heading with its payments and summed total, then the
  ungrouped deductions as top-level rows) with their receipt, shows their super contributions against the same
  cap warnings as the Super tab, and shows their standing HELP balance with the
  year's estimated repayment; nothing on the tab is editable.
- Tax deductions: each member owns many deductible expenses on their own Tax
  deductions tab (the `deduction` table, FY-scoped), each an amount and date
  tagged to a member. A deduction reduces that member's taxable income in the
  tax estimate — so their estimated tax falls and take-home rises — appearing as
  a Deductions line in the Tax tab's income build-up and flowing through to the
  Summary. `amount_cents` is always the figure saved and read downstream; a
  deduction states its `basis` (`amount`, the default, `distance`, or `hours`) to
  say how that figure was arrived at. The dollar/distance/hours choice is a
  **work expense** concern alone — a donation and a tax agent fee are always a
  receipted dollar figure, so the form offers them no toggle and
  `deduction_distance_basis_work_expense` and `deduction_hours_basis_work_expense`
  hold the `distance` and `hours` bases to `category = 'work_expense'` in the
  database. A work-related car expense claimed under the ATO's
  cents-per-kilometre method is entered as `distance_km` kilometres instead of a
  dollar figure: the form computes and shows back `amount_cents` from the
  deduction's own financial year's published cents-per-km rate
  (`@nest/tax`'s versioned `carExpense` config, read by `carExpenseDeductionCents`)
  and that figure — not the distance — is what is saved, the same
  snapshot-at-write-time pattern `payslip_line.attracts_super` follows so a later
  change to the ATO rate cannot retroactively move a deduction already claimed.
  The form warns, without blocking the save, when the distance exceeds the ATO's
  cap on kilometres claimable per car per year under this method. The
  `deduction_basis_attribution` check constraint holds each basis to its own
  column (`distance_km` set only when `basis = 'distance'`); the database does
  not itself compute `amount_cents` from `distance_km`, since the cents-per-km
  rate is versioned in `@nest/tax`, not stored in Postgres. Working from home
  under the ATO's fixed rate method is the `hours` basis: the member enters
  `work_from_home_hours` and the form computes and saves `amount_cents` at the
  deduction's financial year's cents-per-hour rate (`@nest/tax`'s versioned
  `workFromHome` config, `workFromHomeDeductionCents`), snapshotted like the
  distance basis. The fixed rate covers energy, internet, phone, and stationery
  and consumables, so those running costs cannot also be claimed, and the member
  must keep a record of the hours worked; the form says both briefly. It applies
  to manual entry (no receipt is expected), so the basis choice sits in the
  manual-entry fields of the receipt-first Add card. A deduction on the
  amount basis may be claimed at less than its full cost: `full_amount_cents`
  states what it cost, `work_use_percent` the share claimed (100 by default), and
  `amount_cents` — the figure every reader still uses — must equal
  `full_amount_cents` at that percentage, rounded to the nearest cent
  (`deduction_work_use_apportioned`, enforced in the database rather than trusted
  from the client, because a wrong figure here is a wrong figure on a tax return;
  `workUseAmountCents` computes the same rounding client-side so the form's shown
  claimable figure never disagrees with what the constraint will accept). The
  form's "Amount" field is the full cost, not the claim, so editing a part-claimed
  deduction reopens on what it cost rather than showing back a figure that was
  itself derived; a "Work use %" field beside it (`deduction_work_use_range`:
  greater than 0, at most 100) shows the claimable amount once it departs from
  100. A distance- or hours-basis claim is pinned at 100% work use
  (`deduction_work_use_basis`): its kilometres or hours are work-related already, so a
  percentage on top would discount the claim twice. `full_amount_cents` has no
  plain column default — "whatever `amount_cents` says" depends on another
  column of the same row, which `DEFAULT` cannot express — so a
  `snapshot_deduction_full_amount` BEFORE INSERT trigger fills it from
  `amount_cents` when a write leaves it unstated, the same shape
  `snapshot_payslip_line_attracts_super` fills `attracts_super` with. A
  deduction also states its `category` (`work_expense`, the default,
  `donation`, or `tax_agent_fees` — extensible for any future kind that is not
  a super contribution) up front, before the receipt is picked, mirroring how
  `basis` is a form choice for a work expense. The category is fixed once the
  deduction exists (`deduction_category_immutable`, a BEFORE UPDATE trigger), so
  the edit form has no category control: a deduction entered under the wrong one
  is deleted and re-added. The basis is fixed the same way
  (`deduction_basis_immutable`), so the edit form has no basis toggle either.
  The edit form stays near the row's compact footprint — description, amount (or
  kilometres), and date — with "Work use %", the Group picker, and the receipt
  controls behind a "More details" toggle that starts open only when the
  deduction already uses one of them. The EOFY tab and the shared EOFY
  link show a part-claimed deduction's full cost and work use beneath its
  deductible amount (`$200.00 at 60%`), a distance-basis one its kilometres
  and the year's cents-per-km rate, and an hours-basis one its hours and the
  year's cents-per-hour rate (`120 hours at 70c/hr`), so a tax agent can check
  the claim.
  `deduction_work_use_basis` pins
  `work_use_percent`
  at 100 for every category but `work_expense` too, the same rule as the
  distance basis: a donation and tax agent fees are claimed in full or not at
  all, so the "Work use %" field is pinned and hidden for them exactly as it
  already is on the distance basis. **Personal deductible super contributions
  are never a `deduction` category.** They are entered on the Super tab as
  `super_contribution.kind = 'personal_deductible'`, which already reduces
  taxable income and feeds the concessional-cap tracking there; a `deduction`
  row for one too would double-count it against taxable income and bypass cap
  tracking entirely. Each deduction may carry ONE stored receipt
  (`deduction_receipt`, unique on `deduction_id` so the database holds it to
  one), the file held in a private Supabase Storage bucket (`receipts`) laid
  out under `<household_id>/<deduction_id>/…` so Storage RLS gates access by
  household membership; the row stores no name and every listing shows it as a
  "Receipt" link. The Add deduction card opens on the receipt prompt alone (the
  kind of deduction, a receipt input that also takes several files, one line saying
  the details are read for the member to check, and a secondary "Enter details
  manually"); the fields appear when the member chooses to type, or once a receipt
  has been stored and read, or could not be, and stay once shown. A card opened
  inside a group starts on the same prompt, taking one receipt; a draft and edits
  open on their fields. Adding a deduction lets the
  member pick the receipt as the
  FIRST step, before the deduction exists: the add form mints the deduction id
  client-side and the picked file uploads immediately to Storage under it
  (Storage has no foreign key, so this is safe ahead of the row — unlike
  `deduction_receipt.deduction_id`, a real, non-deferrable one). Picking the
  file is what triggers extraction pre-fill: it is read with Claude Haiku
  4.5 via the `deduction-extract` edge function, primed with the deduction's
  `category` to expect the right kind of document — a purchase receipt/invoice
  for `work_expense`, a donation tax receipt for `donation`, an invoice for
  `tax_agent_fees` — so a genuine DGR donation tax receipt is not rejected for
  failing to look like a purchase. It fills in the
  description, amount, and date that are not already the member's own — typed
  here already — with a note saying the details were extracted by AI and
  asking for them to be checked; every failure mode (an unconfigured key, a
  file that does not look like the expected document, a file type the model
  cannot read, a size past the cap, a rate limit, a model failure) reads as its own inline note and never
  blocks the save, exactly as payslip extraction. Picking another file replaces
  the first, which is read afresh. The deduction and its uploaded receipt are
  written together in one transaction
  (`create_deduction_with_receipt`), keyed on the id the form minted, so a
  retried save rewrites the same deduction and replaces its receipt rather than
  duplicating either. A file the member removes or replaces, or the whole add
  flow they walk away from, is deleted again, best effort: a delete that fails
  is swallowed, and a closed tab runs no cleanup at all. Editing an existing
  deduction carries none of this — its receipt is attached, replaced, or
  removed only from that deduction's edit form (a settled row shows just an
  inline "Receipt" view link beside the description), each such upload writing its
  `deduction_receipt` row immediately since the deduction already exists (a
  replacement repoints the row and deletes the old object, best effort).
  A deduction can be created from a ledger outflow: `deduction.transaction_id`
  (nullable, composite FK `(transaction_id, household_id)` → `transactions`
  `on delete set null`, partial unique so a transaction backs at most one
  deduction) is set by `create_deduction_with_receipt` when the add form opens
  from `/deductions?transaction=<id>`, prefilled with the transaction's
  description, absolute amount, local date, and that date's financial year, with
  the category, basis, and work use chosen as usual and a receipt still
  attachable. The deduction shows its source transaction beneath its row;
  deleting the transaction clears the link and keeps the deduction, and deleting
  the deduction frees the transaction.
  A **group** names a set of one member's deductions for the financial year —
  a subscription paid monthly, a trip's several purchases, anything claimed in
  more than one payment — and each payment is already a deduction in its own
  right, so grouping them is a READING of rows that exist rather than a new kind
  of row. A `deduction_group` names the group and `deduction.group_id` files a
  payment under it; the tab collapses the set to one row carrying the name, the
  payment count, and the summed total, expandable to the payments themselves,
  each with its own date, amount, and receipt. The total is summed from the
  payments and never stored, because every payment is a deduction the tax
  estimate already counts: a stored group total would be the only figure in the
  app able to disagree with what is actually claimed. Nothing downstream
  changes — the tax estimate, the EOFY tab, and the Summary read `deduction`
  rows and are indifferent to whether one sits in a group. Adding a payment from
  the group's own row is the ordinary add-deduction flow with the group filled
  in, extraction and all, so the amount and date come off the receipt for the
  member to confirm. A group is scoped to one financial year, as a deduction is:
  an expense whose payments span 30 June is one group per year, because a
  group's total is meant to BE the figure claimed for its year, and a group
  spanning years would total money from two returns while the tab could only
  ever show part of it. The composite reference (id, household_id, member_id,
  financial_year) holds a payment to its group's member and year, and dropping
  a group ungroups its payments rather than deleting them — each is still
  claimable on its own. Which group a deduction sits in is editable after the
  fact: the form offers a Group picker listing that member's standard groups for
  the year, with an explicit None, so a standalone non-donation can be filed
  under one and a payment can be moved or taken back out. The picker is offered wherever
  the group is a question — editing any deduction, or adding a standalone one —
  and withheld where it is already answered, namely adding a payment from a
  group's own row, which is what that control means. Reading a new non-donation's
  receipt on the server also suggests a group: `deduction-extract`, given
  `memberId`, sends Anthropic the names of that member's standard groups for the
  year and the descriptions and dates of some of their payments along with the
  receipt, and returns `group_id` only when the receipt clearly belongs to one. An
  on-device read matches among the same groups on the device, sending nothing. The
  picker preselects it for the member to confirm, never over a choice they made
  (None included); no clear match is no group, and no group is ever created. A form
  opened from a group asks for no suggestion. Editing is a plain field
  update rather than `create_deduction_with_receipt`, so the group it writes
  cannot be dropped the way the add path's was.
  **A donation is grouped automatically, into a group of donations alone.** A
  `donation` saved with no group is filed by the
  `file_donation_in_default_group` trigger (`before insert or update`) into the
  member's `donations`-kind `deduction_group` for the year (`deduction_group.kind`
  is `standard`, the default, or `donations`), that group created the first time
  it is needed; the 20260921010000 migration flags existing automatic groups and
  files existing donations the same way. The kind, not the name, marks the group,
  so a member's own group named "Donations" is an ordinary standard group. Only a
  donation can sit in a `donations` group and a donation can sit in no other
  group — the same trigger refuses either — so a donation is always in its
  donations group, and clearing a donation's group snaps it back. A work expense
  or tax agent fee is never auto-grouped. The `donations` group cannot be renamed
  or re-kinded (a trigger) or deleted (row-level security), and the Deductions
  tab shows it with no edit or delete control. A donation has no Group picker or
  drag handle, the picker lists only standard groups, and a form opened from a
  donations group offers donations alone (a standard group offers no donation);
  changing a donation to another category takes it out of the group.
  A non-donation payment can also be dragged (pointer or touch, by its grip
  handle) onto a standard group to file it, onto another to move it, or onto the
  ungrouped list to clear its group; only that member's standard groups for the
  year are targets, and the form's picker remains the keyboard path.
  Nothing downstream notices — the tax estimate, EOFY tab, and Summary read
  `deduction` rows regardless of grouping.
- Payslips: each member owns many payslips (the `payslip` table, FY-scoped), one
  per pay event, carrying the actuals — gross, tax withheld, super, net, plus the
  slip's optional salary sacrifice and year-to-date running totals. A slip is filed
  under the financial year its pay LANDED in — derived from `paid_on`, falling back
  to the pay period's last day where the slip states none — because the ATO assesses
  salary and wages in the year they are paid, so a fortnight worked to 28 June and
  paid 1 July counts in the later year. The form derives that year and shows back
  which date decided it, and the `payslip_financial_year` check constraint holds the
  same rule in the database, `financial_year` staying a plain writable column rather
  than a generated one. The pay period is never clipped to that year: a straddling
  period counts all of its own days, and where the pay cycle is known the year's own
  length does not enter the arithmetic at all — it supplies the 365/366 denominator
  only for a slip with no cycle to read. Every OTHER expectation is a fraction of one
  PAY PERIOD, not of the year: a fortnightly wage is paid 26 times a year, not the
  26.07 a calendar-day share of the year implies, so a part period is the per-period
  amount times its days over the days one whole turn of the cycle spans (7 × weeks
  for a week-based cadence, the real calendar length of the months a turn runs
  through from the period's first day for a month-based one). The cycle read is the
  inflow's PAY cadence — `pay_schedule` where the row states one, `schedule`
  otherwise — never the frequency its amount is merely expressed in. A whole period
  therefore yields the per-period amount exactly on either basis, so there is no jump
  at the boundary and no proration remainder to excuse. A figure lands on that part
  basis two materially different ways and the card SAYS WHICH: either the period is
  not one whole turn of the cycle (a first or last slip, an off-cycle or back-pay
  one), so its figures really are a fraction of a period's pay; or the period IS a
  whole turn and it is the dated inflow behind it that covers only part of it — a pay
  rise modelled as the old rate ending and a new one starting — where each share is
  exact, the shares sum to a whole period at the blended rate, and a variance against
  one is real pay off plan rather than proration noise. A slip's
  own YTD figures rank by payment date too, so the anchor slip is whichever pay
  landed last, while the LIST stays ordered by pay period — every slip has one,
  `paid_on` is optional. The figures are
  always confirmed by the member, and one employer per member means there is no
  per-employer stream handling — a job change is modelled the way a pay rise is,
  the old inflow ending and a new dated one starting. A slip carries NO inflow of
  its own: its LINES (`payslip_line`) are the whole of its reconciliation, each an
  amount under the label the slip prints, and each stating its `kind`. An
  `earning` names the projected inflow it draws on (nullable — a bonus or back-pay
  line maps to none); a `tax` line names the component of the liability it pays
  (`payg` or `stsl`) and no inflow, a check constraint holding each kind to its own
  columns. One payment routinely covers several projections at once — salary plus
  one or two on-call allowances — and many lines may draw on the SAME inflow
  (ordinary hours and annual leave both come off the salary), so gross variance is
  measured per inflow: each inflow's lines are summed and held against that
  inflow's expectation for the period, keeping a steady salary's variance at nil
  while a lumpy allowance's stands on its own. A group drawing on an inflow that
  arrives in only SOME pay periods is not measured against the period at all: it
  reports a null expectation and variance on an `occasional` basis and the card says
  "Not measured per period" rather than "No projection to compare", the projection
  existing and being annual. The slip's whole gross expectation goes null too, with
  the amount named, because summing only the measurable groups would hold the WHOLE
  gross against part of it and read an ordinary on-call fortnight as above plan by
  the whole allowance; an unmapped line still reads as gross above plan, its earnings
  genuinely being unexplained. Withholding STAYS the year's liability spread evenly —
  the liability is one figure over all of a member's income and marginal rates make
  it no sum of per-inflow parts — so a period carrying the allowance withholds more
  than that, which the card says. Such an inflow is read across the YEAR instead: one
  row per inflow no period measures above the member's list, its actual so far against
  what the plan expects by the date the latest pay reaches, shown once rather than
  on every card where it would read as the per-period comparison it is not. A ONE-OFF
  joins that block on the same rule and for a plainer reason — it states a date rather
  than a cadence, so no period was ever owed a share of it and it is never the slip's
  cadence anchor however large its group — but its row is worked out differently: an
  occasional inflow's expectation is prorated across the days of the year run through,
  because its money accrues over them, while a one-off's is a STEP, the whole amount
  from the day it lands and nothing before, so a redundancy due in May is not most of a
  year's worth behind in December nor a cent short the day after it is paid.
  A slip's tax is measured per component the same way — STSL against the
  compulsory HELP repayment inside the liability, PAYG against the rest — so a
  study-loan component that is short cannot hide behind income tax that is over.
  The pay cycle the slip's OWN expectations
  (withholding, concessional super) are divided by is derived from the largest
  MEASURABLE earnings group's inflow; where the lines name no such projection there
  is no cycle and every figure is apportioned by calendar days of the year, which a
  disagreement among the groups is deliberately NOT — the cadence check still requires
  the period to be one whole turn of the chosen cycle, so a wrong pick costs the
  scaling and never a wrong division. An occasional inflow is never that anchor
  however large its group: its cadence says which turns the money could land on, not
  how many times a year it does, and it rides the steady inflow's payrun, which is the
  cycle the employer really withholds on. The lines need not sum to the printed
  gross or tax total; each remainder is unallocated and surfaced, not absorbed,
  which keeps the printed totals an independent cross-check against a misread.
  Expected employer
  super is charged on the gross less every earnings line recorded as earning
  none, so an on-call allowance never inflates it; each line snapshots that
  decision from its inflow when it is written, because a payslip is a historical
  record and retiring the inflow must not move what a past slip was measured
  against. A slip with no lines has nothing to be measured against, so it expects
  no gross and charges the guarantee on all of it. The slip and its lines are
  written by one RPC
  (`upsert_payslip_with_lines`) keyed on the id the form mints, so a save is one
  transaction and a retry rewrites the same slip rather than duplicating it.
  Itemisation is per-period totals only — there is no shift or roster entity. Each slip may carry
  an attached document, the file held in a
  private Supabase Storage bucket (`payslips`) laid out under
  `<household_id>/<payslip_id>/…` so Storage RLS gates access by household
  membership. Picking that document is what triggers **extraction pre-fill**: the
  form mints the payslip id, stores the file under it straight away (the file is
  the auditable record either way, and the `payslip-extract` edge function takes an
  object path), then reads it with Claude Haiku 4.5 and fills in the figures it
  found. Each one lands in the field it fills, and one short note says the details
  were extracted by AI and asks for them to be checked against the document — the
  member checks the fields, so the note restates none of them. It reads the slip's ITEMISATION the same way: each
  printed earnings line and each printed tax line, label and amount as printed, a
  section TOTAL row never among them because each total is a scalar figure already.
  Those tables print a column per period beside a year-to-date column, so a row's two
  amounts are reported SEPARATELY and only the period one becomes a line: a row
  printed year to date alone is money earlier pays carried and is left out quietly of
  earnings and tax alike, since itemised into this pay it would inflate the per-inflow
  gross variance, the unallocated remainder, the OTE base for expected super, and the
  per-component tax variance. The two columns are never compared — on the first pay of
  a financial year they legitimately match — and a period amount that is printed but
  unconvertible stays the gap it is rather than being dropped.
  A tax line's component comes from the model, the slip stating it plainly, and a
  line whose words do not say comes back unnamed rather than quietly `payg` — that
  line fills in with its component unset, its own picker asks which part it pays,
  and the save waits until the member says. Which INFLOW an earnings line draws on
  is never asked of the model, the
  household's inflows being nothing the slip shows: the client matches the printed
  label against the member's own taxable inflow names, whole label to whole name
  ignoring case and whitespace, pre-selects only on a single exact match shown on
  the line's own picker, and leaves every other line's inflow to be picked.
  Extraction writes nothing: it never overwrites a
  figure that is already the member's — one they typed here, or one the payslip
  being edited already holds — nor lines that are, a section at a time: the earnings
  lines and the tax lines are each the member's own once any row of that section was
  edited here or came off the saved slip, so a read itemises only the sections left
  alone and stands its lines in for the untouched rows there. Every field and every
  line stays editable, and the member's
  own save is what persists. A negative LINE amount pre-fills as printed, where a
  negative total is left blank for the member to type — `payslip_line.amount_cents`
  is signed and the slip's own totals are not — and a line whose printed amount
  cannot be converted is left out rather than filled in half-way, the gross it does
  not account for reported as unitemised against the lines themselves.
  An unconfigured key, a file that is not a payslip, a
  file type the model cannot read, a size past the cap, a rate limit, and a model failure each read as their own
  inline note and fall back to manual entry; none blocks the save. A stored document
  the member clears, replaces, or walks away from is deleted again, best effort: a
  delete that fails is swallowed rather than surfaced, and a closed tab, a refresh,
  or a killed PWA runs no cleanup at all, so an object no payslip references can
  survive. Payslips drive per-period
  variance against the projection (gross, withholding, super) and the FY's summed
  actual withheld feeds the tax engine's `paygWithheldCents`, turning the estimate's
  balance into a concrete refund or bill. Up salary credits corroborate each
  slip's NET pay, never its withholding (Up sees only net): the card names the
  credit that carried it and its difference from the slip's and the plan's net,
  and each member's credits for the year are listed with pay-cadence and amount
  drift, derived on read by `corroborateNetPay` (see
  [`docs/up-ledger-sync.md`](docs/up-ledger-sync.md#4-actual-payg-tax-paid-vs-estimate)).
  The tab's three year-to-date figures —
  gross, withheld, super — each carry the SAME reading for the year, in a card's own
  wording and colours: the expected side is the sum of the expectations already
  measured for the slips entered, never an annual figure times the share of the year
  elapsed, so a fortnight not yet entered is not reported as $5,000 behind and the
  year is literally the cards' own `PayslipVariance` objects summed. A slip a figure
  has no expectation for is dropped from BOTH sides rather than counted against nil
  — which would read an unmapped $9,000 bonus as $9,000 above plan — so each figure
  is counted over the slips it can cover and says "across 3 of 4 slips" where that
  is fewer than the whole year, or "No projection to compare" where it covers none.
  The three are counted separately because a slip may have one figure's expectation
  and not another's. The withheld figure — per period and
  year to date — is the slip's whole PRINTED tax total, PAYG income tax plus any
  STSL study-loan component, because the liability it nets against already includes
  the compulsory HELP repayment that STSL pays; the extraction prompt, the entry
  form, the column comments, and `docs/payslips.md` all say so. Itemising the two
  as tax lines splits how the variance READS, never what the year counts as
  withheld: that stays the sum of every slip's printed total. RLS is household-wide,
  exactly as for the other per-member tax tables: `member_id` is a tax attribution,
  not a privacy boundary.
- Superannuation: modelled in full per person. Concessional contributions reduce
  taxable income and are taxed at 15% in the fund, with Division 293 for high
  earners; contribution caps (with manual carry-forward) and the government
  co-contribution are modelled, all from the versioned per-FY config alongside the
  tax config. Each member's balance is a dated baseline that auto-accrues modelled
  contributions between manual true-ups, seeds a net-worth view (assets less
  liabilities: account balances split into super and other, plus the vested value
  of each member's startup-equity grants, less each member's HELP debt; any
  account can be excluded via a shared household-wide flag that drops it from
  net-worth totals alone — not retirement projection or budgeting), and projects
  to retirement from each member's date of birth under client-side (localStorage)
  return and retirement-age assumptions. A
  savings goal's modelled interest rate (`annual_interest_bps`) drives its own
  balance projection and is assessable income in the tax estimate (see Tax).
- Equity: each member owns many startup-equity grants (options or shares) on their
  own Equity tab (the `equity_grant` table), with a cliff and vesting schedule.
  Entry is manual — there is no Cake or cap-table API — so the household maintains
  the current price per share itself. Only the vested portion is valued (options
  at their gain over the strike, shares at the price per share) and that vested
  value counts toward net worth as an asset. The vesting and valuation math is
  pure, in `@nest/plan`. A member records what they do with a grant: an
  **exercise** (`equity_exercise`: date, options exercised, strike paid
  snapshotted from the grant, an informational market price) and a **sale**
  (`equity_sale`: date, shares, price per share, fees), both on the Equity tab.
  Only unexercised vested options are valued as options; exercised shares still
  held are valued as shares and sold shares leave holdings. Triggers keep
  exercises on option grants and within the grant, and sales within the shares
  held (exercised options, or the whole of a share grant). Sales are capital-gains
  events: options follow the startup concession, so no discount is taxed at
  exercise, the cost base is the strike paid (nil for shares), and the CGT
  discount's holding period runs from the grant date. Gains join the trades'
  gains in the year's net capital gain (`matchEquitySales` in `@nest/tax`,
  `equitySaleGains` in `@nest/household`), and `eofy-share` serves the three
  equity tables so the shared view agrees. See
  [`docs/investments.md`](docs/investments.md#equity-sales).
- Investments: each member records their share and ETF buys and sells by hand on
  the Investments tab (`/investments`, the `trade` table: ticker, date, units,
  price per unit, brokerage fee), keyed by `source` + `external_id` as
  `transactions` is so a later brokerage import can upsert. Holdings (units, cost
  base, average cost), FIFO parcel matching, realised gains per financial year,
  and the 50% CGT discount for parcels held more than 12 months are all derived
  from the trades in `@nest/tax` (`capitalGains.ts`), never stored, so editing or
  deleting a trade recalculates everything. A member's net capital gain (after
  losses, with losses carried forward, and the discount) is assessable income in
  the tax estimate — in the annual figures and out of the fortnightly ones, like
  one-off money — and shows in the Tax tab and the EOFY views, the shared one
  included. Holdings count toward net worth in the Equity group at the ticker's
  last traded price and stay flat in the projection. A member can also add
  trades by uploading a broker contract note, confirmation, or statement
  (`trade-extract`, Claude Haiku 4.5): each trade on it becomes a reviewable
  draft the member saves, edits, or discards, a likely repeat of an existing trade
  is warned about, and the document is kept (`trade_document`, `trade.document_id`,
  the `receipts` bucket) and linked from the trade; extracted trades stay
  `source = 'manual'`. The Add trade card opens on a contract-note prompt the same
  way the Add deduction card opens on a receipt prompt (fields appear on Enter
  details manually, or once a file is read or cannot be; one file prefills the
  form; several files or a multi-trade document open the bulk review); editing a
  trade takes none.
  `trade-extract` answers failures with a stable `code` and
  fixed copy. A trade's unit price is the one money value held finer than a cent:
  `price_per_unit_microdollars` (integer millionths of a dollar, so CommSec's
  `33.083072` is exact), converted from printed text in TypeScript. All trade
  arithmetic is integer (`BigInt` in `@nest/tax`'s `unitPrice.ts`) and rounds
  half-up to cents once per trade, as a contract note prints it; brokerage is the
  fee including GST. See
  [`docs/investments.md`](docs/investments.md).
- Extraction eval: a synthetic labelled corpus and harness compare the server
  extractors with Apple Foundation Models (`supabase/functions/_eval/`,
  `evals/foundation-models/`); see
  [`docs/on-device-extraction.md`](docs/on-device-extraction.md) for the
  confirmed SDK facts and results and
  [`docs/extraction-eval-design.md`](docs/extraction-eval-design.md) for the
  evals that choose a model per document type. `_eval/haiku.ts` runs the Claude
  arms (Haiku 4.5 and 5.5, Sonnet, Opus, Fable) across effort levels and input
  paths with usage and cost capture, confirming a projected cost before spending. The scorer reports error classes,
  wrong-but-confident and severe errors, risk-coverage, repeat stability and a
  seeded clustered bootstrap with Holm correction. A seeded noise pipeline
  (`_eval/noise.ts`, `manifest.json`) renders photographed, scanned and
  screen-captured variants of the clean documents; only born-digital variants
  keep a PDF text layer. `_eval/strata.ts` (`corpus.ts --strata`) generates 500
  seeded documents of receipt, payslip, trade and non-document layouts, locales,
  statement lengths and adversarial pages, each with a `source` for the
  bootstrap clusters. Real documents stay git-ignored under `evals/local/` and
  are never committed: `_eval/local.ts` holds the storage layout, consent per
  arm, labelling and the 20% verification sample, and lays out a corpus directory
  per arm; `_eval/redact.ts` and `ExtractionEval redact` paint identifiers out
  of the raster and text for arms that leave the machine; `_eval/reskin.ts`
  re-skins a transcribed layout with seeded values and a re-derived label
  (T2, shareable); `_eval/aggregate.ts` reports by stratum only, withholding
  strata under five documents.
- On-device receipts: the native apps read deduction receipts with the system
  model when it is ready (`DeductionReceiptExtractor`, from the PDF text layer or
  Vision OCR), converting the printed text in Swift as `fields.ts` does, and
  fall back to `deduction-extract` on any doubt. Settings → Documents ("Read
  documents on this device", per device, on by default) turns it off; off always
  uses the server. Payslips and trade documents are read only on the server
  (`payslip-extract`, `trade-extract`), as are all PWA and MCP reads; on-device
  reads never send the document's text to Anthropic. The native apps straighten a
  photo before either read (`PhotoStraightener`), and the PWA before a server read
  (`straightenedPhoto`), sending the server the copy as `straightened`; the stored file stays the original. See
  [`docs/native-screens.md`](docs/native-screens.md#uploads).
- Uploads: anywhere the app takes a file (deduction receipts, payslips, trade
  documents) it accepts ANY type, up to 25 MiB (checked in the PWA and by the
  `receipts`/`payslips` buckets' `file_size_limit`). The extension alone decides
  treatment, in one table mirrored in `apps/pwa/src/lib/uploadFile.ts` and the
  edge functions: a PDF or JPEG/PNG/GIF/WebP is stored under its own type, opened
  inline, and read by extraction; anything else is stored as
  `application/octet-stream` and opened as a forced download, so HTML or SVG is
  never rendered. Extraction is skipped for a type the model cannot read — the
  client does not call it, and the functions answer `unsupported_type` if asked —
  the file stays stored and attached, and the form says it cannot be read
  automatically while the details are typed by hand. A HEIC/HEIF photo is
  re-encoded as JPEG in the browser where it can decode it. Each of the three
  surfaces also takes MANY files at once (up to 20 open at a time) from the Add
  card's own file input, picked together or dropped on the card (one file is read
  into the card as ever; several are handed to the queue, and for deductions and
  payslips the card closes; a form opened inside a deduction group, and edits, take
  one file): one shared queue (`useUploadQueue`, `BulkUploadPanel`)
  stores and reads at most three at a time, each into its own reviewable draft with
  its own status (queued, reading, ready, couldn't be read, unsupported type,
  saved). One file failing never blocks the others; reading being off (not
  configured, out of credit, key refused) stops the queue with the function's fixed
  copy instead of repeating the call per file. Drafts are saved one by one, or
  together with Save selected, under ids minted when the file is added, so a retry
  cannot duplicate; a draft discarded, or a panel closed, deletes the stored files
  no saved record references. Replacing a single deduction's receipt stays a
  single-file control. In the native iOS app, files shared in from other apps join
  the signed-in member's deduction queue as work expenses (the native screen runs
  the same queue, `Screens/Uploads`). See
  [`docs/bulk-upload.md`](docs/bulk-upload.md).
- Budgeting is plan-only, on the household's pay cycle (weekly, fortnightly or monthly,
  set on the Household screen, with a switch offered when a saved salary or wage
  is paid on another; `PayCycleStore` natively, `usePayCycle` in the PWA): the household allocates projected
  after-tax income across grouped categories (Needs / Wants / Discretionary /
  Temporary / Savings / Investments) with a live remaining buffer, shown on the
  Summary as a ledger, an allocation donut, and a cash-flow Sankey (lazy-loaded SVG
  on the web, a `Canvas` natively from the same engine graphs and layout;
  `cashFlowGraph`) that follows the donut's take-home/gross basis, starts from
  each active recurring inflow (taxes and salary sacrifice attributed across
  taxable inflows pro rata to gross; non-taxable bear none), draws a
  negative buffer as a Shortfall source, scales every node and ribbon
  by one value-to-pixel factor, and can drill into budget lines. The
  Budget screen shows the plan alone; the Spending screen (`/spending`,
  in the nav's Review group, native and PWA) shows each group's actual spend for a period of the
  household's pay cycle (stepped from the cycle's payday, else the
  earliest confirmed salary/wage payday, else 2020-07-01, from the stored inflows so
  planning mode never moves it;
  steppers back and forward to today's) beside its planned subtotal, as spent
  and left or over. A group's actual is the sum of its items', each
  item and allowance also shows its actual over its own cadence's period
  (cadences no longer than the pay cycle per pay-cycle period, monthly per calendar month,
  quarterly per quarter, annual per financial year) and the financial year to
  date against what should have accrued, Not budgeted shows its own total,
  pending spend counts and is named, each item, the member's own allowance and
  Not budgeted has a rules sheet (ordered rules with a preview of the recent
  spend a draft matches, the rules ahead taking some of it with an offer to
  put the rule ahead of them, and a backdate previewed before it saves), a
  Rule order sheet (from the rules sheets and the Payees screen) moves any rule
  across targets in the household's one order, and
  transaction review and the Transactions list carry a Counts toward picker
  (an item live that day, the member's own allowance, Not budgeted, or
  Automatic). A payee no rule or member has placed before prompts there for
  where it counts, offering a "Payee is" rule from its posting day, and a payee
  members sent to one target three times offers that rule; the Payees screen
  (`/transactions/payees`, native and PWA) lists the past three months by payee
  (`payee_spend`), largest first, sending a payee somewhere as a rule backdated
  over them (`payee_spend_choices` counts the choices, both SECURITY INVOKER).
  The PWA's Spending and Allowance screens show the same actual spend (period
  bar, group, item and allowance lines, Not budgeted) and the same rules sheets,
  with Rule order as its own page (`/budget/rules/order`), and its review,
  Transactions and Payees screens carry the same picker, prompts and rules.
  The plan's figures (Summary, Planning, Budget, Allowance, Inflows,
  Breakdowns, Tax estimate) switch between week, fortnight and month, and
  Spending between the pay cycle and a calendar month (Allowance's spend
  following), in memory only (`ViewPeriodStore`, native and PWA): both start on
  the pay cycle and return to it on a fresh
  launch or page load, sign-out or after 30 minutes away. See
  [`docs/budget-and-savings.md`](docs/budget-and-savings.md#view-period) and
  [`docs/native-screens.md`](docs/native-screens.md#view-period).
  Per target, every spend transaction counts toward a budget item, a member's
  allowance, or Not budgeted: a member's choice (`transaction_allocation`,
  split-capable, written whole by `set_transaction_spend_target`) beats the
  household's ordered rules (`spend_rule`, conditions on payee, Up category,
  account — a purchase Up covered from a saver matching as the saver,
  `transactions.covered_from_account_id` — amount, and message/note text, versioned in `spend_rule_version` so
  an edit, reorder, or retirement applies from now and a backdate from a chosen
  day), then each manual Needs/Wants/Discretionary/Temporary item's implicit rule from its
  own details (`item_spend_rules`: payee contains its name, amount within 10%,
  on its funding account if set; computed live within its lifespan, never
  stored; the longest name, then the closest amount, then the lowest id wins;
  reason `item_details`, "Matches the item’s details", listed read-only atop
  the item's rules sheet), then an unconfirmed suggestion, then the default (a member's own
  account → their allowance, or in a household with one member the item it
  became, for spend posted before anyone else joined; else the default item in force on the posting day,
  `household_default_budget_line`, else Not budgeted). `spend_resolution` computes this live (pure over the transaction
  and the rule versions, so a settled or re-noted transaction re-resolves for
  free), `actual_spend_by_target` sums it per target with pending apart, and
  `preview_spend_rule` shows what a backdated change would move. Pending always
  counts there. An allowance rule or choice is its member's alone, reading to a
  co-member as that member's allowance with nothing named; see
  [`docs/up-ledger-sync.md`](docs/up-ledger-sync.md#3-reconcile-actual-spend-vs-budget).
  Every item has a lifespan, `budget_line.starts_on` (default today, backdated
  or future) to the optional `retired_on`: today's plan, the buffer,
  goal funding, Siri and the calendar feed count only the items active today, pay
  splits (Siri's included) those active on the next payday (`nextPay`), a
  future item shows as "starts <date>", the Spending screen stepped back to
  an earlier period lists and totals the items active in it (each prorated by
  its days there), and spend counts toward an item only
  within its lifespan (choices outside it refused). An item spending has
  counted toward is retired (`retire_budget_line`, never un-retired; retiring
  the default names its successor), not deleted (`budget_line_has_spend`), so
  its history stays. A **Temporary** item is a budget line with a required end
  date, its last active day in the household's timezone (`retired_on` is the day
  after), which stays editable; no other group's end is. Clients that predate the
  group read these lines through the `temporary_item` view, as `budget_line`
  returns them only to a request whose `X-Client-Info` contains
  `temporary-lines` (as `savings_goal` returns Maybuys only to `maybuy-goals`). "Change from a date" (`change_budget_line_from`) retires it
  and starts a replacement carrying its rules, with every field set anew
  (funding account, goal, allowance and link included). See
  [`docs/budget-and-savings.md`](docs/budget-and-savings.md#item-lifespan).
  Each line carries an
  amount on a frequency (weekly through annual, or an arbitrary every-N-weeks or
  every-N-months cadence, exactly as inflows do), normalised to fortnightly and
  annual. A budget
  line's amount can be **derived** rather than typed. A **breakdown** — a
  user-created, name + group itemised list (amount + frequency) — owns one derived
  line via `budget_line.breakdown_id`, which is how medications and any other
  itemised budget are modelled; the `breakdown` table holds only these generic
  (`breakdown_kind = 'generic'`) breakdowns, created and edited in the Breakdowns
  tab. Gift budget lines are a separate standalone roll-up keyed by
  `budget_line.is_gift_line`, derived directly from the gift tables by the reconcile
  pass with no breakdown row (`breakdown_id` null); gifts are managed solely in the
  Gifts tab (`/gifts`) and never appear in Breakdowns.
  Gifts fund each recipient separately: the reconcile derives one budget line per
  household member who has gift budgets (named "Gifts for &lt;member&gt;", keyed by
  `budget_line.gift_recipient_member_id`) plus one line for all external recipients;
  the gift planner stays a single unified screen. Each gift line's budget group is
  independent — set per line and preserved across reconcile (the breakdown's group
  only seeds a brand-new gift line), so "Gifts (others)" can be Discretionary while
  "Gifts for &lt;member&gt;" lines are Wants — whereas a generic breakdown's single
  line takes its group from the breakdown. A "Gifts for &lt;member&gt;" line
  is funded automatically from the **buyer's** — the other partner's — spending
  account (the other member's `type='transaction'` account, never the joint one),
  set by the reconcile each pass and NOT user-configurable (its "Funded from" picker
  is a read-only note; null when Up is unsynced), and its line is removed as soon as
  its budgets are gone. The external ("others") line and every generic derived line
  keep a user-set, editable funding account and route to their own pay split. A gift's agreed budget is shared and keeps feeding those
  derived lines and pay splits, but its purchases and the spent/remaining they
  derive are private from
  the recipient: a `gift_recipient` links to a household member via `member_id`,
  and when it does, RLS on `gift_purchase`
  (`hidden_gift_budget_ids_for_current_member`) hides that member's own-gift
  purchases from them and blocks them logging one, while the Gifts screen shows
  them only the budgeted amount. The recipient may still edit that shared agreed
  amount (RLS on `gift_budget` permits it and the Gifts screen offers the edit
  control), since the budget is jointly planned; only the spend stays hidden — the
  buyer (any other member) sees everything.
  A purchase is either hand-entered or linked from a synced Up card transaction:
  the Gifts tab's "From your card" inbox offers each unclaimed `gifts-and-charity`
  transaction (see Ingestion) to link against a gift budget — picked as a recipient
  and then one of that recipient's occasions, two dependent selects that name the
  one budget for the pair — the ad hoc buffer, or nothing yet, or split across
  several; the
  purchase takes the transaction's amount and its local payment date, with only the
  description editable — or to set aside as "not a gift"
  (`gift_transaction_dismissal`), Up's category covering charity too. The inbox
  respects the spend privacy above from both directions: the pickers omit
  gifts for the signed-in member (and the recipient itself where their every gift is
  one), whose purchases RLS refuses anyway, and the
  `transactions` policies withhold both a transaction outside the member's
  balance-visible accounts (`visible_balance_account_ids()`, so a gift bought on
  the buyer's own spending account is invisible to the recipient) and one already
  claimed as a gift for them (`hidden_gift_transaction_ids_for_current_member()`,
  so a joint-account gift is a candidate for both partners until one claims it and
  is withheld from the recipient thereafter). No account choice is needed to keep
  a surprise intact.
  Both household members are permanent recipients: each member's recipient is
  auto-created with the member (an insert trigger), removed with them (an
  `on delete cascade` FK), limited to one per member (a partial unique index),
  and non-editable (an update guard), so adding a recipient is for external
  people only.
  The household also plans a single household-wide **ad hoc gifts** buffer
  (`gift_discretionary_budget`, one row per household, created lazily on first
  edit) for gift spend nobody itemised against a recipient or an occasion in
  advance; its planned amount folds into the existing external ("Gifts
  (others)") derived line rather than minting a line of its own. A
  `gift_purchase` counts against a `gift_budget` or the household's
  discretionary buffer, never both, or neither while it is unassigned
  (`gift_budget_id` and `gift_discretionary_budget_id` are each nullable, never
  both set). An ad hoc purchase may optionally tag a `gift_recipient`
  (`recipient_id`) for record-keeping only: the tag carries no budget of its
  own, so it is set only alongside `gift_discretionary_budget_id`, never on a
  budget-linked purchase, whose recipient is already `gift_budget.recipient_id`.
  The same purchase privacy applies to the tag as to a budget-linked purchase's
  recipient: RLS on `gift_purchase` branches on which kind of purchase a row is
  — a budget-linked purchase keeps the existing
  `hidden_gift_budget_ids_for_current_member()` check, while an ad hoc purchase
  is hidden only when its `recipient_id` links, via
  `hidden_gift_recipient_ids_for_current_member()` (mirroring the budget
  helper), to the current member — so a purchase tagged to a member's own
  linked recipient is hidden from that member and cannot be logged by them,
  exactly as a budget-linked purchase for their own gift is, while an untagged
  purchase, or one tagged to the other member or an external recipient, is
  visible to both. The Gifts screen's "Ad hoc gifts" card is always visible,
  outside the occasion/person grouping, with its own editable budgeted amount
  and purchase list, each purchase's optional recipient picker sourced from the
  household's existing recipients (members and external) rather than free text.
  One card payment can cover several gifts: purchases sharing a `transaction_id`
  are the **portions of a split payment**, each counting against its own gift
  budget, the ad hoc buffer, or nothing yet (unassigned), so each budget counts
  only its own portion. The portions add up to the transaction
  (`gift_purchase_transaction_total`, a deferred constraint trigger raising
  `gift_split_mismatch`), `split_gift_purchase` replaces a purchase's split (a
  hand-entered purchase splits into independent purchases summing to it), and
  `up-sync` re-prices a settling payment's portions in proportion. A linked
  payment is claimed in full and leaves the inbox; any part not yet for a gift
  is an unassigned portion, surfaced by the Unassigned purchases card and its
  notification. Privacy holds per portion: a member never reads their own
  portion nor the payment behind it (`hidden_gift_transaction_ids_for_current_member()`
  covers a gift-budget portion for them and an ad hoc one tagged to them), while
  its other portions stay visible. The Gifts screen, native and PWA, links a
  payment as a split and splits any purchase from its row, and the MCP server's
  `split_gift_purchase` does the same.
  Every household member has one permanent **spending allowance**
  (`member_allowance`, exactly one row per member: an amount on a frequency
  including `interval_count`, and an optional `destination_account_id`) — a
  discretionary envelope for that person, zero until set. It is created with the
  member (an `after insert` trigger on `members`; a migration backfills existing
  members) and removed only with them: `authenticated` cannot insert or delete
  and may update only the amount, cadence, and funding account, a `before delete`
  trigger refuses a delete while the member exists, its member is fixed, and its
  household is always its member's (it moves only when the member leaves). The Budget tab offers edit only. Money stays pooled: the allowance is a budgeting
  envelope in the Discretionary group, not an account or a permission, and any
  member sets any allowance's amount, cadence, and funding account. A manual Discretionary line may
  be **drawn from** a member's allowance (`budget_line.allowance_member_id`, a
  composite FK to `member_allowance (member_id, household_id)`, `on delete set
  null` so removing a member releases their allowance's lines to ordinary Discretionary
  items; `budget_line_allowance_drawn` bars any other group, a derived line, and a
  line with a destination of its own). A drawn line is one person's expense paid
  out of the allowance, so `@nest/plan`'s `summarise` counts it AGAINST the
  allowance and not on top: the Discretionary group holds the undrawn lines plus
  each allowance. **An allowance can never be overdrawn**: the
  `prevent_allowance_overdraw` triggers refuse, with the fixed `allowance_overdrawn`
  check violation, saving a drawn line (insert, update, or via
  `commit_planning_changes`) or lowering an allowance (amount, frequency, or
  interval) when the annualised drawn total (`reconcile_annual_cents`) would exceed
  the allowance's annual amount; a zero allowance admits nothing, and a change that
  keeps a line on its allowance without raising its annual amount is always
  allowed. The guards are SECURITY DEFINER so a co-member lowering an allowance is
  held to lines they cannot read, and the refusal names no amount. The PWA and
  the native app pre-validate against what is left and show fixed copy on a refusal.
  `BudgetSummary.allowances` reports each member's allowance, drawn, and remaining,
  and the Budget tab shows the signed-in
  member's own allowance with a progress bar, and their
  drawn items in a "Your allowance" section. **The drawn items are private to the
  member whose allowance they are drawn from**: the `budget_line` RLS policy gates
  a line with `allowance_member_id` to `current_member_ids()` on read and write
  alike, so a co-member sees only the allowance's amount and cadence — not its
  items, drawn total, or remaining — and cannot draw a line from
  another's allowance. Household totals count each allowance at its own amount,
  which its drawn lines never exceed, so nothing about the drawn lines is shared.
  `service_role` edge functions read every line, except `budget-line`, which filters
  out a co-member's allowance lines. Pay splits route the allowance as one line
  (`allowance:<member id>`) for its amount through its own funding account;
  drawn lines contribute nothing themselves, so they are covered by the
  allowance's line and never added on top, and the Splits tab lists the
  allowance, not its items. The Summary's cash-flow drill-down likewise shows the
  allowance in place of its drawn lines. Planning mode does not sandbox
  allowances (only inflows, budget lines, and goals), though a sandboxed line can
  carry `allowance_member_id`; it only ever holds the member's own allowance
  lines, so `commit_planning_changes` (an invoker function under the same policy)
  never touches a co-member's hidden ones. The household-buffer loader reads `member_allowance`
  (`service_role` `select`), as do the MCP buffer and the `@nest/household`
  bundle (`memberAllowances`).
  **A household with one member has no allowance**; it budgets with plain items.
  `convert_sole_member_allowance` (SECURITY DEFINER, no client grant; run for
  every such household by its migration and by `leave_household` for both
  households) makes the lines drawn from it ordinary (live ones funded from the
  allowance's account), turns the undrawn annual remainder into a manual
  Discretionary item named `<name>’s allowance` on its cadence and funding
  account from the household's first day of spend (none when nothing is left),
  moves rules and choices aimed at the allowance to that item (else Not
  budgeted), zeroes the allowance, and records the item
  (`member_allowance.remainder_budget_line_id`), which then catches uncaught
  spend on the member's own accounts posted before anyone else joined. While the
  household has one member, the database refuses drawing a line from, setting
  above zero, or aiming a rule or choice at an allowance (`allowance_sole_member`
  triggers and `assert_spend_target`), `@nest/plan`'s `budgetedAllowances`
  leaves the allowance out of the Summary, pay splits and cash flow, the native
  app hides every allowance surface, and the MCP allowance tools refuse with the
  same code. A second member joining converts nothing back: both allowances are
  zero and the converted items stay plain shared items.
  A line can carry an optional `management_url` — the page for managing or
  cancelling the subscription it pays for. The budget line form accepts a bare
  domain (stored as `https://…`) and rejects other schemes, a CHECK holds the
  stored value to a trimmed http(s) URL, and the row shows a "Manage <name>
  subscription" icon link opening it in a new tab with `rel="noopener noreferrer"`.
  A manual line can be **priced in another currency** (US$27.50 monthly):
  `budget_line.foreign_currency` and `foreign_amount_cents` (hundredths of a unit
  for every currency) hold the price as charged, and the
  `budget_line_price_foreign` trigger converts it into `amount_cents`, the AUD
  figure every reader (buffer, pay splits, spend rules, allowances) uses, at the
  latest rate in `exchange_rate`. Typing a different AUD amount with the foreign
  price unchanged makes the line AUD. The `exchange-rate-sync` edge function,
  run every six hours by `pg_cron`, fetches the ECB's daily rates from
  Frankfurter and calls `apply_exchange_rates`, which stores them and reprices
  every live foreign line (one its allowance cannot cover keeps its last
  figure). The native and PWA budget line forms take a Currency before the
  Amount and note the AUD figure and the rate's day; a foreign line's row shows
  its price as charged, and an update of one omits `amount_cents`.
  A line can also be **routed** to the account that funds it via
  `budget_line.destination_account_id` (Savings/Investments route through their
  goal's linked saver instead); the Pay splits tab sums each account's routed lines
  into a recommended Up pay split for the next pay on the pay cycle. The household designates the single
  spending account its pay lands in (`households.pay_account_id`, set via the
  `set_household_pay_account` RPC); pay stays there and every other routed account
  — the other spending accounts and the savers — becomes a recommended split. Up
  exposes no pay-split API, so the household types the split into Up by hand and
  **confirms** the amount it set, with the pay cycle it is for, into the `pay_split` table; the Pay splits tab flags
  when the recommendation later drifts from the confirmed amount and offers a
  Confirm to re-record it.
  Savings goals are ordered into one list. A goal with a linked
  Savings/Investments budget line is **active** and funds now; a goal with none is
  **queued** — below its target it renders in an "Upcoming" section, drag-ordered by
  `savings_goal.queue_position` (a client-managed sort key, blank last, rewritten
  `0..n` on reorder, not unique-enforced), and the app projects when it will start
  and finish from a **growing freed pool**: as each active goal completes its
  fortnightly contribution joins the pool, and the queued goals waterfall it in
  order — the first incomplete goal draws the whole pool, or its
  `planned_contribution_cents` cap, and the remainder cascades to the next. The
  math is pure, in `@nest/plan`'s `projectGoalQueue` (shared with the net-worth
  projection, which funds queued goals sequentially rather than in parallel).
  Queued goals derive no budget line and no pay split — nothing is auto-created
  or retargeted when an active goal completes; the household reallocates its
  budget lines by hand and a goal moves between the two sections on its own as
  its linked lines change. A queued goal at or over its target sits in a
  **Reached** section below Upcoming, collapsed and out of the drag order,
  derived from its balance: below target again, it returns to its place in the
  queue, which a reorder keeps. A reached goal a line still funds, and a Maybuy,
  stay with the active goals. MCP reports these goals as `reached`.
  **Up manages the goals of its savers**: `up-sync` keeps one goal per Up saver
  with a target and per Maybuy (`savings_goal.managed_by = 'up'`), its name,
  target, date, balance and saver link following Up. In Nest they are read-only,
  shown as "Managed in Up" with an Open Up link, and the goal cannot be deleted;
  a database guard (`savings_goal_managed`) holds every client write to that,
  planning mode and the MCP included. Members keep its planning settings: the
  budget lines funding it, its queue place, its planned contribution and its
  modelled rate. A goal already linked to such a saver becomes Up's, keeping
  those settings. It goes when the saver loses its target or closes, and is
  handed back as an ordinary goal when the member disconnects Up. A goal on an
  individual saver carries its owner (`owner_member_id`) and only they see it,
  as only they see the saver. A **Maybuy**'s goal is always active, dated to its last
  instalment, and funded only by the Temporary line a trigger keeps for its instalments
  (`budget_line.managed_by`, `keep_maybuy_line`): read-only everywhere
  (`budget_line_managed`), out of pay splits and spend targets, and named "Maybuy
  instalments" when the Maybuy is one member's. See
  [`docs/up-ledger-sync.md`](docs/up-ledger-sync.md#savers-with-targets) and
  [`docs/budget-and-savings.md`](docs/budget-and-savings.md#maybuys).
- Wishlist: the household keeps a list of aspirational purchases on its own
  Wishlist tab (`/wishlist`, the `wishlist_item` table) — a name, a positive
  `amount_cents` rough cost, an optional `member_id` tag naming whose wish it is,
  and an optional `note`. The `member_id` tag is a DISPLAY and reporting label
  only — money stays pooled, the tag creates no allowance, and it feeds
  nothing downstream (`on delete set null` if the member goes). A wishlist item
  carries no cadence, funds nothing, and is absent from the fortnightly buffer,
  the tax estimate, and pay splits. Two per-item promote actions, in each row's overflow menu, open a target
  tab's add form prefilled and leave the wishlist row in place (no "promoted"
  state): "Make a savings goal" seeds a `savings_goal` with the item's name and
  `target_amount_cents` and no date; "Add to budget" seeds a `budget_line` with
  the name and amount, group defaulting to Discretionary and the frequency left
  for the household (a wishlist amount is a lump sum). Household-wide RLS, exactly
  as `savings_goal` / `budget_line`.
- Ingestion: members bank with Up. The account-balance slice is built and
  deployed — members connect an Up personal-access token (held in Vault), and
  `up-sync` polls every Up account (savers and spending alike) into `accounts`
  and `account_balance` via the `upsert_accounts` RPC (identity and balance in
  one transaction, shared with `redbark-sync`), so a goal linked to a saver tracks its real balance and every account the
  member can see — plus any member's spending account by name via
  `account_directory` — is available as a budget-line funding destination (a
  co-member's savers stay private). Each saver with a target keeps a goal of its
  own (`GET /savers`, `sync_up_goals`; see Savings goals above). Deduped on (household_id,
  source, external_id): a joint account shared between members collapses to one
  shared row (`owner_member_id` null), and holders in separate households each get
  their own copy, counted in full with its own notes, reviews and spend targets, while individual accounts are attributed
  to their owner; an individual spending account's name is stored prefixed with
  the owner's name in possessive form (e.g. "Alex's Spending") to disambiguate
  the household's two spending accounts. Transaction ingestion covers every Up
  category: the same poll lands every transaction on each member's Up accounts in
  `transactions` via the `sync_up_transactions` RPC (Up's category in
  `external_category` and its parent in `external_parent_category`, the
  household's own `category_id` null; a transfer between the owner's accounts as
  `kind = 'transfer'`; Up's automatic transfers — round-ups, covers, forwards,
  scheduled auto transfers — never landed, as they are not transactions in Nest,
  though a cover's spending-side row is recorded in `up_cover` and paired with
  the purchase it covered (`record_up_covers` / `resolve_up_covers`), shown as
  "Covered from <saver>" on the native Transactions and review screens; Up's message, note, transaction type, deep link,
  categorisability and performing customer in their own columns). Each member's
  own Up webhook (`up-webhook?m=<member_id>`, registered idempotently under Up's
  10-per-user cap by `up-connect`, or by `up-sync` for a connected member without
  one, and deleted by `up-disconnect`; its HMAC secret in Vault, its id in
  `up_webhook`) lands a created or settled transaction within seconds through
  the same RPC and deletes a deleted one, the poll being the backstop. Every row
  is dated by when the payment was made (`posted_at` is Up's `createdAt`), never
  by its settlement. Each account resumes 24 hours behind the newest transaction
  the poll has read there (`accounts.ledger_read_through`), an account with
  none, or with `ledger_resync_pending`, backfilling from the member's history start:
  "How far back do you want to sync?", asked when connecting Up (Don't go back,
  This month, Last 3 months, This financial year, Last financial year, All time),
  fixed as `members.up_history_start` (null ⇒ the start of the prior financial
  year), a joint account taking the earliest among its household's connected
  members. A long history is read oldest first in 90-day windows across as many
  runs as it needs; reconnecting with an earlier start fills in the older
  history. `notes`,
  `reviewed_at`, `reviewed_by_member_id` and the wrong-category flag
  (`category_flagged_wrong_at`, `category_flagged_wrong_by_member_id`) are the
  household's own and the sync never sets them: a member annotates and confirms
  a transaction through `review_transaction` and flags its Up category wrong
  through `flag_transaction_category`, with `answer_backfill_review` the only
  client write paths to `transactions` (members hold no table `update` grant, so synced amounts and
  ids are out of their reach), and a joint-account transaction's note, review
  and flag are shared with both partners, the last write winning. A flagged
  transaction stays unreviewed, marked "Wrong category" on the review and
  Transactions screens, until its Up category changes (a trigger clears the
  flag, whichever path writes the category) or it is marked reviewed. Because Up raises no event when a
  transaction is recategorised — which is how most gift spend gets categorised —
  each run also rescans the `gifts-and-charity` category over a 365-day trailing
  window: a stored gift row Up no longer lists there is re-read and refreshed in
  place with its new category, and one Up no longer has is deleted unless a
  purchase links it. A gift purchase can be linked to real card spend
  (`gift_purchase.transaction_id`) or a candidate set aside as not a gift
  (`gift_transaction_dismissal`). The ledger's per-account privacy applies: a
  co-member's transactions on their own spending account stay invisible, and
  joint-account spend is a gift candidate for both partners until it is claimed
  as one partner's gift, at which point it is withheld from them. A member
  recategorises an Up transaction from Nest through `up-categorise`, which
  writes the category back to Up with their own token (only a child category
  from `up_category`, Up's taxonomy that `up-sync` refreshes each run, and never
  a transaction Up marks uncategorisable) and records it on the row at once, so
  a move into gifts reaches the inbox without waiting for a sync. The PWA's
  Transactions screen (`/transactions`, in the Review nav group) lists every
  transaction the member can see, newest first and paged 50 at a time, filtered
  server-side by account, date range, kind, status, and Up category (filters in
  the URL), each row tagged with its owner's name or `Joint` and expanding to
  the review form; see
  [`docs/up-ledger-sync.md`](docs/up-ledger-sync.md#transactions-list-transactions).
  The review screen (`/transactions/review`, To review in the nav's Review group, `?id=` focusing one
  transaction) lists a member's unreviewed, categorisable Up transactions (pay,
  interest and transfers arrive reviewed) to
  confirm ("Looks right"), recategorise and annotate ("Save"), or file as a gift
  ("It's a gift", pointing on to Gifts), or turn an outflow into a tax deduction
  ("Create deduction", opening the Deductions form prefilled and linked through
  `deduction.transaction_id`, one deduction per transaction), with "Open in Up"
  on each for what only Up can change, such as a cover. Rows can be selected
  (one by one or all) and marked reviewed or given one category together, the
  category going through `up-categorise`'s batch form; a transaction that fails
  stays unreviewed and is named. Once a synced history has all been read
  (`accounts.ledger_caught_up`), the screen offers to mark the backfilled
  transactions reviewed, all or up to or since a day (`backfill_review_offer`,
  `answer_backfill_review`), asking each member once per backfill; see
  [`docs/up-ledger-sync.md`](docs/up-ledger-sync.md#reviewing-transactions-transactionsreview).
  The native app's Transactions screen (`/transactions`, Review nav group
  beside To review) lists every transaction the member can see, newest first
  by payment date and paged 50 at a time, filtered server-side by account, date
  range, kind, status and Up category, each row naming its owner or `Joint` and
  expanding to the review screen's form; see
  [`docs/native-screens.md`](docs/native-screens.md#transactions).
  The Accounts tab (`/accounts`, Grow group) lists every account the member can
  see, grouped by type with each group's total, each with its owner (a member
  or Joint), source, balance and deleted-at-source and net-worth-exclusion
  badges; it is read-only (see
  [`docs/up-ledger-sync.md`](docs/up-ledger-sync.md#2-ledger-ui-accounts--transactions)).
  Salary credits corroborate payslips' net pay (see Payslips).
  Sources (Up Bank API + Redbark + openfeed + manual entry) are
  source-agnostic. Edge functions (`up-connect` / `up-disconnect` / `up-sync` /
  `up-categorise` / `up-webhook` / `changelog`) live under `supabase/functions/` and auto-deploy to
  prod on merge via `.github/workflows/deploy-functions.yml`, whose deploy step
  retries a bundle that fails because Docker could not start a container. Prod
  running every function in the directory is asserted, not assumed:
  `.github/workflows/check-function-drift.yml` compares the two every six hours,
  and the deploy workflow re-runs the same check straight after its push (see
  [`docs/operations.md`](docs/operations.md#deployment)). Redbark
  (redbark.com) is a second, accounts-and-balances-only ledger source over the
  AU Consumer Data Right (via Fiskil): a member connects a bank through a
  hosted Link Session consent redirect (`redbark-connect` /
  `redbark-connect-complete`, one platform-wide `REDBARK_API_KEY`, and
  `redbark_connection` tracking each connection's individually-owning member,
  since Redbark exposes no ownership field of its own), and `redbark-sync`
  polls each connection's banking-category accounts into the same `accounts` /
  `account_balance` tables Up populates — a Redbark-synced account is a
  selectable budget-line funding destination, pay account, and goal-linked
  saver identically to an Up one. See
  [`docs/redbark-ingestion.md`](docs/redbark-ingestion.md) and
  [`docs/cdr-pay-splitting-goals.md`](docs/cdr-pay-splitting-goals.md). openfeed
  (openfeed.au) is a third, also accounts and balances only over the Consumer Data
  Right, billed to the operator and never the member: one connection per member
  (`openfeed_connection`) covers every bank they share, its accounts always theirs and
  never joint, through an OAuth flow held in edge functions (`openfeed-connect` /
  `openfeed-connect-complete` / `openfeed-disconnect`, `OPENFEED_*` secrets, each
  refresh token in Vault). `openfeed-sync` runs hourly and on demand under a
  per-connection lease, keeps a balance it cannot read, and removes nothing on a
  failed or partial read. When the consent is revoked or the member disconnects,
  openfeed's balances and the accounts the plan does not use are deleted. See
  [`docs/openfeed-ingestion.md`](docs/openfeed-ingestion.md).
- Changelog: an in-app "What's new" tab reads recent user-facing changes from
  GitHub via the `changelog` edge function (a server-held `GITHUB_CHANGELOG_TOKEN`
  fine-grained PAT), showing open PR titles as in-progress and merged-commit
  subjects as implemented, keeping only `feat`/`fix`/`perf` entries. The build's
  commit SHA is stamped into the app (`VITE_COMMIT_SHA` from
  `VERCEL_GIT_COMMIT_SHA`) and sent to the function, which splits the raw commit
  list at that commit: that commit and older are implemented (so a stale/cached
  PWA never shows entries newer than the build it is running), and the commits
  newer than it are returned as an "Update available" list with a Reload-to-update
  button that force-updates the PWA to the latest deployed version.
  The native apps send their build's commit (`GitCommitSHA` in the
  Info.plist) and distribution channel; "Update available" then lists only what the
  newest published build adds (the `testflight` git tag, or the Homebrew cask's
  version), with a TestFlight link or the `brew upgrade` command. A lime dot
  (labelled "Update available") sits on the nav's "What's new" icon while the
  `available` list holds a `feat` change; fixes, other types, implemented and
  in-progress entries raise none, and the dot clears once the app reloads into the
  update. The native shell's What's new button carries the same dot by the same rule,
  checked once signed in and on each return to the foreground. The screen it opens leads with the Reload-to-update prompt. A failed or empty changelog raises none; the query is cached for ten
  minutes.
  Entries are compact list rows (type emoji, description clamped to two lines,
  date; in progress rows have none). Status comes from the section heading, not
  a per-row pill. A row expands
  only to show a clamped description in full; one that already fits has no
  chevron and does not toggle. Commit SHAs and pull-request links are never
  shown (members have no use for them).
- Push notifications: alerts reach the installed PWA over Web Push (RFC 8291
  payload encryption, RFC 8292 VAPID auth) and the native iOS app over APNs — no
  push vendor. A member opts in **per device**: a PWA's subscription (endpoint
  plus its two keys) lands in `push_subscription`, upserted on the globally
  unique `endpoint` so a re-subscribe refreshes the row; the native app, once the
  member allows notifications, registers its APNs device token in `apns_device`
  (unique `token`, plus a `sandbox`/`production` `environment`) through
  `register_apns_device`, which reassigns a token to the caller when the install
  changes hands, and deletes it on sign-out. Those tables, and
  `notification_preference` (a member's on/off choice per trigger, absent ⇒ on
  except for the opt-in `transaction_review`, and their low-balance threshold),
  are the exceptions to the shared-household rule — an endpoint or token is a
  bearer capability to make someone's phone buzz, so RLS scopes all four commands
  to the owning member (`current_member_ids()`), a co-member can neither read nor
  delete nor reassign it, and `service_role` holds only `select`/`delete` on
  `push_subscription` and `apns_device` and `select` on `notification_preference`.
  The VAPID keypair and its `mailto:` subject live in Vault, read only through the
  service-role-only `vapid_keys()` RPC and set by hand; the APNs auth key (`.p8`),
  its key id, the team id and the bundle id are likewise read only through
  `apns_keys()`. `_shared/apns.ts` signs an ES256 provider token (reused for 50
  minutes) and POSTs `{ aps: { alert, sound, category? }, url, transactionId? }` to the token's own APNs host,
  pruning only on a `410` or a `400 BadDeviceToken`. Either channel may be
  unconfigured: its devices are skipped, and only when neither is does
  `notify-eval` answer `503`. `push-key` serves the public VAPID key so rotating
  the pair needs no rebuild, and `push-test` sends a verification notification to
  the caller's own devices of both kinds, pruning a row only on a dead-device
  response and reporting `{ devices, sent, pruned, failed }`. The payload is
  `{ title, body, url }`, the URL being where `notificationclick` navigates and
  the native screen a tapped notification opens in the app (an in-app path
  naming a `Route`, with any context that screen takes, such as a promote draft
  for Goals or Budget or the `id` of the transaction to review; the app ignores
  anything else); a gift-candidate payload also carries a `native` action
  (category and transaction id, sent to APNs only) whose notification actions
  open Gifts or set the candidate aside; a transaction-review payload carries one
  too, whose Looks right action marks it reviewed, whose Wrong category action
  flags its category wrong, and whose expanded view shows its current
  category; a payee with other categories in its history also has it carry
  `suggestedCategories`, each an action that sets that category and marks the
  transaction reviewed. The native app's web view reports its device as on
  in the Notifications settings (status `native`, gated on
  `__NEST_NATIVE_SHELL__`), with no web opt-in; the native Notifications screen
  shows the same state, reads and upserts `notification_preference` on
  `member_id,trigger`, and sends the test through `push-test`. **Deciding when to notify** is
  the `notify-eval` edge function: a daily `pg_cron` POST evaluates
  today's-data triggers per household with the pure `@nest/plan` / `@nest/tax`
  engines — the fortnightly buffer going negative
  (`summarise().afterSaving` < 0; the shortfall stated for the pay cycle), a budget line starting or
  stopping between the last pay and the next changing an account's pay split
  (`pay_split_change`, `notify-eval/paySplitChange.ts`; skips accounts confirmed at
  the new amount, each member told only of accounts they see), a dated goal's `projectGoal()` ETA past its
  `target_date`, a Temporary budget line within 14 days of its last active day,
  within 14 days of 30 June, a `gift_purchase` from the last 7 days that
  counts against no gift budget or discretionary buffer, and a `transactions`
  row that entered `external_category = 'gifts-and-charity'` in the last 7
  days (`external_category_since`) and was posted within the last 365, that no
  `gift_purchase` links and no
  `gift_transaction_dismissal` sets aside, and a member whose `up-sync` token
  read was rejected (`members.up_sync_failed_at` set) — and pushes to each
  member with a device (Web Push or APNs) who has left that trigger on and
  has no matching `notification_log` row in the dedupe window
  (`notification_log` being a `service_role`-only ledger: buffer re-sends
  after 14 days, the rest fire once per payday's dated changes / goal target / item / financial year /
  purchase / transaction / failure). The gift-candidate trigger alone is
  member-scoped rather than household-wide: a candidate's account may be
  individually owned, so it notifies only the member who can see it
  (`accounts.owner_member_id`; a joint account notifies both), unlike an
  unassigned gift purchase, which carries no recipient tag and so is
  visible, and notified, household-wide.
  A log row is written only once a device took the push (on any channel), so a
  transient failure retries next day. The delivery loop (devices, preferences,
  dedupe, log, prune) is `_shared/notify.ts`, wired by `_shared/notifyClient.ts`,
  and shared with ingestion: **`transaction_review`** is sent by `up-sync` and
  `up-webhook` for each Up transaction `sync_up_transactions` newly inserts that
  is categorisable (pending included; transfers excluded),
  unreviewed, not linked by a gift purchase, and dated by Up within 48 hours of
  that first sight (so a backfill never is), with `notify-eval` re-evaluating
  the last 2 days as its backstop and the transaction id as the dedupe key. It
  notifies an individual account's owner, or only a joint account's purchaser
  so a gift never pings its recipient: Up names the purchaser by handle
  (`performing_customer_name`, `$alex`), matched to the one member whose own
  individual accounts carry it (`up_customer_handles`), falling back to a whole
  or first name for a member with no handle; without exactly one match nobody
  is notified and the skip is logged. The push reads `<merchant> · <amount>` /
  `<Up category> — right category?` and opens `/transactions/review?id=<id>`.
  When the payee's past transactions hold other categories it reads `Fuel — or
  Takeaway or Groceries?`, suggesting up to three, most used first
  (`_shared/categorySuggestions.ts`).
  Each member turns a trigger on or off with a per-trigger toggle on
  the Notifications settings page, shown once a device is on
  (`useNotificationPreferences`); an absent `notification_preference` row means
  the trigger is on, so a member who never opens the settings gets everything —
  except `transaction_review`, which is opt-in (absent ⇒ off, no member enrolled
  by default) and whose one toggle also shows the Summary's "N to review" card,
  in the PWA and native app alike (the member's visible Up transactions
  awaiting review) linking to the review screen.
  **`account_balance_low`** (`_shared/lowBalance.ts`) warns when an Up spending
  account's balance is below the member's own threshold
  (`notification_preference.threshold_cents`, absent ⇒ $100, set beneath its
  toggle): `up-webhook` refreshes the account's balance from Up and checks it for
  each newly inserted transaction, and `up-sync` checks every spending account
  after its poll as the backstop. An individual account notifies its owner, a
  joint one every member. It fires once per fall: the dedupe key is the account
  id, and the log row is deleted once the balance is back at the threshold.
  Deposit-landed and bill-due triggers need ingestion and are out of scope;
  per-member, per-timezone scheduling is a follow-up.
- EOFY sharing: a household gives a tax agent read-only access to its EOFY
  summary (estimate, withholding position, deductions with their receipt, super,
  HELP debt, payslip documents) via a scoped, time-limited bearer link — never
  by inviting them as a member and never a raw export. `share_grant` holds at
  most one live share per household (`household_id` is its primary key), a
  7-day expiry, and `token_hash` — never the plaintext token, which
  `create_share_grant` returns once and nothing stores — minted/replaced and
  revoked only through SECURITY DEFINER RPCs; `authenticated` gets a
  column-level grant that withholds `token_hash` even from the household
  itself. Three edge functions do the work: `share-create` (JWT-verified)
  mints the grant as the caller and emails the link via Resend when
  `resend_api_key` is set (minting either way, so an email failure never
  costs the household its link); `eofy-share` and `eofy-share-file`
  (`verify_jwt = false`, matching `up-webhook`) resolve the bearer token
  against `share_grant` with a service-role client — an anonymous holder has
  no `auth.uid()` for any table's own RLS to match — and serve the same rows
  the EOFY tab loads, and a 5-minute signed Storage URL per receipt/payslip
  document scoped by its own database check (the file access boundary here,
  not Storage RLS). The shared view is `EofyScreen.tsx` itself, fed by
  `EofyShareSection.tsx` at `/share/eofy/:token` (matched ahead of the
  session gate in `App.tsx`, so a tax agent never touches
  `supabase.auth.getSession()`) composing `eofy-share`'s rows through the
  same `estimateHouseholdTaxFromRows`/`superCapSummaryFromRows`/
  `helpPayoffByMember` pure functions `EofySection.tsx` uses, so the two
  views agree by construction rather than by a second implementation kept in
  sync — including `members[].date_of_birth`, which prices a one-off
  termination payment's tax-free amount and would otherwise silently
  mis-tax a redundancy near preservation age on the shared view alone.
  `EofyShareControl.tsx` on the EOFY tab shows the freshly minted link once
  — the household's own app never stores it either, so it cannot be
  recovered on a later visit — alongside Revoke. See
  [`docs/eofy-sharing.md`](docs/eofy-sharing.md).

## Conventions

- CI, local development and production all run Node 26 (`.nvmrc`, `engines`
  `26.x`, `@types/node` `^26`), Vercel's newest supported runtime. Each Vercel
  project's Root Directory (`apps/pwa`, `packages/mcp`) declares its own
  `engines.node`, which sets its Node version over the project setting.
- CI, local development and production all build the native apps with Xcode 27.2
  (`.xcode-version`; `ci.yml`'s `xcode-27` runner and `DEVELOPER_DIR`; bump
  together), as platform's TestFlight and release workflows do.
- The native apps require iOS 27 and macOS 27 (`options.deploymentTarget` in
  `apps/ios/project.yml`; no target overrides it).
- All planning happens in Linear, under the Nest project
  (`willsawyerrrr-dev` / WSD team). Do not produce ad-hoc chat plans or
  planning documents outside Linear — capture scope, decisions, and
  breakdown as Linear issues/documents on the Nest project instead.
- Every piece of implementation work traces to a Linear issue. Before
  starting, there is an issue for it (create one if not); the branch name
  carries the issue key (`willsawyerrrr/wsd-<n>-<slug>`, Linear's own
  format) so the PR links automatically, and the PR body names the issue.
- The work drives the issue's lifecycle: move it to **In Progress** when a
  branch is cut, **In Review** when the PR opens (attach the PR to the
  issue), and let the merge move it to **Done**. Never leave a merged PR's
  issue sitting in Backlog/Todo, or an unmerged issue marked Done.
- Anything found along the way that is not part of the current issue —
  a deferred slice, a follow-up, a bug, a polish pass on already-merged
  work — gets its own new Linear issue (related to the originating one),
  not just a note in a PR description. One issue per shippable change.
- Edge functions never pass a third-party API's response (body, message,
  request id, URL) through to the client. A failed upstream call returns our own
  stable `code` plus fixed copy, the upstream detail is logged server-side
  (`log.error` from `_shared/telemetry.ts`, no secrets), and the PWA renders its
  own copy per `code`.
  Redbark does this via `_shared/redbarkFailure.ts` and openfeed via
  `_shared/openfeedFailure.ts`.
- Money is stored as integer minor units (cents); never floats.
- Integer-cent numeric literals are grouped to read as dollars: a trailing `_NN`
  for the cents, then `_NNN` groups for the dollars (e.g. `18_200_00` = $18,200.00).
- Financial year = AU FY (1 Jul – 30 Jun), labelled by the ending year.
- Tax rates/thresholds live in versioned config, never hardcoded in logic.
- The in-app "What's new" changelog is sourced from merged-commit subjects on
  `main` (squash-merge uses the PR title) and from open PR titles, and surfaces
  only `feat`, `fix`, and `perf` entries — hiding `chore`, `docs`, `ci`, `test`,
  and `refactor`.
- Because the changelog shows only the description (the type becomes an emoji and
  the scope is hidden), write each PR title's description so it reads as a clear,
  self-contained sentence that makes sense without the scope — e.g. prefer
  `feat(splits): Sort pay-split rows by title or amount` over
  `feat(splits): Add sorting`, whose description ("Add sorting") is meaningless
  once the `splits` scope is dropped.
- The four Linux jobs (`check`, `test`, `rls`, `functions`) must stay fast —
  each targets well under a minute. If one regresses noticeably, diagnosing and
  reducing its time takes priority over other work. `build-ios` /
  `build-macos` (`xcode-27` runners, gated to PRs touching `apps/ios/**`) are the
  exception: an Xcode build and test run is inherently several minutes, and
  there is no fixed time budget for them. All six, plus the `grafana` Terraform
  job (see [`docs/operations.md`](docs/operations.md#grafana-dashboards-and-alerts)),
  are aggregated by a `ci-status` job that is the single required `CI Status` check, so overall
  wall-clock is the slowest single job, not the sum; the job/coverage/shard
  specifics are canonical in [`docs/architecture.md`](docs/architecture.md#ci).
  Steps WITHIN a job stay sequential: on a single 2-vCPU runner, running
  CPU-bound steps concurrently only causes contention and inflates each one
  without improving wall-clock time. Splitting into separate jobs avoids that
  by giving each its own runner.
