# Data model

Relational, stack-agnostic. Amounts are integer minor units (cents), stored in
`bigint` columns. Financial years are AU FYs (1 Jul – 30 Jun), labelled by their
ending year. Row-Level Security is the isolation boundary: every table is scoped
to a `household_id`, and a member sees or changes only rows in a household they
belong to. Several tables narrow that further: `accounts` limits which account
identities a member reads, `account_balance` and `transactions` add per-account
balance privacy (a co-member's balances and spend are not visible),
`gift_purchase` withholds the spend on gifts meant for the caller, `budget_line`,
`spend_rule`, `spend_rule_version`, and `transaction_allocation` withhold what
is drawn from or sent to a co-member's allowance, and
`push_subscription` and `apns_device` are own-member-only (see the security model in
[`architecture.md`](architecture.md#security)). Cross-household references are
additionally blocked by composite foreign keys on `(id, household_id)`. Every
composite foreign key is `deferrable initially immediate`: each write checks it at
once, except `leave_household`, which defers them to move a member's rows to
another household together and checks them before it returns
(`leave_household.sql` asserts none is left non-deferrable).

Every table carrying an `updated_at` maintains it through a `BEFORE UPDATE`
`set_updated_at` trigger; `deduction_receipt` is the one table without the column
and so without the trigger.

> The planning tables (inflows, budget lines, savings goals)
> are described from the user's perspective in
> [`budget-and-savings.md`](budget-and-savings.md); tax inputs in
> [`tax.md`](tax.md). The `supabase/migrations/` files are authoritative.

## Household & members

- **households** — the shared container for a household's members and data.
  - `id`, `name`, `timezone` (default `Australia/Sydney`), `created_at`,
    `updated_at`. `name` is never blank and at most 100 characters
    (`households_name_valid`); any member renames it with a direct update, which
    the members' update policy limits to their own household. The native
    screens (`FinancialYear.containing(_:in:)`), the web app
    (`useCurrentFinancialYear`), the summary and net-worth engines
    (`financialYearInTimeZone`), the assistant's tools when no year is given
    (`householdFinancialYear`) and the `notify-eval` and `intent-summary` edge
    functions (`loadBudgetSummaryBundle`) pick the current financial year by
    the household's local day, so it turns over at the household's midnight on
    1 July. Its tax rules follow: the shared calculations take the year's config
    (`taxConfigFor`) or the household's timezone as an argument, never the
    clock's UTC year, and the HELP payoff projection starts from the
    household's current year. The public EOFY share (`eofy-share`) returns the
    household's `timeZone` for that projection.
  - `invite_code` (nullable, unique) and `invite_code_expires_at` (nullable) —
    a single-use, opt-in code a new member redeems to join. Both are null unless a
    member has generated one; it expires after 7 days and is consumed on join.
  - `pay_account_id` (nullable) — the single spending account the household's pay
    lands in, the source for the Pay splits tab. A composite FK `(pay_account_id, id)
    → accounts (id, household_id)` keeps it within the household, and
    `on delete set null (pay_account_id)` names the column so deleting the account
    clears the designation alone and leaves the household row standing — a
    columnless set-null on this FK would also target the `households.id` half of
    the reference. Written only through the `set_household_pay_account` RPC (see
    RPCs), not a broad households update.
- **household_default_budget_line** — the household's **default item** over
  time: the budget line spend counts toward when no member choice, rule, item's
  details, or suggestion places it and it is not from a member's own account (see
  [Spend allocation](#spend-allocation)).
  - `household_id`, `valid_from` (a local date; together the primary key),
    `budget_line_id` (nullable: Not budgeted), `created_at`. A row is in force
    from `valid_from` until the next row's; before the first row there is no
    default. Composite FK `(budget_line_id, household_id) → budget_line`,
    `on delete set null (budget_line_id)`. Members read it; it is written through
    `set_household_default_budget_line` and `retire_budget_line` /
    `change_budget_line_from`. The 20261125010000 migration seeded each
    household's default from the line it named, from that line's start.
- **household_pay_cycle** — the household's **pay cycle** over time: how often
  its pay arrives and the payday its periods step from.
  - `household_id`, `valid_from` (a local date; together the primary key),
    `cadence` (`frequency`, held to weekly, fortnightly or monthly),
    `payday_anchor` (nullable), `created_at`. A row is in force from
    `valid_from` until the next row's, so past periods keep the cycle that
    applied then. A null anchor takes the earliest payday confirmed on the
    household's recurring salary and wage inflows, else 2020-07-01. An
    `add_pay_cycle` trigger opens every new household on fortnightly from
    1970-01-01. Members read it, as does `service_role` (`select`) for
    the edge functions that state amounts per pay cycle; it is written through
    `set_household_pay_cycle`.
- **members** — a person in a household, linked to an auth user.
  - `id`, `household_id`, `user_id` (→ `auth.users`), `name`, `email`
    (nullable), `date_of_birth` (date, nullable), `up_connected_at` (nullable),
    `up_history_start` (nullable), `backfill_review_answered_at` (nullable),
    `created_at`, `updated_at`.
  - `date_of_birth` is optional and read for the member's age: today, for the
    retirement projection and the net worth projection's retirement horizon (unset
    leaves the member out of both), and at a one-off payment's date, tested against the financial year's preservation age
    to set the concessional rate an employment termination payment is taxed at
    (see [`tax.md`](tax.md)). For the latter, unset reads as below preservation age — the higher
    rate — so a missing date understates the payment, never the tax. Any member
    of the household sets any member's date of birth, through
    `set_member_date_of_birth` (`SECURITY DEFINER`, scoped to the caller's
    households): it is the only client write path, and `name`/`email` stay
    editable on a member's own row only.
  - Unique on `(household_id, user_id)`. All members can manage everything in
    the household; member attribution elsewhere is a tax/reporting tag, not a
    permission.
  - `up_connected_at` records when the member's Up token was last stored (null =
    not connected). It is a non-sensitive status flag readable under the members
    RLS; the token itself lives only in Vault and is never exposed here. The
    token is stored/read/cleared solely by SECURITY DEFINER RPCs granted to
    `service_role` (`store_up_token` / `up_token_for_member` / `clear_up_token`).
    Deleting a member deletes their Up token and webhook secret from Vault
    (`members_clear_vault_secrets`, an `after delete` SECURITY DEFINER trigger).
    It is service-role-write-only: `authenticated` holds column-scoped UPDATE on
    `name`/`email` only, so a client cannot forge its Up connection status.
  - `backfill_review_answered_at` is when the member last answered the offer to
    mark backfilled transactions reviewed, which covers only transactions first
    seen since. Written only by `answer_backfill_review`.
  - `up_history_start` is the instant the member's Up history is synced from,
    fixed when they connect (1970-01-01 for all time) and written only by
    `store_up_token`; null means the start of the prior financial year. See
    [`up-ledger-sync.md`](up-ledger-sync.md#history-start).
  - `service_role` holds the table grants the Up edge functions read under:
    `select` on `members` and `select`/`insert`/`update` on `accounts`, for member
    lookup and for resolving a synced transaction's account. The sync's writes go
    through SECURITY DEFINER RPCs (see RPCs) rather than these grants.

## Inflows

- **inflows** — projected money in, split by taxability, and either recurring on
  a cadence or landing once on a date.
  - `id`, `household_id`, `member_id` (nullable), `name`,
    `type` (`salary` | `wage` | `other` | `reimbursement` | `hobby` | `gift`),
    `taxable` (default true), `attracts_super` (default true), `schedule`
    (nullable), `interval_count` (nullable), `pay_schedule` (nullable),
    `pay_interval_count` (nullable), `arrives_every_pay_period` (default true),
    `amount_cents` (nullable),
    `hourly_rate_cents` (nullable), `hours_per_period` (nullable), `starts_on`
    (date, nullable), `ends_on` (date, nullable), `pay_anchor_date` (date,
    nullable), `paid_on` (date, nullable), `one_off_tax_treatment` (nullable),
    `years_of_service` (int, nullable), `created_at`, `updated_at`.
  - **Recurring or one-off.** A CHECK (`inflows_recurrence`) requires exactly one
    of `schedule` and `paid_on`: a recurring inflow states the cadence its money
    comes on, a one-off states the single date it lands on. Severance, a bonus, or
    a gift from a relative arrives once, and a cadence cannot say that — read as
    `annual`, the money is smeared into the fortnightly buffer, routed through a
    pay split, and measured against a payslip period, so a payment that lands once
    reads as a household permanently ahead and then permanently behind.
  - A one-off carries none of the machinery a cadence needs, held by a CHECK
    (`inflows_one_off_shape`): where `paid_on` is set, `interval_count`,
    `pay_schedule`, `pay_interval_count`, `starts_on`, `ends_on`, and
    `pay_anchor_date` are all null, `arrives_every_pay_period` is true, and
    `type` is not `wage` — an amount paid once has no hours to price.
    `amount_cents` is the whole payment, since the day it lands on is the only
    period it covers. A recurring inflow is unconstrained by the rule.
  - A **taxable** one-off states how it is taxed. `one_off_tax_treatment` is the
    `one_off_tax_treatment` enum — `ordinary` (a bonus, commission, or back-pay:
    assessable in full at marginal rates), `genuine_redundancy`,
    `employment_termination` (a golden handshake or payment in lieu of notice),
    `unused_leave` (annual or long service leave paid out on a redundancy) — and a
    CHECK (`inflows_one_off_tax_treatment`) requires it exactly when `paid_on` is
    set and the inflow is taxable, so a recurring inflow and a non-taxable one-off
    (a gift) carry none. `years_of_service` prices a genuine redundancy's tax-free
    amount (a base limit plus a per-year amount for each completed year); a CHECK
    (`inflows_years_of_service`) requires it present and ≥ 0 under that treatment
    and null under every other. What each treatment concedes, and how the estimate
    models it, is canonical in [`tax.md`](tax.md).
  - `starts_on` / `ends_on` bound when the rate applies; both null means the
    whole year. A CHECK (`inflows_effective_dates`) requires
    `ends_on >= starts_on` where both are set. The tax estimate prorates each
    inflow's annual gross by its active share of the financial year in inclusive
    calendar days, so a mid-year pay rise is modelled as the old rate ending and
    a new dated inflow starting — see
    [`tax.md`](tax.md#effective-dated-income). A one-off sets neither: its
    `paid_on` is both its first day and its last, and it counts in full in the
    financial year that date falls in or not at all.
  - `pay_anchor_date` is a separate fact from `starts_on`: one date the
    household confirms the inflow's money actually lands on, which need not be
    the effective-from date — an inflow effective from 1 July might not
    actually pay until the 11th. It touches calendar placement only: the
    [calendar feed](calendar-feed.md) steps a recurring inflow's cadence
    forward and backward from it, in preference to `starts_on`, in preference
    to a fixed fallback epoch. Annualisation, the tax estimate, and the
    fortnightly budget never read it. Nullable, with no backfill; null on a
    one-off, which has no cadence to anchor.
  - `taxable` inflows feed the per-member tax estimate and require `member_id`;
    non-taxable inflows (reimbursement, hobby income, gift, or other) add to
    available cash and may omit it. For non-taxable inflows `type` is a reporting
    label only — taxability, not type, decides whether an inflow is taxed.
  - `attracts_super` marks the inflow as ordinary time earnings, the base the
    employer super guarantee accrues on. It is false for an allowance paid on
    top of ordinary hours — an on-call or standby payment — which is taxed in
    full but earns no super. It drives the super side only: a non-OTE inflow is
    left out of the annual SG and percent-of-salary bases, and out of a
    payslip's expected employer super via the `payslip_line` rows drawing on it
    (see [`payslips.md`](payslips.md)).
  - `schedule` is the shared `frequency` enum: `weekly`, `fortnightly`,
    `monthly`, `quarterly`, `biannual`, `annual`, `every_n_weeks`,
    `every_n_months`. For `every_n_weeks` and `every_n_months`, `interval_count`
    holds N (≥ 1) — the unit (weeks or months) read from the schedule; it is null
    for every fixed schedule and on a one-off, which has no schedule to
    interpolate — a null `schedule` makes the CHECK's `IN` test null, so it falls
    to the branch requiring the count absent, exactly as `pay_interval_count`
    reads a null `pay_schedule`. Periods-per-year and fortnightly/annual
    normalisation are canonical in
    [`budget-and-savings.md`](budget-and-savings.md#schedules--normalization).
  - **How the amount is expressed and how often it arrives are separate facts.**
    `schedule` is the period `amount_cents` (or `hours_per_period`) covers — the
    frequency the amount is **expressed** in, and the only one annualising reads.
    A salary defined as an annual number is `annual` here however often it is
    paid, held losslessly as the figure the household was quoted.
    `pay_schedule` (with `pay_interval_count`) is the cadence the money
    **arrives** on; null means it arrives on the frequency the amount is
    expressed in, which is every row's default and needs no backfill. So a
    $130,000 salary paid fortnightly is `schedule = 'annual'`,
    `amount_cents = 13_000_000`, `pay_schedule = 'fortnightly'`.
    `pay_interval_count` keeps lockstep with `pay_schedule` exactly as
    `interval_count` does with `schedule` — a CHECK (`inflows_pay_interval_count`)
    requires it present and ≥ 1 for the two interpolated cadences and null
    otherwise, including when `pay_schedule` itself is null.
  - The pay cadence sets **one** thing: the pay cycle a payslip's period is
    measured against — how long one whole turn runs, how many turns a year holds,
    and so whether a period is a whole turn or part of one (see
    [`payslips.md`](payslips.md#how-an-expected-figure-is-scaled)). Everything
    that annualises an amount keeps reading `schedule`, the pay cadence changing
    nothing about it: the FY tax estimate, the effective-date proration of that
    annual figure, the budget's fortnightly/annual normalisation, and the pay
    splits drawn from it. A per-payment figure is **derived, never stored** —
    annual ÷ the pay cadence's periods per year, rounded to the nearest cent — so
    a year of payments may sit a few cents either side of the annual figure, which
    the inflow form names when it does.
  - `arrives_every_pay_period` says whether the money lands on **every** turn of
    that cadence. False for pay arriving in only some of them — on-call paid on the
    fortnightly payrun, but only for the fortnights a shift was worked — which a
    cadence alone cannot express, since any cadence claims the money arrives every
    turn. Like the pay cadence it touches one thing: a payslip period holds no
    expectation for such an inflow, so its earnings-line group reports a null
    expectation and variance on the `occasional` basis, the slip's gross expectation
    goes null rather than counting that group as nil, and the inflow is never the
    slip's cadence anchor. Annualisation and every projection drawn from it are
    unaffected — the flag is about **when** the money lands, not whether it is
    expected — and the household reads such an inflow across the financial year
    instead; see [`payslips.md`](payslips.md#pay-that-lands-in-only-some-periods).
    Like `attracts_super` it is a taxable-inflow concern, only a taxable inflow being
    reconciled against a payslip, and is stored true for a non-taxable one. A
    one-off holds it true and it says nothing there, there being no cadence for it
    to say anything about; a one-off is kept out of a period's expectations by its
    `paid_on` alone.
  - Amount shape by `type`: `wage` carries `hourly_rate_cents` ×
    `hours_per_period` (and null `amount_cents`); every other type carries a
    flat `amount_cents` per period. Either shape may carry a pay cadence: 38
    hours a week at $45 paid fortnightly is `schedule = 'weekly'`,
    `hours_per_period = 38`, `pay_schedule = 'fortnightly'`. A one-off takes the
    flat shape, its `type` never being `wage`.

## Tax inputs

- **tax_profile** — per member, per financial year; drives the tax engine.
  - `id`, `household_id`, `member_id`, `financial_year` (int, ending year),
    `residency` (`resident` | `foreign_resident`),
    `has_private_hospital_cover` (Medicare levy surcharge), `created_at`,
    `updated_at`.
  - Unique on `(member_id, financial_year)`; composite FK on
    `(member_id, household_id)` → `members`. RLS is **household-wide CRUD**: any
    member views and edits every member's profile (and `help_debt`, and the
    member's date of birth via `set_member_date_of_birth`) on the Members & tax
    profiles page. Edits raise no notification and keep no audit trail; an EOFY
    share grant reads the rows read-only through `service_role`.
- **help_debt** — per member; one standing HELP/HECS balance, not
  financial-year-scoped.
  - `id`, `household_id`, `member_id`, `balance_cents` (bigint, `>= 0`),
    `created_at`, `updated_at`.
  - Unique on `(member_id)`; composite FK on `(member_id, household_id)` →
    `members`. Feeds the tax engine's marginal HELP repayment and the Net worth
    tab as a liability. Edited on the HELP debt tab.
- **deduction** — per member, per financial year; many rows per member (a
  collection). A deductible expense whose amount reduces that member's taxable
  income. Edited on the member's Tax deductions tab.
  - `id`, `household_id`, `member_id`, `description`, `amount_cents` (bigint,
    `>= 0`), `deduction_date` (date), `financial_year` (int, ending year),
    `basis` (`deduction_basis` enum: `amount` default, `distance`, or `hours`),
    `distance_km` and `work_from_home_hours` (`numeric(8,2)`, nullable), `full_amount_cents` (bigint,
    `>= 0`), `work_use_percent` (`numeric(5,2)`, default 100), `category`
    (`deduction_category` enum: `work_expense` default, `donation`, or
    `tax_agent_fees`), `transaction_id` (uuid, nullable), `created_at`,
    `updated_at`.
  - `transaction_id` is the ledger transaction the deduction was created from,
    null for a hand-entered one. Composite foreign key
    `(transaction_id, household_id)` → `transactions`, `on delete set null` on
    that column alone, so losing the transaction leaves the deduction standing as
    a hand-entered one, and deleting the deduction frees the transaction. A
    partial unique index on `transaction_id` keeps it one deduction per
    transaction. Set when the deduction is created
    (`create_deduction_with_receipt` carries it and never rewrites it on a
    retried save); the amount, date, and description are the member's own once
    saved.
  - `financial_year` is the year the expense is claimed in and is stored rather
    than derived from `deduction_date`, with no constraint tying the two: an
    expense incurred near a year boundary is claimed in whichever year the
    household lodges it. It is the FY scope every read filters on, so the Tax and
    EOFY tabs for a year see only that year's rows.
  - `amount_cents` is always the figure downstream readers use; `basis` says how
    it was arrived at. On the `distance` basis (a work-related car expense
    claimed under the ATO's cents-per-kilometre method), the form computes
    `amount_cents` from `distance_km` at `financial_year`'s published cents-per-km
    rate (`@nest/tax`'s `carExpense` config, via `carExpenseDeductionCents`) and
    saves that computed figure — not the distance — as the historical record, the
    same snapshot-at-write-time pattern `payslip_line.attracts_super` follows so a
    later change to the ATO rate never retroactively moves a deduction already
    claimed. The `deduction_basis_attribution` check constraint holds each basis
    to its own column (`distance_km` non-null and `>= 0` only when
    `basis = 'distance'`), mirroring `payslip_line_kind_attribution`, and
    `deduction_distance_basis_work_expense` restricts the `distance` basis to
    `category = 'work_expense'` — the cents-per-km method is a work-related
    travel deduction, and a donation or tax agent fee is a receipted dollar
    figure the add form never offers a distance toggle for. The
    database does not itself derive `amount_cents` from `distance_km`, since the
    rate is versioned in `@nest/tax`, not stored in Postgres.
  - The `hours` basis is the ATO's fixed rate method for working from home: the
    form computes `amount_cents` from `work_from_home_hours` at `financial_year`'s
    cents-per-hour rate (`@nest/tax`'s `workFromHome` config, via
    `workFromHomeDeductionCents`) and saves that figure, so a later rate change
    never moves a claimed deduction. `deduction_basis_attribution` requires a
    non-negative `work_from_home_hours` exactly when `basis = 'hours'` (and
    `distance_km` exactly when `basis = 'distance'`), and
    `deduction_hours_basis_work_expense` restricts it to
    `category = 'work_expense'`. The rate covers energy, internet, phone, and
    stationery and consumables, which therefore cannot also be claimed; a record
    of the hours worked is the member's to keep.
  - On the `amount` basis, `amount_cents` may be less than the expense's full
    cost: `full_amount_cents` records what it cost, `work_use_percent` the share
    claimed (100 by default). `deduction_work_use_apportioned` requires
    `amount_cents = round(full_amount_cents * work_use_percent / 100)`, enforced
    in the database rather than trusted from the client — `workUseAmountCents`
    (`apps/pwa/src/lib/money.ts`) computes the identical rounding client-side, so
    the form's shown claimable figure never disagrees with what the constraint
    will accept. `deduction_work_use_range` bounds `work_use_percent` to `(0,
    100]` and `full_amount_cents` to non-negative;
    `deduction_work_use_basis` pins `work_use_percent` at 100 on the `distance`
    and `hours` bases, since their kilometres and hours are work-related already and a percentage on top
    would discount the claim twice. `full_amount_cents` has no plain column
    default — "whatever `amount_cents` says" is not a constant, `DEFAULT` cannot
    read another column of the same row — so a BEFORE INSERT trigger,
    `snapshot_deduction_full_amount`, fills it from `amount_cents` when a write
    leaves it null, the same shape `snapshot_payslip_line_attracts_super` fills
    `payslip_line.attracts_super` with. A write naming no work-use figures at
    all is therefore claimed in full at 100%, through the RPC below or a direct
    insert alike.
  - `category` says what kind of deductible expense this is: `work_expense`
    (the default, apportionable by work use), `donation`, or `tax_agent_fees` —
    extensible for a future kind that is not itself a super contribution (see
    below). `deduction_work_use_basis` pins `work_use_percent` at 100 for
    every category but `work_expense`, exactly as it already pins the
    `distance` basis: a donation and tax agent fees are claimed in full or not
    at all, never apportioned. They cannot take the `distance` basis at all
    (`deduction_distance_basis_work_expense`, `deduction_hours_basis_work_expense`),
    and the add form shows the dollar/distance/hours toggle for a work expense alone. The category is chosen when
    adding and fixed thereafter: the `deduction_category_immutable` BEFORE UPDATE
    trigger refuses an update that changes it (any other update, such as filing
    the row into a group, is unaffected), so a deduction entered under the wrong
    category is deleted and re-added. The basis is fixed likewise: the
    `deduction_basis_immutable` BEFORE UPDATE trigger refuses an update that
    changes it, the edit form offers no basis toggle, and a deduction
    on the wrong basis is deleted and re-added. `deduction-extract` reads `category` too,
    priming the model to expect a purchase receipt/invoice for `work_expense`,
    a donation tax receipt for `donation`, or an invoice for `tax_agent_fees`,
    so a genuine DGR donation tax receipt is not rejected for failing to look
    like a purchase. **Personal deductible super contributions are never a
    `deduction` category.** They are entered on the Super tab as
    `super_contribution.kind = 'personal_deductible'`, which already reduces
    taxable income and feeds the concessional-cap tracking there; a
    `deduction` row for one too would double-count it against taxable income
    and bypass cap tracking entirely.
  - `member_id` is the tax attribution: a deduction reduces the taxable income of
    exactly one member, so it must be set (not null) even though the money is
    pooled. Composite FK `(member_id, household_id)` → `members`
    `on delete cascade`, so a removed member's claims go with them. Unique on
    `(id, household_id)` — the key `deduction_receipt` composite-FKs against.
    Indexed on `(household_id)` and `(member_id)`.
  - **In the estimate.** The tax adapter sums each member's rows into that
    member's `TaxInput.deductionsCents`, which `taxableIncome` subtracts —
    alongside concessional super — from assessable income, so their estimated tax
    falls and their take-home rises. It surfaces as a Deductions line in the Tax
    tab's per-member income build-up and, in the waterfall, as a down-and-up pair
    (out of taxable income, returned as *Deductions kept*) because a deduction
    costs no cash: the smaller tax is its only effect on take-home. See
    [`tax.md`](tax.md#computation-pipeline). The same figures feed each member's
    EOFY card.
  - RLS is **household-wide CRUD** — the same boundary as `tax_profile`,
    `help_debt`, `super_contribution`, and `payslip`. `member_id` is a
    tax/reporting attribution, not a privacy boundary: the two returns are lodged
    against one pooled pot, so each member maintains their co-member's claims.
  - Adding a deduction is written, alongside the receipt already uploaded for
    it, through `create_deduction_with_receipt` (below) rather than a direct
    insert — the client mints the id before the row exists, so a receipt
    picked first can be filed under it. Editing an existing row is a direct
    update, as any other field write is. Adding many deductions from many
    receipts at once writes each through the same RPC under its own minted id
    (see `docs/bulk-upload.md`).
  - `group_id` files the deduction as one payment of an expense claimed more
    than once, or is null for a standalone claim. Composite FK
    `(group_id, household_id, member_id, financial_year)` → `deduction_group`,
    so a payment cannot sit in a group belonging to another member or another
    year, `on delete set null (group_id)` — the column list matters, a bare
    `set null` nulling every referencing column, three of which are not null.
    Indexed on `(group_id)`.
  - A `donation` written with `group_id` null is the exception to "null is a
    standalone claim": the `file_donation_in_default_group` trigger
    (`before insert or update`) files it into the member's `donations`-kind
    `deduction_group` for its financial year, creating that group the first time
    it is needed. A work expense or tax agent fee is never auto-grouped.
  - Donations and `donations` groups belong together in both directions, both
    enforced by the same trigger (check violation `deduction_donation_group_kind`):
    only a `donation` can sit in a `donations` group, and a `donation` can sit
    in no other group. So a donation is always grouped, clearing its group snaps
    it back. A deduction's category never changes, so none moves in or out by
    re-categorising. The 20260921010000
    migration flags each member-year's existing "Donations" group (the one
    holding the most donations when a year has several), creates the group for
    any year with a donation but none, moves every donation into it, and moves
    any other category out of it (`group_id` null).
- **deduction_group** — a named set of one member's deductions for one financial
  year: the many payments of one expense claimed more than once — a subscription
  paid monthly, a trip's several purchases — totalled for display.
  - `id`, `household_id`, `member_id`, `name`, `financial_year`, `kind`,
    `created_at`, `updated_at`. `kind` is `standard` (default; a group the member
    names and fills) or `donations` (the automatic group of the member's donations
    for the year), checked in `deduction_group_kind_check`. A partial unique index
    on `(household_id, member_id, financial_year) where kind = 'donations'` allows
    one donations group per member and year. Composite FK `(member_id, household_id)` → `members`
    `on delete cascade`. Unique on `(id, household_id, member_id, financial_year)`
    — the key a deduction composite-FKs against, which is what holds a payment to
    its group's member and year in the same reference.
  - **It holds no amount.** The total shown against a group is summed from its
    payments at read time, because each payment is a `deduction` the tax estimate
    already counts; a stored total would be the only figure in the app able to
    disagree with what is actually claimed. Nothing in the estimate, the EOFY tab,
    or the Summary reads this table at all — grouping is presentational.
  - **One financial year.** An expense whose payments span 30 June is one group
    per year. A group's total is meant to BE the figure claimed for its year, so a
    group spanning years would total money from two returns, and the Deductions
    tab — which shows one year — could only ever display part of it.
  - Deleting a group ungroups its payments rather than deleting them: each stays
    an ordinary deduction, still claimable on its own. A `donations` group is
    the exception: the delete policy applies to `standard` groups only, so a
    member's delete of a donations group removes nothing (deleting the household
    or member still cascades to it). Its `name` and `kind` are also immutable
    (`protect_donations_group`, check violation
    `deduction_group_donations_fixed`), and `kind` never changes on any group.
    The Deductions tab hides edit and delete on it. A group a member names
    "Donations" is a `standard` group like any other.
  - Membership is editable after the fact. The deduction form's Group picker
    lists the member's `standard` groups for the year plus an explicit None, so a
    standalone non-donation can be filed under a group and a payment moved
    between groups or taken out. It is withheld when the answer is already
    settled — adding a payment from a group's own row — and for a donation,
    which always sits in its donations group. The write is a plain `deduction`
    update, so nothing passes through `create_deduction_with_receipt`. On an edit
    the picker sits behind the form's "More details" toggle, open from the start
    only when the deduction is already in a standard group.
  - Reading a new non-donation's receipt on the server can preselect the picker.
    `deduction-extract` reads the member's `standard` groups for the year and
    their payments' `description` and `deduction_date`, sends them to Anthropic
    with the receipt, and names a group only on a clear match. Nothing is filed
    until the member saves, and no group is created.
  - The Deductions tab also files by drag and drop (`@dnd-kit`, pointer and
    touch; the Group picker stays the keyboard path). A payment's grip handle
    drags it onto a group to file it, onto another group to move it, or onto the
    ungrouped list to clear `group_id`. Donations have no handle: they sit in
    their donations group alone, and no other deduction can be dropped on it.
    Each member has their own drag context over that year's groups, so every
    target offered satisfies the composite FK; those that accept the dragged
    payment are outlined while it moves. The drop is the same
    plain `deduction` update the form makes, and group totals, summed at read
    time, follow.
  - The deduction form follows the same split: a form opened from a `donations`
    group adds donations alone (no category control), one opened from a standard
    group offers no donation category, and a donation shows no Group picker.
  - RLS is **household-wide** (select, insert, update, and delete of `standard`
    groups), as for `deduction` itself.
- **deduction_receipt** — the stored receipt file backing a deduction; at most
  one row per deduction.
  - `id`, `deduction_id`, `household_id`, `storage_path`, `created_at`. No
    `updated_at`: `storage_path` is the only field an edit ever touches (a
    replacement repoints it), and nothing reads when that happened.
  - `deduction_id` is `unique` (`deduction_receipt_deduction_id_key`), which
    holds a deduction to one receipt in the database rather than only in the UI
    and doubles as the lookup index. Composite FK `(deduction_id, household_id)`
    → `deduction (id, household_id)` `on delete cascade` — deleting a deduction
    takes its receipt row with it. Indexed on `(household_id)`.
  - `storage_path` is the object key in the private `receipts` bucket (see
    **Storage buckets**), laid out `<household_id>/<deduction_id>/<file>`. The
    leading household segment is load-bearing: the `storage.objects` policy
    matches it against `household_ids_for_current_user()`, so the file's access
    boundary is the row's rather than something separately administered. There
    is no file name: every listing shows the receipt as "Receipt".
  - RLS is household-wide CRUD on `household_id`, matching `deduction`. The
    boundary is drawn at the household, not the claiming member, for the same
    reason: a receipt is filing evidence for a jointly planned pair of returns,
    so either member may attach one and either may read it back.
- **equity_grant** — per member; many rows per member (a collection). A startup
  equity grant with a cliff and vesting schedule whose vested value counts toward
  net worth as an asset.
  - `id`, `household_id`, `member_id`, `label`, `instrument_type`
    (`option` | `share`), `quantity` (bigint whole units, `>= 0`), `grant_date`,
    `cliff_months` (int, default 12), `vesting_period_months` (int, default 48,
    `> 0`), `vesting_frequency` (`monthly` | `quarterly` | `annual`),
    `strike_price_cents` (bigint, nullable, options only), `price_per_share_cents`
    (bigint, `>= 0`, user-maintained current fair value), `price_as_of`
    (nullable), `created_at`, `updated_at`.
  - `instrument_type` (`equity_instrument_type`) and `vesting_frequency`
    (`equity_vesting_frequency`) are Postgres enums, so `gen types` carries the
    values and `apps/pwa/src/lib/domain.ts` derives `EquityInstrumentType` /
    `VestingFrequency` from `Enums<>`. `@nest/plan` mirrors both unions for the
    vesting and valuation math; `_assert*` tuple pairs in `domain.ts` fail the
    build if the plan package drifts from the generated schema types.
  - Composite FK on `(member_id, household_id)` → `members`. Vesting and
    valuation are computed client-side by `@nest/plan` (`vestedQuantity`,
    `grantValueCents`); the vested value seeds the Net worth tab as an asset.
    Edited on the Equity tab.
- **equity_exercise** — per member; many rows per option grant. An exercise of
  options, converting them to shares at the strike.
  - `id`, `household_id`, `member_id`, `grant_id`, `exercised_on`, `quantity`
    (bigint whole options, `> 0`), `strike_price_cents` (bigint, `>= 0`, the strike
    paid, snapshotted from the grant by a `BEFORE INSERT` trigger when a write
    leaves it null), `market_price_per_share_cents` (nullable, informational only),
    `created_at`, `updated_at`.
  - Composite FKs on `(member_id, household_id)` → `members` and
    `(grant_id, household_id)` → `equity_grant` (which carries a unique
    `(id, household_id)` for it); deleting a grant cascades.
- **equity_sale** — per member; many rows per grant. A sale of shares from a grant.
  - `id`, `household_id`, `member_id`, `grant_id`, `sold_on`, `quantity` (bigint
    whole shares, `> 0`), `price_per_share_cents` (`>= 0`), `fee_cents` (`>= 0`,
    default 0), `created_at`, `updated_at`; the same composite FKs.
  - The `check_equity_quantities` triggers (fixed `check_violation` messages
    `equity_exercise_not_option`, `equity_exercise_exceeds_grant`,
    `equity_sale_exceeds_holding`) keep exercises on option grants and within the
    grant's quantity, and sales within the shares held (exercised options for an
    option grant, the grant's quantity for a share grant), after every change to a
    grant, exercise, or sale. Holdings are derived, never stored. RLS is
    household-wide CRUD on `household_id`; `service_role` has `select` on both and
    on `equity_grant` for `eofy-share`.
- **trade** — per member; many rows per member (a collection). A recorded buy or
  sell of a share or ETF; holdings, cost base, and realised capital gains are
  derived from these rows, never stored. See [`investments.md`](investments.md).
  - `id`, `household_id`, `member_id`, `ticker` (text, upper-case and trimmed,
    non-empty), `side` (`trade_side`: `buy` | `sell`), `traded_on` (date), `units`
    (`numeric(20,6)`, `> 0`), `price_per_unit_microdollars` (bigint, `>= 0`:
    the exact price per unit in millionths of a dollar, 10,000 per cent, excluding
    brokerage; the only money column held finer than a cent), `fee_cents` (bigint, `>= 0`, default 0), `source`
    (`ledger_source`, default `manual`), `external_id` (nullable), `created_at`,
    `updated_at`.
  - `unique (source, external_id)` mirrors `transactions`, so a brokerage import
    can upsert on the key; a manual trade has a null `external_id`, which never
    collides.
  - Composite FK on `(member_id, household_id)` → `members`. RLS is household-wide
    CRUD on `household_id`; `service_role` has `select` for the EOFY share view.
    Edited on the Investments tab.
  - `document_id` (uuid, nullable): the `trade_document` the trade was read from;
    composite FK on `(document_id, household_id)`, `on delete set null
    (document_id)`. A trade read from a document stays `source = 'manual'`.
- **trade_document** — per household; many rows (a collection). The broker
  document (contract note, trade confirmation, or statement) one or more trades
  were read from. See [`investments.md`](investments.md#where-the-document-lives).
  - `id`, `household_id`, `storage_path` (unique; the object key in the private
    `receipts` bucket, household id as its first segment), `created_at`;
    `unique (id, household_id)` backs the composite FK from `trade`.
  - RLS is household-wide CRUD on `household_id`. Written with its trades by
    `create_trades_with_document`.
- **payslip** — per member; many rows per member (a collection). One pay event's
  actual figures, reconciled through its lines against the projected inflows and
  the tax estimate. See [`payslips.md`](payslips.md).
  - `id`, `household_id`, `member_id`, `financial_year` (int, ending year),
    `period_start` (date), `period_end` (date), `paid_on` (date, nullable),
    `gross_cents`, `tax_withheld_cents`, `super_cents`, `net_cents` (bigint,
    all `>= 0`), `salary_sacrifice_cents` (nullable, `>= 0`), `ytd_gross_cents`,
    `ytd_tax_withheld_cents`, `ytd_super_cents` (nullable, `>= 0`),
    `file_path` (nullable), `note` (nullable), `created_at`, `updated_at`.
  - The quartet and the YTD figures are the slip's **printed totals**, and the
    slip carries no inflow of its own: which projections its pay came from, and
    which parts of the liability its tax paid, are its `payslip_line` rows'
    business.
  - `tax_withheld_cents` is the slip's **tax total** — PAYG income tax plus any
    STSL study-loan component, not the PAYG line alone — and
    `ytd_tax_withheld_cents` the year-to-date total on the same basis. The tax
    estimate's liability includes the compulsory HELP repayment the STSL pays, so
    only the total nets against it, whether or not the components are itemised as
    tax lines; see
    [`payslips.md`](payslips.md#tax-withheld-is-the-slips-tax-total).
  - `financial_year` is the year the pay **landed** in, derived from `paid_on` and
    falling back to `period_end` where the slip states no payment date — salary and
    wages are assessed in the year they are paid, so a fortnight worked to 28 June
    and paid 1 July is filed under the later year.
    `payslip_financial_year(paid_on, period_end)` is that derivation in SQL, and
    the `payslip_financial_year` check constraint requires the column to equal it,
    so no client can file a slip under the year its work fell in. The column stays
    plain and writable rather than generated, so `upsert_payslip_with_lines` still
    inserts it and the loader still filters on it.
  - `period_end >= period_start` (`payslip_period`). The money columns are
    non-negative rather than positive: `tax_withheld_cents` is legitimately zero
    below the tax-free threshold, and `super_cents` is zero on a slip that omits
    it. YTD figures hold the running totals as printed on the slip, so one recent
    slip anchors the year without entering every prior one; they are null when not
    entered and are not cross-checked against the per-period columns in a
    constraint (a mid-year employer change or an out-of-order entry breaks that
    relation legitimately).
  - `financial_year` is derived from the pay period's last day on entry and stored,
    and it is the FY scope every read filters on, so the Payslips tab and the EOFY
    tab for a year see only that year's slips.
  - **In the estimate.** Each member's `tax_withheld_cents` for the year are summed
    into their `TaxInput.paygWithheldCents`, which the engine subtracts from their
    total liability as `balanceCents` — the year's refund or amount owing. It changes
    no tax figure, only the position. Both the Tax tab (current year) and the EOFY
    tab (its selected year) render that position, and the slip count is what tells a
    year that withheld nothing from a year with no slips entered.
  - Composite FK on `(member_id, household_id)` → `members` `on delete cascade`,
    so a removed member's slips go with them. That is the slip's only reference:
    retiring an inflow leaves every stored figure alone, clearing only the lines'
    own links to it.
  - `file_path` is the object key of an attached slip in the private `payslips`
    bucket (see **Storage buckets**); null under figures-only entry.
  - RLS is **household-wide CRUD** — the same boundary as `tax_profile`,
    `help_debt`, `super_contribution`, and `deduction`. `member_id` is a
    tax/reporting attribution, not a privacy boundary: the household's money is
    fully pooled, so each member manages their co-member's slips. A payslip is a
    sensitive document and the household, not the individual member, is the trust
    boundary that protects it. Deliberate, not an oversight.
- **payslip_line** — per payslip; many rows per slip. One line as the slip prints
  it: an **earnings** line drawing on a projected inflow, or a **tax** line paying
  a component of the estimated liability. See [`payslips.md`](payslips.md).
  - `id`, `household_id`, `payslip_id`, `kind` (`payslip_line_kind`:
    `earning` | `tax`, default `earning`), `source_inflow_id` (nullable),
    `tax_component` (`payslip_tax_component`: `payg` | `stsl`, nullable), `label`,
    `amount_cents` (bigint), `attracts_super` (nullable), `created_at`,
    `updated_at`.
  - `kind` decides what the line is measured against, and the
    `payslip_line_kind_attribution` check constraint holds each kind to the
    columns that mean anything for it: an `earning` names an inflow (or none) and
    carries `attracts_super`, with `tax_component` null; a `tax` line names a
    `tax_component` with `source_inflow_id` and `attracts_super` both null. The
    constraint's `case` ends in `else true`, so a further kind added to the enum
    states its own pairing rather than being rejected by a rule written before it
    existed.
  - `amount_cents` is **signed**, unlike the slip's own totals: an earnings line
    may be a negative adjustment reversing an overpayment. The lines need not sum
    to the slip's `gross_cents` or `tax_withheld_cents` — each remainder is
    unallocated and surfaced as such rather than silently absorbed.
  - Composite FK on `(payslip_id, household_id)` → `payslip (id, household_id)`
    `on delete cascade`, so a line goes with the slip it hangs off (and with the
    member, through the slip). Composite FK on
    `(source_inflow_id, household_id)` → `inflows (id, household_id)`
    `on delete set null (source_inflow_id)`, so retiring the inflow keeps the
    line's amount. **Many lines may draw on the same inflow** — ordinary hours
    and annual leave both come off the salary — so there is deliberately no
    uniqueness on `(payslip_id, source_inflow_id)`.
  - Earnings variance is measured per inflow: the lines drawing on one inflow are
    summed and held against that inflow's expectation for the period, and the
    lines recorded as earning no super come off the base the expected employer
    super guarantee is charged on. A group drawing on an inflow that arrives in only
    some pay periods is not measured against the period at all. The **largest
    measurable earnings group's** inflow is the pay cycle the slip's own withholding
    and concessional-super expectations are divided by — the slip carries no cadence
    of its own, and an occasional inflow is never that anchor.
  - Tax variance is measured per component: `stsl` against the compulsory HELP
    repayment inside the liability and `payg` against the rest of it.
  - `attracts_super` is the ordinary-time-earnings record, **snapshotted from the
    inflow** by a `before insert` trigger
    (`snapshot_payslip_line_attracts_super`) when the writer of an earnings line
    does not state it; a line naming no inflow is ordinary time earnings, and a
    tax line is left untouched so one carrying a decision is refused by the
    pairing constraint. The column has no default, so an unstated value reaches
    the trigger as null. Snapshotting is what makes a payslip a historical record:
    `source_inflow_id` is `on delete set null`, so re-deriving the decision would
    silently put a retired allowance back into every past slip's super base.
  - RLS is **household-wide CRUD**, exactly the parent slip's boundary. Writes go
    through `upsert_payslip_with_lines` (below) rather than direct inserts, so a
    slip and its lines move together.
- Versioned AU tax parameters (rates, thresholds) live in config, not a table —
  see [`tax.md`](tax.md).

## Superannuation

Per-member super feeds two things: the tax estimate (concessional contributions
reduce taxable income; Division 293 for high earners) and, via the balance, a
net-worth view. Versioned AU super parameters (SG rate, caps, thresholds) live in
config alongside the tax parameters, not a table.

- **super_profile** — per member, per financial year.
  - `id`, `household_id`, `member_id`, `financial_year` (int, ending year),
    `fund_name` (nullable), `sg_rate_override` (nullable — overrides the config
    SG rate), `linked_account_id` (nullable), `carry_forward_cap_cents`
    (default 0), `balance_as_of` (date, nullable), `created_at`, `updated_at`.
  - Unique on `(member_id, financial_year)`.
  - `linked_account_id` optionally points at one of the household's accounts whose
    `balance_cents` is the member's super balance — the same balance-source
    pattern `savings_goal` uses; a composite foreign key on `(id, household_id)`
    keeps it in the household and `on delete set null` clears it if the account is
    removed.
  - `carry_forward_cap_cents` is a manually entered unused concessional cap
    carried from up to 5 prior years (eligible when total super balance <
    $500,000); it raises the effective cap for the year.
  - `balance_as_of` is the date the linked account's `balance_cents` was last
    confirmed (a "true-up"). It turns the stored balance into a **dated baseline**:
    the **effective current balance** = `balance_cents` + the member's modelled net
    annual contributions accrued from `balance_as_of` to today (contributions
    only — no investment growth applied to the live figure), so the figure stays
    current under payday super without any external integration. Saving a balance
    is a true-up: it rewrites `balance_cents` and resets `balance_as_of` to today.
    Null treats the stored balance as current (no accrual). The Super tab shows the
    effective balance with a baseline + accrued breakdown, and the Net worth tab
    sums super accounts at their effective balance. Net annual contribution reuses
    the tax engine's `netAnnualSuperContributionByMember`: `(concessional +
    employer SG) × (1 − contributions tax) + non-concessional + co-contribution`.
- **super_contribution** — a recurring contribution for a member and year.
  - `id`, `household_id`, `member_id`, `financial_year`,
    `kind` (`salary_sacrifice` | `personal_deductible` |
    `personal_non_concessional` | `spouse`),
    `mode` (`amount` | `percent`), `amount_cents` (nullable),
    `percent_bp` (nullable — basis points of gross salary),
    `frequency` (the shared enum), `interval_count` (nullable),
    `fhss_eligible` (default false), `contributor_member_id` (nullable),
    `created_at`, `updated_at`.
  - A check enforces exactly one of `amount_cents` / `percent_bp` per `mode`, and
    `interval_count` is set only for `every_n_weeks`/`every_n_months` (as on
    inflows). The
    concessional kinds (`salary_sacrifice`, `personal_deductible`) reduce taxable
    income; `spouse` may carry `contributor_member_id` (the paying member, for the
    spouse-contribution tax offset). `fhss_eligible` tags contributions counting
    toward the First Home Super Saver scheme.

## Planning & goals

Budgeting is plan-only and fortnightly. There is no period-versioned budget and
no per-member scoping of the pooled budget; each line stands alone under the
household, apart from the permanent per-member `member_allowance` envelope
Discretionary lines may be drawn from.

- **budget_line** — a planned recurring allocation within one fixed group.
  - `id`, `household_id`, `line_group`
    (`needs` | `wants` | `discretionary` | `temporary` | `savings` |
    `investments`), `name`,
    `amount_cents`, `frequency` (the shared enum above), `interval_count`
    (nullable — non-null iff `frequency` is `every_n_weeks`/`every_n_months`, as
    on inflows),
    `goal_id` (nullable), `breakdown_id` (nullable), `is_gift_line` (bool),
    `gift_recipient_member_id` (nullable), `destination_account_id`
    (nullable), `management_url` (nullable), `allowance_member_id` (nullable),
    `foreign_currency` (nullable), `foreign_amount_cents` (nullable),
    `starts_on` (date), `retired_on` (date, nullable), `created_at`, `updated_at`.
  - **Lifespan.** A line is active on the local days (household timezone)
    `[starts_on, retired_on)`: `starts_on` is its first day, `retired_on` the
    first day it no longer applies (`budget_line_lifespan` holds it after the
    start). `starts_on` defaults to today in the household (the column default
    reads the caller's household, `default_budget_line_starts_on` fills a
    service-role insert) and may be backdated or in the future; the
    20261125010000 migration set existing lines' to the earlier of their
    `created_at` day and the household's earliest transaction, so every synced
    transaction sits inside the lifespan of the lines it counted toward.
    Outside Temporary, `retired_on` is written only by `retire_budget_line` (and
    `change_budget_line_from`) and moved by them or cleared by `keep_budget_line` only
    while still to come (`guard_budget_line_retired_on`, `budget_line_retired_on_immutable`): a
    line that has retired never returns. `replaces_id` names the line a
    version took over from, written only by `change_budget_line_from`
    (`guard_budget_line_replaces`); until its start day it is that line's coming
    change, not an item of its own. Today's plan, the fortnightly buffer, pay
    splits, goal funding and the Budget screen's totals count only the lines
    active today; a line not yet started is listed as "starts <date>". The
    Spending screen viewing an earlier period lists and totals the
    lines active in it instead. Spend
    counts toward a line only within its lifespan (see
    [Spend allocation](#spend-allocation)). "Today" is the local day in the
    household's `timezone`: the engines take it as a required argument
    (`localIsoDate`'s zone, the summary and net-worth inputs' `timeZone`) with
    no fallback zone, and the PWA (`useHouseholdTimeZone`), the MCP server,
    the edge functions and every native screen pass `households.timezone`
    (the device's only until the household row loads).
  - **Temporary lines.** A line in the `temporary` group must have a `retired_on`
    and cannot be derived (`budget_line_temporary`; `breakdown_not_temporary`
    keeps a breakdown out of the group). Its last active day is the day before.
    The end is an ordinary column there: set on insert, and moved by an update.
    A line leaving Temporary before its end becomes open-ended, one leaving
    after it stays retired, and a retired line cannot join
    (`guard_budget_line_retired_on`). Until it ends it can be retired or changed
    from an earlier day, and can be the household default.
  - **Clients that predate the group.** A released app build decodes a fixed list
    of groups, and one it does not know fails the whole table. So a restrictive
    select policy returns Temporary lines from `budget_line` only to a request whose
    `X-Client-Info` contains `temporary-lines` (`request_reads_temporary_lines`), which
    the native apps, the PWA and the MCP server send; service-role readers bypass
    the policy. Every other client reads and writes the same
    lines through **`temporary_item`**, a view of `id`, `household_id`, `name`,
    `contribution_cents` (the line's fortnightly cost), `target_date` (its last
    active day), `created_at` and `updated_at`, with an `instead of` trigger. Each
    client therefore sees an item exactly once.
  - **Delete or retire.** A manual line spending has ever counted toward (by a
    member choice, a rule, its own details, a suggestion, or the default) cannot be deleted:
    `prevent_budget_line_delete_with_spend` raises `budget_line_has_spend`, so
    its history stays; retire it instead. A line with none deletes as before.
    Derived lines are the reconcile's and are neither guarded nor retirable, and
    deleting a household takes its lines regardless.
  - `goal_id` links to a savings goal; only `savings`/`investments` lines may
    set it, and a `temporary` line holds one only where Up set it. Many lines may
    fund one goal, but none a Maybuy (`savings_goal_funded_by_up`).
  - `managed_by` (nullable `ledger_source`, only ever `up`) marks the Temporary line of
    a Maybuy's instalments, derived from its goal by the `keep_maybuy_line` trigger:
    one live line while the Maybuy is active, ended (`end_managed_budget_line`) when it
    is paused, saved or gone. `guard_managed` refuses (`budget_line_managed`) every
    member write to one, through `temporary_item`, `commit_planning_changes` and the
    retire and change functions included. It has no implicit spend rule and
    `assert_spend_target` refuses it.
  - `breakdown_id` marks a **derived line** whose amount is rolled up from a
    breakdown's items rather than typed by hand — see [Breakdowns](#breakdowns).
    Null is an ordinary manual line. Composite FK `(breakdown_id, household_id)` →
    `breakdown` `on delete cascade`.
  - `is_gift_line` marks a **gift-derived line** rolled up directly from the gift
    tables by the reconcile pass — see [Gift tables](#gift-tables). A gift line has
    `is_gift_line` true and `breakdown_id` null (there is no gift breakdown).
    `gift_recipient_member_id` partitions the gift lines: it names the member whose
    gifts a "Gifts for &lt;member&gt;" line funds (one per member with gift
    budgets), and is null on the single external ("others") line and on every
    non-gift line. Composite FK `(gift_recipient_member_id, household_id)` →
    `members` `on delete cascade`.
  - `destination_account_id` routes the line to the Up account that funds it for
    the Pay splits tab — see [Pay splits](#pay-splits). Nullable composite FK
    `(destination_account_id, household_id)` → `accounts`, `on delete set null`.
    A CHECK (`budget_line_destination_group`) bars it on `savings`/`investments`
    lines, which route via their goal's linked saver instead.
  - `management_url` optionally links a recurring-subscription line to that
    subscription's management or account page. A CHECK
    (`budget_line_management_url_http`) holds a stored value to a trimmed http(s)
    URL with a host, at most 2048 characters. The form normalises a bare domain to
    `https://` and rejects any other scheme; a line that has one shows a "Manage
    <name> subscription" icon link opening it in a new tab. `commit_planning_changes`
    carries it on budget-line creates and updates.
  - `foreign_currency` and `foreign_amount_cents` price a manual line in another
    currency as charged (US$27.50 is `'USD'` and `2750`; every currency is held
    in hundredths of its unit, whether or not it has a minor unit).
    `foreign_currency` references [`exchange_rate`](#planning--goals). A CHECK
    (`budget_line_foreign_price`) sets both or neither, holds the amount `>= 0`,
    and allows them only on a manual line (no `breakdown_id`, `is_gift_line`
    false). `amount_cents` stays the AUD figure every reader uses: the
    `budget_line_price_foreign` trigger (BEFORE INSERT/UPDATE, SECURITY DEFINER,
    firing before `prevent_allowance_overdraw` so the guard reads the converted
    figure) sets it to `foreign_to_aud_cents` on insert or when the foreign price
    changes; an update writing a different `amount_cents` with the foreign price
    unchanged clears the foreign price, making the line AUD.
    `apply_exchange_rates` reconverts live lines when the rates refresh.
    `commit_planning_changes` carries both on budget-line creates and updates; a
    patch carrying `foreign_currency` ignores its `amount_cents`, which the
    trigger sets.
  - `allowance_member_id` draws the line from a member's spending allowance — see
    [`member_allowance`](#planning--goals). Nullable composite FK
    `(allowance_member_id, household_id)` → `member_allowance (member_id,
    household_id)`, `on delete set null`, so removing a member releases their allowance's
    lines to ordinary Discretionary items. A CHECK (`budget_line_allowance_drawn`)
    allows it only on a `discretionary` line with no `destination_account_id`,
    no `breakdown_id`, and `is_gift_line` false. `commit_planning_changes` carries
    it on budget-line creates and updates.
  - A line with `allowance_member_id` is private to that member: the single
    `budget_line` policy requires household membership and, when the column is
    set, that it is in `current_member_ids()` — on `using` and `with check` alike,
    so a co-member can neither read, edit, or delete the line nor draw one from
    another's allowance. `commit_planning_changes` is an invoker function, so the
    same policy applies to it. `service_role` bypasses RLS and reads every line.
  - An allowance is never overdrawn: the `prevent_allowance_overdraw` trigger
    (`before insert or update of amount_cents, frequency, interval_count,
    allowance_member_id, foreign_currency, foreign_amount_cents`, SECURITY DEFINER, locking the allowance row) raises a
    `check_violation` with the fixed message `allowance_overdrawn` when the
    annualised amounts (`reconcile_annual_cents`) of the allowance's unretired
    lines would exceed the allowance's annual amount. An update that keeps the
    same allowance without raising the line's annual amount, or touches a retired
    line, is allowed (`20261018010000_prevent_allowance_overdraw.sql`,
    `20261125010000_budget_line_lifespan.sql`).
- **exchange_rate** — the latest daily reference rate for each currency a budget
  line can be priced in, shared by every household.
  - `currency` (PK, three upper-case letters, never `AUD`), `units_per_aud`
    (numeric `> 0`; how many units one Australian dollar buys), `rate_on` (the
    day the rate was published for).
  - Members read every row (`members read exchange rates`, `authenticated`);
    only `apply_exchange_rates` writes, fed by the `exchange-rate-sync` edge
    function (the ECB's rates via Frankfurter, every six hours).
- **member_allowance** — a member's permanent discretionary spending allowance.
  - `id`, `household_id`, `member_id`, `amount_cents` (`>= 0`; zero until set), `frequency` (the
    shared enum), `interval_count` (the same non-null-iff-every-N rule as
    `budget_line_interval_count`), `destination_account_id` (nullable),
    `remainder_budget_line_id` (nullable), `created_at`, `updated_at`.
  - Unique on `(member_id, household_id)` — exactly one allowance per member, and the
    target of `budget_line.allowance_member_id`. Composite FK
    `(member_id, household_id)` → `members` `on delete cascade`; nullable
    composite FK `(destination_account_id, household_id)` → `accounts`,
    `on delete set null`.
  - A budgeting envelope inside the pooled Discretionary spend, not an account:
    household-wide RLS (`household_ids_for_current_user()`), so every member reads
    any allowance and edits its amount, cadence, and funding account. The lines
    drawn from it are the private part (see `budget_line`). A same-named trigger on
    `member_allowance` (`before update of amount_cents, frequency, interval_count`,
    SECURITY DEFINER) raises the same `allowance_overdrawn` when the annual amount
    would fall below the annualised unretired lines drawn from it, whoever the
    editor is.
    `service_role` holds `select` for the
    household-buffer loader.
  - Permanent (`20261005000000_permanent_member_allowances.sql`): an `after insert`
    trigger on `members` creates the zero allowance, and the migration backfills
    one for every existing member. `authenticated` holds `select` and `update`
    on `amount_cents`, `frequency`, `interval_count`, and
    `destination_account_id` only, with `select` and `update` policies and no
    insert or delete grant. A `before delete` trigger refuses deleting an allowance
    while its member and household exist (the foreign-key cascades still remove it
    with them), and a `before update` trigger refuses changing `member_id`, and
    `household_id` to anything but its member's own household (which differs
    only while `leave_household` moves the member), so the guards hold for every
    role.
  - `@nest/plan`'s `summarise` counts the allowance once as Discretionary with the
    lines drawn from it inside it, and pay splits route it as one line — see
    [budget-and-savings.md](budget-and-savings.md#member-spending-allowances).
  - A household with one member has no allowance
    (`20261203020000_sole_member_allowance.sql`).
    `convert_sole_member_allowance(household_id)` (SECURITY DEFINER, no client
    grant; run by the migration for every such household and by
    `leave_household`) clears `allowance_member_id` on the lines drawn from it
    (a live one taking the allowance's `destination_account_id`), inserts the
    undrawn annual remainder, on the allowance's own cadence, as a manual
    Discretionary line named `<name>’s allowance` with its funding account,
    starting on the household's first day of spend (none when nothing is left),
    retargets `spend_rule` and `transaction_allocation` rows aimed at the
    allowance to that line (else to a live line from an earlier conversion, else
    `not_budgeted`), zeroes the amount, and records the line in
    `remainder_budget_line_id` (composite FK → `budget_line`, `on delete set
    null`). It returns the new line's id, and changes nothing on a second run.
    While the household has one member, `allowance_sole_member` triggers on
    `budget_line`, `member_allowance`, `spend_rule`, and
    `transaction_allocation` (named to fire before the overdraw guards) and
    `assert_spend_target` refuse, with that fixed `check_violation`, drawing a
    line, an amount above zero, and a rule or allocation aimed at an allowance.
    A second member joining converts nothing back.
- **savings_goal** — a persistent savings target.
  - `id`, `household_id`, `name`, `target_amount_cents`, `target_date`
    (nullable), `current_balance_cents` (default 0), `linked_account_id`
    (nullable), `annual_interest_bps` (nullable), `queue_position` (nullable
    integer), `planned_contribution_cents` (nullable, `>= 0`), `managed_by`
    (nullable `ledger_source`, only ever `up`), `owner_member_id` (nullable),
    `maybuy_status`, `instalment_cents`, `instalment_frequency` (nullable),
    `created_at`, `updated_at`.
  - Funded by the budget lines that reference it via `goal_id`. A goal with no
    linked line is **queued**: `queue_position` orders the household's queued
    goals (blank sorts last; a client-managed sort key rewritten `0..n` on
    drag-reorder, not unique-enforced, ignored once the goal has a linked line),
    and `planned_contribution_cents` optionally caps the fortnightly amount it
    draws from the capacity freed as active goals complete — null draws the whole
    available pool and the remainder cascades to the next queued goal. The
    projection is pure, in `@nest/plan`'s `projectGoalQueue`; queued goals derive
    no budget line and no pay split.
  - `linked_account_id` optionally points at one of the household's accounts (in
    practice a synced Up saver); when set, the goal's current balance is read
    from that account's `balance_cents` rather than `current_balance_cents`. A
    composite foreign key on `(id, household_id)` keeps the link within the
    household, and `on delete set null` clears it if the account is removed.
    `current_balance_cents` is the manually entered fallback used when no account
    is linked.
  - `managed_by = 'up'` marks a goal `sync_up_goals` keeps in step with its Up
    saver: always linked, and at most one per account
    (`savings_goal_managed_account_key`). The `guard_managed` trigger refuses
    (`savings_goal_managed`) a member changing its name, target, date, balance,
    saver or household, deleting it, or setting `managed_by` or
    `owner_member_id` on any goal. It lets the `annual_interest_bps`,
    `queue_position` and `planned_contribution_cents` through.
  - `owner_member_id` names the member whose individual saver the goal was made
    for (composite FK, `on delete cascade`). The RLS policy shows and lets them
    alone write it; null is a goal the whole household sees.
  - `maybuy_status` (`active`, `paused`, `saved`), `instalment_cents` and
    `instalment_frequency` (`daily`, `weekly`, `fortnightly`, `monthly`) are set together
    on the goal of an Up Maybuy, whose `target_date` is its last instalment while
    active. A restrictive select policy returns such a goal only to a request whose
    `X-Client-Info` contains `maybuy-goals` (`request_reads_maybuy_goals`), which the
    native apps, the PWA and the MCP server send: an earlier client would queue one and
    fund it twice. It still sees the budget line, so its totals agree.
  - Deleting an account deletes its managed goal (`delete_managed_goal` on
    `accounts`). Once no connected member syncs a managed goal, its
    `managed_by` clears and its `owner_member_id` stays
    (`release_unsynced_up_goals` on `members`).
- **wishlist_item** — an aspirational purchase kept apart from the budget.
  - `id`, `household_id`, `name`, `amount_cents` (`> 0`), `member_id`
    (nullable), `note` (nullable), `created_at`, `updated_at`.
  - `member_id` is a single-column FK to `members (id)`, `on delete set null` —
    a display and reporting tag naming whose wish it is, not a privacy boundary
    and not an allowance.
  - Feeds no projection, no pay split, and no tax figure. The Wishlist tab
    promotes an item to a `savings_goal` or a Discretionary `budget_line`,
    prefilling the target form; the wishlist row stays until deleted.
  - Household-wide RLS (`household_ids_for_current_user()`), matching
    `savings_goal` / `budget_line`.

## Breakdowns

A budget line's amount is normally typed by hand. It can instead be **derived**:
rolled up from a **breakdown** — a user-created itemised list that owns the line —
so the line and its detail share one source of truth and never drift. Breakdowns
are data, not a fixed enum: the household creates arbitrary breakdowns and assigns
each to a budget group. See [`breakdowns.md`](breakdowns.md) for the full design.

- **breakdown** — a household-created itemised list that owns one derived line.
  - `id`, `household_id`, `name` (the rolled-up line's name), `line_group`
    (`budget_group` enum — the group the rolled-up line belongs to), `kind`
    (`breakdown_kind` enum: `generic`-only, default `generic`), `created_at`,
    `updated_at`. Unique on `(id, household_id)`.
  - Every breakdown row is `generic` and rolls up its `breakdown_item` rows. Gift
    budget lines roll up directly from the gift tables via
    `budget_line.is_gift_line` (see [Gift tables](#gift-tables)).
- **breakdown_item** — a line item of a breakdown (every breakdown is `generic`).
  - `id`, `household_id`, `breakdown_id`, `name`, `amount_cents`, `frequency`
    (the shared enum), `interval_count` (nullable — the same CHECK as
    `budget_line`), `created_at`, `updated_at`. Composite FK
    `(breakdown_id, household_id)` → `breakdown` `on delete cascade`.

The derived line's amount is the summed-annualised roll-up of the breakdown's
items and is read-only in every budget surface. The line exists only while the
breakdown has items (a routed line — one carrying a `destination_account_id` —
survives an empty breakdown so its pay-split routing is not lost). A non-null
`breakdown_id` marks a line as derived and owned by that breakdown, its amount
rolled up from the breakdown's items; a null `breakdown_id` is an ordinary manual
line — or, when `is_gift_line` is true, a gift-derived line rolled up from the gift
tables (see below).

The database is the sole authority for these lines: `reconcile_derived_lines`
(see [Reconcile](#reconcile)) creates, updates, and removes them from triggers on
every roll-up source, so no client maintains them. Their lifecycle, amount, and
one-line-per-breakdown mapping are trigger-enforced rather than constraint-enforced
— see [`breakdowns.md`](breakdowns.md).

### Gift tables

The bespoke gift planner: plan a spend per **recipient × occasion**, then record
the actual purchases against it. The reconcile pass rolls these tables up directly
into the gift budget lines (`budget_line.is_gift_line`, partitioned by
`gift_recipient_member_id`) with no breakdown row. All four
tables are household-scoped under the ledger's RLS, with composite foreign keys on
`(id, household_id)` that keep every reference inside the household. A gift's
agreed budget is shared, but its purchases are private from the recipient when the
recipient is a household member (see **Private gifts** below).

- **gift_recipient** — a named person the household budgets gifts for.
  - `id`, `household_id`, `name`, `member_id` (nullable), `created_at`,
    `updated_at`. Unique on `(id, household_id)`.
  - `member_id`, when set, links the recipient to a household member: the
    recipient *is* that member, and their gift purchases are hidden from them.
    Null is an external person, fully shared. Composite foreign key
    `(member_id, household_id)` → `members` `on delete cascade`, and a partial
    unique index on `(household_id, member_id) where member_id is not null` keeps
    it one recipient per member.
  - **Every household member is a permanent recipient.** An AFTER INSERT trigger
    on `members` (`add_member_gift_recipient`, `SECURITY DEFINER` so it bypasses
    the insert RLS on whichever path added the member) auto-creates the member's
    recipient, and the `on delete cascade` FK removes it with the member — a
    member recipient exists iff the member does. A `BEFORE UPDATE` guard
    (`prevent_member_recipient_edit`) rejects edits to any recipient with a
    non-null `member_id`, so a member recipient is never renamed or relinked;
    DELETE is left unguarded so the cascade can fire. Adding a recipient by hand
    is therefore for external people only.
- **gift_occasion** — a named gifting occasion with an optional date.
  - `id`, `household_id`, `name`, `occasion_date` (nullable), `created_at`,
    `updated_at`. Unique on `(id, household_id)`. Recurrence/year-scoping is out
    of scope for v1 — a named occasion plus an optional date.
- **gift_budget** — one planned amount per recipient × occasion.
  - `id`, `household_id`, `recipient_id`, `occasion_id`,
    `budgeted_amount_cents` (default 0, ≥ 0), `event_date` (nullable),
    `created_at`, `updated_at`.
  - `event_date` overrides the occasion's shared `occasion_date` for this
    pairing: a birthday falls on a different date for each recipient, so the
    specific date belongs on the pairing. The effective date is
    `event_date ?? occasion.occasion_date`.
  - Composite foreign keys `(recipient_id, household_id)` → `gift_recipient` and
    `(occasion_id, household_id)` → `gift_occasion`, both `on delete cascade`.
    Unique on `(recipient_id, occasion_id)` and on `(id, household_id)`.
- **gift_discretionary_budget** — the household's single ad hoc gift buffer: a
  planned amount not linked to any recipient's or occasion's `gift_budget`.
  - `id`, `household_id` (`unique`, so exactly one row per household),
    `budgeted_amount_cents` (default 0, ≥ 0), `created_at`, `updated_at`. Unique
    on `(id, household_id)`.
  - Created lazily on first edit — a household with no ad hoc spend planned has
    no row at all, read client-side as a zero budget.
  - Its amount folds into the external ("Gifts (others)") derived line rather
    than minting a line of its own (see **Reconcile** below): a household-wide
    buffer partitioned no differently from an external recipient's budgets.
- **gift_purchase** — an actual purchase assigned to a `gift_budget`, an ad
  hoc one assigned to the household's `gift_discretionary_budget` instead, or
  an unassigned one awaiting either.
  - `id`, `household_id`, `gift_budget_id` (nullable),
    `gift_discretionary_budget_id` (nullable), `recipient_id` (nullable),
    `amount_cents` (≥ 0), `description` (default `''`), `purchased_on`,
    `transaction_id` (nullable), `created_at`, `updated_at`.
  - `gift_budget_id`/`gift_discretionary_budget_id` are each nullable, and never
    both set (`gift_purchase_budget_not_both`): a purchase is budget-linked, ad
    hoc, or unassigned. Composite foreign keys
    `(gift_budget_id, household_id)` → `gift_budget` `on delete cascade` and
    `(gift_discretionary_budget_id, household_id)` → `gift_discretionary_budget`
    `on delete cascade`.
  - `recipient_id` optionally tags an ad hoc purchase with a `gift_recipient`,
    for record-keeping only — it carries no budget of its own, so it may be set
    only alongside `gift_discretionary_budget_id`
    (`gift_purchase_recipient_requires_discretionary`); a budget-linked
    purchase's recipient is already implied by its `gift_budget.recipient_id`.
    Composite foreign key `(recipient_id, household_id)` → `gift_recipient`
    `on delete set null` on that column alone, so removing the tagged recipient
    leaves the purchase standing, untagged.
  - `transaction_id` is the synced Up transaction the purchase was linked from,
    null for a hand-entered one. Composite foreign key
    `(transaction_id, household_id)` → `transactions`, `on delete set null` on
    that column alone, so losing the transaction leaves the purchase standing as
    a hand-entered one. Several purchases may share a transaction: they are the
    **portions of one split payment**, each counting against its own gift
    budget, the buffer, or nothing, and together they add up to the
    transaction's magnitude (`gift_purchase_transaction_total`, a deferred
    constraint trigger checked at commit, SECURITY DEFINER so it counts a portion
    hidden from the writer; it raises the fixed `gift_split_mismatch`). A
    transaction any purchase links is claimed in full, so it leaves the candidate
    inbox; whatever is not yet anyone's gift is an unassigned portion. `up-sync`
    holds a linked purchase's `amount_cents` to its transaction's magnitude — a
    hold settles at whatever the merchant finally charges — scaling several
    portions in proportion, rounded down with the leftover cents on the largest,
    while descriptions and dates stay as the household set them.
  - `split_gift_purchase(p_purchase_id, p_portions jsonb)` (SECURITY INVOKER, so
    every write is under the policies below) replaces a purchase's split — every
    purchase sharing its transaction, or the purchase alone when hand-entered —
    with the given portions: one naming a purchase of the split by `id` updates
    it, one without adds a purchase on the same transaction and date, and a
    purchase of the split left out is deleted. The portions must add up to the
    split's total (`gift_split_mismatch`).
- **gift_transaction_dismissal** — a synced transaction the household marked "not
  a gift", keeping it out of the candidate inbox (Up files charity donations in
  the same category as gifts).
  - `id`, `household_id`, `transaction_id`, `created_at`, `updated_at`.
    `unique (transaction_id)`, and a composite foreign key
    `(transaction_id, household_id)` → `transactions` `on delete cascade`.
  - The blanket "household members manage" policy: the row names a transaction
    and nothing else, and the Gifts screen resolves it only by joining
    `transactions`, where the balance-visible gate applies — so a dismissal
    naming a co-member's private spending resolves, for the other partner, to no
    transaction at all. A dismissal cascades away with its transaction, which is
    right: once Up no longer reports the transaction in the gift category, it is
    not a candidate to dismiss.

**Private gifts.** `gift_recipient`, `gift_occasion`, `gift_budget`, and
`gift_discretionary_budget` carry the shared blanket "household members manage"
policy — the agreed budget is set together and a recipient may see their own
budgeted amount, and it still feeds the derived Gifts budget line and pay splits
unchanged. `gift_purchase` instead has per-command policies that branch on which
kind of purchase a row is, since `gift_budget_id` is nullable and
`null not in (...)` would otherwise evaluate to unknown — silently hiding and
blocking every ad hoc purchase:

- A budget-linked purchase (`gift_budget_id` not null) keeps the original check:
  `gift_budget_id not in (select hidden_gift_budget_ids_for_current_member())`.
  `hidden_gift_budget_ids_for_current_member()` is a `SECURITY DEFINER` helper
  returning the gift-budget ids whose recipient is linked to one of the caller's
  members (mirroring `visible_balance_account_ids`), so a member never reads and
  cannot log a purchase for their own surprise, while the buyer — any other
  member — sees and manages it normally.
- An ad hoc purchase (`gift_budget_id` null) is instead gated on its own
  optional `recipient_id` tag:
  `recipient_id is null or recipient_id not in (select hidden_gift_recipient_ids_for_current_member())`.
  `hidden_gift_recipient_ids_for_current_member()` mirrors the budget helper,
  returning the `gift_recipient` ids linked to one of the caller's members, so a
  member never reads and cannot log an ad hoc purchase tagged to their own
  recipient; an untagged purchase, or one tagged to the other member or an
  external recipient, is visible to both.

`SELECT`/`UPDATE`/`DELETE`/`INSERT` all carry the same branch (plus household
membership).

The card spend behind such a purchase is withheld too, so the claim cannot leak
through the ledger: the `transactions` `SELECT` and `DELETE` policies, and
`review_transaction`, also require `id not in (select hidden_gift_transaction_ids_for_current_member())`
— the transactions named by purchases against the caller's own gifts. Whichever
account paid for it, a transaction the household has claimed as a gift for you is
not yours to read, so the candidate inbox cannot offer you your own present. Spend
claimed for an external recipient, and unclaimed spend, stay under the
balance-visible rule alone.

## Ledger

`accounts` is populated by the `up-sync` edge function from every Up account the
member can see — savers, spending accounts, and home loans alike — and by
`openfeed-sync` from the accounts a member shares through openfeed (see the Up and
openfeed integrations in [`architecture.md`](architecture.md)); a savings goal links to one
via `savings_goal.linked_account_id`. `transactions` holds every Up transaction
`up-sync` polls, which the Gifts screen links purchases from and members annotate
and review — openfeed syncs accounts and balances only, never transactions. Manual
entry and spending-plan reconciliation are a later phase, so `categories` — the
household's own taxonomy — stays unpopulated and a synced row's `category_id` is
null; Up's own taxonomy is mirrored in `up_category`.

- **accounts** — an identity-only bank or savings account; its balance lives in
  `account_balance`.
  - `id`, `household_id`, `owner_member_id` (nullable = joint), `name`,
    `source_name` (nullable — the bank's name for an openfeed account; `name`
    differs from it only when the member has renamed the account),
    `institution_name` (nullable — the bank an openfeed account comes from, shown as its
    source),
    `type` (`transaction` | `savings` | `credit` | `offset` | `other` |
    `home_loan` — a home loan synced from Up; net worth reads its balance as a
    liability and the routing surface excludes it),
    `source` (`up` | `manual` | `openfeed`), `external_id`,
    `currency` (default `AUD`), `exclude_from_net_worth` (default `false` — a
    shared, household-wide flag that drops the account from net-worth totals
    only, leaving retirement projection and budgeting untouched),
    `deleted_from_source_at` (nullable — set by `up-sync` or `openfeed-sync`
    when the source stops
    reporting a still-referenced account, cleared if it reappears; the PWA shows
    such an account as "Deleted at source"), `ledger_resync_pending` (default
    `false` — when set, `up-sync`'s next ledger pass for the account re-reads
    from the history start, re-landing every row, and clears it),
    `ledger_read_through` (nullable — how far the ledger pass has read the
    account: the newest Up `createdAt`, landed or not, or the end of the last
    history window; the next pass resumes a day behind
    it, and null backfills),
    `ledger_caught_up` (default `false` — whether the ledger pass has read the
    account up to the present, false while older history windows remain),
    `created_at`, `updated_at`.
  - `unique (household_id, source, external_id)` is the sync's dedupe key: a joint
    account seen by both partners collapses to one shared row in their household,
    and partners in separate households each hold their own copy.
    `unique (id, household_id)` lets the balance, goal, split, and routing
    references composite-FK an account without leaving the household.
  - **Identity privacy.** SELECT spans both account surfaces' rules: a member
    reads the identity of shared/joint accounts (`owner_member_id` null), their
    own accounts, any member's `transaction` account (so a co-member's spending
    can be named for routing), and any household super account (retirement stays
    joint). A co-member's plain saver stays invisible. Inserts, updates, and
    deletes are limited to shared or self-owned rows. No balance column: a balance
    write goes through `account_balance`, gated separately.
- **account_balance** — one balance per account, keyed 1:1 by `account_id`
  (`on delete cascade`, plus a composite FK `(account_id, household_id)` →
  `accounts`).
  - `account_id`, `household_id`, `balance_cents` (bigint), `updated_at`.
  - Split out of `accounts` so the identity surface needs no SECURITY DEFINER
    view. `up-sync` keeps a saver's balance current; a linked savings goal reads
    its balance from here.
  - **Balance privacy.** RLS returns a balance only for the balance-visible set —
    shared/joint accounts, the caller's own, and household super accounts (those
    linked from a `super_profile`), identical to the `transactions` gate
    (`visible_balance_account_ids()`); a co-member's spending and savers are
    excluded, so their balance is never returned. Because linking an account as
    super shows it to the household, the `guard_account_link` trigger on
    `super_profile` refuses (`super_account_not_yours`) a member linking a
    co-member's account; a link the household already has can be saved again, so
    a co-member can edit the rest of the profile. `authenticated` holds
    `select`/`insert`/`update`/`delete`; `service_role` holds
    `select`/`insert`/`update` for the sync.
- **account_directory** (view) — an identity-only surface over `accounts` for
  budgeting and splits: `id`, `household_id`, `owner_member_id`, `name`, `type`,
  `source`, `deleted_from_source_at` — never a balance. It carries shared accounts, the caller's own
  accounts, and any member's `transaction` account, so a co-member's spending
  account can be named as a budget-line funding destination and summed into the
  pay split without exposing its balance; a co-member's savers and super accounts
  are absent, as is every `home_loan` account (a liability, never a routing
  destination — a joint one would otherwise pass the ownership rule). A plain
  invoker view (`security_invoker = on`): it reads under the caller's own
  `accounts` RLS, then narrows to the directory rule.
- **accounts_with_balance** (view) — account identity joined to its balance for
  the balance-visible set (shared, own, and household super accounts), exposing
  the account columns plus `balance_cents`. A plain invoker view
  (`security_invoker = on`): the `accounts` and `account_balance` policies both
  apply, and the inner join yields a row only where identity and balance are both
  visible, so a co-member's spending or saver balance never appears. Net worth,
  goal balances, and super balances read from here.
- **openfeed_connection** — a member's openfeed connection, covering every bank they
  share (see [`openfeed-ingestion.md`](openfeed-ingestion.md)).
  - `member_id` (primary key, `on delete cascade`), `status` (`active` | `paused` |
    `needs_reconnect`), `institution_names`, `balances_unavailable` (shared accounts the
    last sync read no balance for), `last_synced_at`, `grant_id`, `lease_id`,
    `lease_expires_at`, `created_at`, `updated_at`.
  - Household members can `select` every column but `grant_id` and the lease, so a client
    names its columns. Every write goes through the RPCs below.
- **openfeed_pending_connection** — a connection attempt between leaving for openfeed and
  coming back: `member_id` (primary key), `stage` (`authorize` | `consent`), `state`,
  `code_verifier`, `redirect_uri`, `replaces_grant_id`, `expires_at`. No client access.
- **transactions** — a single ledger entry.
  - `id`, `household_id`, `account_id`, `member_id` (nullable, attribution),
    `category_id` (nullable), `external_category` (nullable),
    `external_category_since`, `external_parent_category`, `posted_at` (when
    the payment was made — Up's `createdAt`, unmoved by settlement),
    `amount_cents` (signed, negative = outflow), `description`,
    `kind` (`income` | `expense` | `transfer`),
    `status` (`pending` | `settled`), `source` (`up` | `manual`),
    `external_id` (dedupe key), `is_categorizable`, `transaction_type`,
    `deep_link_url`, `up_message`, `up_note`, `performing_customer_name`,
    `notes`, `reviewed_at`, `reviewed_by_member_id` (nullable,
    `(reviewed_by_member_id, household_id)` → `members`, `on delete set null`),
    `category_flagged_wrong_at`, `category_flagged_wrong_by_member_id` (nullable,
    `(category_flagged_wrong_by_member_id, household_id)` → `members`,
    `on delete set null`), `covered_from_account_id` (nullable,
    `(covered_from_account_id, household_id)` → `accounts`, `on delete set
    null`), `created_at`, `updated_at`.
    `unique (household_id, source, external_id)` is the sync's dedupe key, and
    `unique (id, household_id)` lets a gift purchase or dismissal reference a
    transaction without leaving the household.
  - `external_category` is the category the *source* assigned (Up's child
    category, e.g. `gifts-and-charity`), and `external_parent_category` its
    parent — as distinct from `category_id`, which points at the household's own
    (unpopulated) taxonomy. `external_category_since` is when the sync first saw
    the row carry its current `external_category` (its insert, or the sync that
    saw it change), which is when a gift candidate arrived.
  - The Up-side columns mirror Up's own attributes: `is_categorizable`
    (false for a transfer), `transaction_type`, `deep_link_url` (the `up://`
    link), `up_message` (a transfer's message), `up_note` (the owner's note in
    the Up app), and `performing_customer_name` (the cardholder, telling 2Up
    partners apart). A transaction naming a `transferAccount` lands as
    `kind = 'transfer'`.
  - `notes`, `reviewed_at`, and `reviewed_by_member_id` are the household's own:
    the sync never writes them on update, and on insert sets only `reviewed_at`
    (to now, for Up `Salary`, `Interest` and `Transfer` transactions, leaving
    `reviewed_by_member_id` null). A member sets the note and confirms the
    transaction through `review_transaction` (see **RPCs**); `reviewed_at` null
    means the transaction awaits review when it is categorisable. A
    joint-account transaction is one row shared by a household's members, so its
    note and review are shared with both partners there, the last write winning.
  - `category_flagged_wrong_at` and `category_flagged_wrong_by_member_id` are
    the wrong-category flag, also the household's own and never set by the sync:
    a member flags the Up category wrong through `flag_transaction_category`
    (the review notification's Wrong category), which leaves the category and
    the transaction unreviewed. It is distinct from "not yet reviewed": a
    flagged row awaits review and is known to be miscategorised. The
    `clear_category_flag_on_category_change` trigger (`before update of
    external_category`) clears it whenever the category changes, whichever path
    writes it (`set_up_transaction_category` for `up-categorise`, or a sync
    picking up a change made in Up), and `review_transaction` clears it when it
    marks the transaction reviewed.
  - RLS gates each transaction to the balance-visible account set, so a member
    reads and writes transactions only on accounts whose balance they can see: a
    co-member's spending account is outside that set, so their gift-category spend
    never reaches the other partner's inbox, while a joint (2Up) account's spend
    reaches both. `SELECT` and `DELETE` add the gift gate on top, excluding
    `hidden_gift_transaction_ids_for_current_member()` so a transaction claimed as
    a gift for the caller is withheld from them (see **Private gifts**). `INSERT`
    carries the account gate alone — a row being created cannot yet be claimed by
    any purchase. `authenticated` holds no `UPDATE` grant and there is no update
    policy: `review_transaction`, `flag_transaction_category` and
    `answer_backfill_review` are the only client writes to an existing row, so
    a synced amount, account, or id stays as the sync wrote it.
  - Attribution mirrors the account: `member_id` is the resolved account's
    `owner_member_id`, null for a joint account. A synced transaction whose
    account is absent from `accounts` is skipped rather than landed.
  - `covered_from_account_id` is the saver Up covered the purchase from, set
    only by `resolve_up_covers` from `up_cover`; null when uncovered or the
    cover was undone. A spend rule's account condition matches the purchase on
    this account; its default, visibility and attribution keep `account_id`.
- **up_cover** — Up's covers on a spending account, which are never landed as
  transactions (see
  [`up-ledger-sync.md`](up-ledger-sync.md#automatic-transfers)).
  - `external_id` (Up's id) and `household_id` (together the primary key), `account_id` (the
    spending account, composite FK → `accounts`, `on delete cascade`),
    `from_external_account_id` (Up's id for the saver), `amount_cents` (as Up
    signs it on the spending account: positive for `Cover from …`, negative for
    `Undo Cover from …`), `posted_at` (Up's `createdAt`), `transaction_id`
    (nullable, composite FK → `transactions`, `on delete set null`: the purchase
    the pairing covered, or for an undo uncovered).
  - Service-role only through SECURITY DEFINER RPCs: RLS is on with no policy
    and no role holds a grant.
- **categories** — hierarchical income/expense taxonomy.
  - `id`, `household_id`, `parent_id` (nullable, self-referential), `name`,
    `kind` (`income` | `expense`), `is_archived`, `created_at`, `updated_at`.
- **up_category** — Up's category taxonomy, shared by every household.
  - `id` (Up's category id, e.g. `restaurants-and-cafes`), `name`, `parent_id`
    (nullable, self-referential; null for a parent category). Only a child is
    assignable to a transaction.
  - `up-sync` refreshes it from Up's `GET /categories` once per run through
    `sync_up_categories`; `authenticated` can `select` every row and write none.
- **up_webhook** — the Up webhook each connected member registered.
  - `member_id` (primary key, `on delete cascade` from `members`), `webhook_id`
    (Up's id, for replacing or deleting it), `created_at`. Its secret lives in
    Vault, never here.
  - Server-only: no `authenticated` grant or policy; `service_role` holds
    `select` and writes through `store_up_webhook` / `clear_up_webhook`.

## Spend allocation

Where each transaction's spend counts: a **target**, which is a budget line
(`target_kind = 'budget_line'`), a member's allowance (`'allowance'`, keyed by
`allowance_member_id`), or Not budgeted (`'not_budgeted'`). Resolution, first
that applies:

1. a member's choice, or a suggestion a member confirmed (`transaction_allocation`);
2. the household's rules, under the rule versions in force at the transaction's
   `posted_at`, first match by `sort_order`;
3. a budget item's implicit rule from its own details (`item_spend_rules`):
   the payee contains its name, ignoring case, the absolute amount is within
   10% of its `amount_cents` (inclusive), and, when it has a
   `destination_account_id`, the spend is on or covered from that account; several matches
   pick the longest name, then the amount closest to the spend, then the
   lowest item id;
4. an unconfirmed suggestion (`transaction_allocation`);
5. the default: spend from an account a member owns counts toward their
   allowance's `remainder_budget_line_id` line while it is live and no other
   member had joined (`members.created_at`) by its posting, else, in a
   household with more than one member, toward that member's allowance;
   anything else toward the `household_default_budget_line` row in force on its
   local posting day, or Not budgeted while there is none.

A rule, item's details, suggestion, or default counts toward a budget line only on the days the
line is active (`[starts_on, retired_on)`, see `budget_line`): a rule whose line
is inactive on the transaction's day does not match, so the next rule is tried;
a default whose line is inactive that day counts as Not budgeted. A member
choice is refused for a transaction posted outside the line's lifespan, and a
choice already made keeps pointing at the line whatever its lifespan.

Only choices and suggestions are stored. Rule and default resolution is computed
live by `spend_resolution` (see RPCs), a pure function of the transaction, the
rule versions, and the default item, so a transaction that settles, is
re-priced, or gains a note re-resolves on the next read with nothing to
re-check or keep in step. Versioning keeps that stable: every rule change applies
from a moment on, so earlier transactions keep resolving as they did. A spend
transaction is any but `kind = 'transfer'`, except uncategorised income; pending
ones count.

- **spend_rule** — a household rule's identity and target.
  - `id`, `household_id`, `target_kind`, `budget_line_id` (nullable, composite
    FK → `budget_line`, `on delete cascade`), `allowance_member_id` (nullable,
    composite FK → `member_allowance (member_id, household_id)`,
    `on delete cascade`), `created_at`. `spend_rule_target` holds each kind to
    its own column. The target is fixed: sending a rule's matches elsewhere is a
    new rule, the old one retired from the same moment.
- **spend_rule_version** — a rule's conditions and order over time.
  - `rule_id`, `version` (together the primary key; numbers only grow),
    `household_id`, `valid_from`, `valid_until` (nullable; in force on
    `[valid_from, valid_until)`, at most one open version per rule — its current
    one), `sort_order` (ascending, ties broken by the rule's `created_at`),
    `created_at`, and the conditions, ANDed, at least one set
    (`spend_rule_version_condition`):
    `description_pattern` + `description_match` (`contains` | `equals`,
    case-insensitive, on the description — the payee Up shows; Up exposes no
    counterparty BSB or account), `up_category_ids` (`text[]`, the Up category
    is one of), `account_ids` (`uuid[]`, the account is one of, a covered
    purchase reading as its `covered_from_account_id`), `amount_cents`
    (exact) or `amount_min_cents` / `amount_max_cents` (inclusive range), all
    positive and compared with the transaction's absolute amount so a refund
    matches the rule its purchase did, and `text_pattern` (contained,
    case-insensitively, in `up_message`, `up_note`, or `notes`). Patterns are
    stored trimmed.
- **transaction_allocation** — member choices and suggestions.
  - `id`, `household_id`, `transaction_id` (composite FK → `transactions`,
    `on delete cascade`), `target_kind`, `budget_line_id`, `allowance_member_id`
    (as on `spend_rule`, both `on delete cascade`), `amount_cents`, `origin`
    (`member_choice` | `confirmed_suggestion` | `suggestion`), `member_id`
    (nullable: who chose or confirmed; null for an unconfirmed suggestion),
    `created_at`.
  - One set per transaction, of one origin, its rows the spend's sign and
    summing to the spend (the negated `amount_cents`; a suggestion is a single
    row): split-capable, though every writer allocates a whole transaction. The
    `check_transaction_allocation` constraint trigger (deferred) holds this. A
    set losing any row is discarded whole (`discard_transaction_allocation_set`),
    so a removed derived line or member returns the transaction to rule and
    default resolution (a manual line with an allocation has counted spend, so
    it is retired rather than deleted), and a set follows its transaction when the sync re-prices it
    (`follow_transaction_allocation_amount`, the remainder on its largest row).
    Nothing writes suggestions yet.
- **current_spend_rules** (view) — each live rule at its current version: the
  `spend_rule` columns, the current version's columns, and `first_valid_from`
  (the earliest posting time it applies to). A plain invoker view.
- **item_spend_rules** (view) — each budget item's implicit rule, derived live
  from every manual (`breakdown_id` null, `is_gift_line` false) `needs`,
  `wants` or `discretionary` line with a non-blank name and a positive amount:
  `budget_line_id`, `household_id`, `description_pattern` (the trimmed name),
  `amount_cents`, `amount_min_cents` / `amount_max_cents` (90% rounded up and
  110% rounded down), `account_id` (the funding account, nullable),
  `allowance_member_id`, `starts_on`, `retired_on`. Nothing is stored or
  versioned, so a rule follows its item's current details. An invoker view
  under the `budget_line` policy, so a co-member's allowance-drawn items'
  rules are not listed; `household_spend_resolution` reads it past the policy,
  as it reads explicit rules.
- **Privacy.** A rule, or an allocation, targeting an allowance or a line drawn
  from one is its member's alone: `visible_spend_rule_ids()` (SECURITY DEFINER)
  gates both rule tables, and `transaction_allocation`'s policy adds the
  `transactions` and `budget_line` policies. Every table is `select`-only for
  `authenticated`; writes go through the RPCs, which hold the versioning and
  allocation invariants.

## Pay splits

Each budget line routes to the Up account that funds it via
`budget_line.destination_account_id`; the Pay splits tab sums those into a recommended pay split per account for the household's next pay. Up exposes no pay-split API, so the household
sets the split in Up by hand and confirms the amount app-side. See
[`pay-splits.md`](pay-splits.md).

- **pay_split** — the split the household has confirmed as set in Up for one account.
  - `id`, `household_id`, `account_id`, `confirmed_fortnightly_cents`,
    `confirmed_cadence`, `confirmed_cents`, `confirmed_at`, `created_at`, `updated_at`.
  - `confirmed_cadence` (weekly, fortnightly or monthly) is the pay cycle the split was
    confirmed for and `confirmed_cents` its amount on it, null when fortnightly.
    `confirmed_fortnightly_cents` is always a fortnightly amount: the confirmed one, or
    its equivalent. Readers take `confirmed_cents ?? confirmed_fortnightly_cents` with
    the cadence.
  - `confirm_pay_split(p_account_id, p_cents, p_cadence)` records all three, raising
    `pay_split_cadence_invalid` for another cadence. Updating
    `confirmed_fortnightly_cents` directly makes the row a fortnightly confirmation
    (the `fortnightly_confirmation` trigger).
  - `unique (household_id, account_id)` keeps it one-per-account; composite FK
    `(account_id, household_id)` → `accounts` `on delete cascade`. `service_role` holds `select`,
    for `notify-eval`. The Pay splits tab
    compares the recommendation against this to surface drift and offer a Confirm.

## Push notifications

- **push_subscription** — one Web Push subscription per opted-in device, owned by
  the member whose device it is.
  - `id`, `household_id`, `member_id`, `endpoint`, `p256dh`, `auth`,
    `created_at`, `updated_at`.
  - `endpoint` is the push service URL that identifies the device, `unique` so a
    re-subscribing device upserts `on conflict (endpoint)` instead of
    accumulating rows. `p256dh` (the subscription's P-256 public key) and `auth`
    (its auth secret) are the base64url values the aes128gcm payload encryption
    derives from. Composite FK `(member_id, household_id)` → `members`
    `on delete cascade`; indexed on `(household_id)` and `(member_id, household_id)`.
  - **RLS is own-member-only, not household-wide** — the sole exception to the
    shared-planning-data rule. An endpoint is a bearer capability to push to
    someone's phone, so all four commands are gated on
    `member_id in (select current_member_ids())` on top of household membership:
    a member cannot read, delete, or reassign a co-member's device row, and an
    upsert onto a co-member's endpoint fails rather than taking the device over.
  - `authenticated` holds all four grants; `service_role` holds only `select` (to
    send) and `delete` (to prune the endpoints a push service reports gone). It
    never inserts one — only a device's own browser mints a subscription.

- **apns_device** — one APNs device token per native-app install, owned by the
  member signed in on it.
  - `id`, `household_id`, `member_id`, `token`, `environment`, `created_at`,
    `updated_at`.
  - `token` is the hex APNs device token that identifies the install, `unique` so
    a re-registering device refreshes its row. `environment` is `sandbox` or
    `production` (a check constraint): the APNs host the token belongs to, since a
    development-signed build's token is refused by the production host and the
    reverse. Composite FK `(member_id, household_id)` → `members`
    `on delete cascade`; indexed on `(household_id)` and `(member_id, household_id)`.
  - **RLS is own-member-only**, exactly as for `push_subscription`: four
    per-command policies gated on `current_member_ids()` on top of household
    membership. `authenticated` holds all four grants; `service_role` holds
    `select` (to send) and `delete` (to prune dead tokens), never an insert.
  - The app registers through `register_apns_device(p_token, p_environment)`
    (`SECURITY DEFINER`, granted to `authenticated`), which upserts on `token` for
    the caller's own member and reassigns a token that last belonged to another
    member, so an install that changes accounts stops notifying the previous
    one. The app deletes its own row on sign-out.

- **notification_preference** — one member's on/off choice for one notification
  trigger, the same own-member boundary as `push_subscription`.
  - `id`, `household_id`, `member_id`, `trigger`, `enabled` (`not null default
    true`), `threshold_cents`, `created_at`, `updated_at`. `unique (member_id, trigger)`; an absent
    row means the trigger is on, so a member who never opens the settings
    receives every trigger — except `transaction_review`, which is opt-in: an
    absent row means off. Composite FK `(member_id, household_id)` → `members`
    `on delete cascade`.
  - `trigger` is the `notification_trigger` enum: `buffer_negative`,
    `goal_eta_slipped`, `temporary_item_expiring`, `fy_boundary`,
    `gift_purchase_unassigned`, `gift_candidate_new`, `up_disconnected`,
    `transaction_review`, `account_balance_low`, `pay_split_change`. Each but `up_disconnected` is a
    per-trigger toggle on the Notifications settings page
    (`useNotificationPreferences`), shown once a device is subscribed or the page
    is running in the native app.
  - `threshold_cents` is the balance an account must fall below for
    `account_balance_low` to notify the member; null means $100.00. The
    `notification_preference_threshold` check holds it positive, and null for
    every other trigger.
  - RLS is own-member-only (four per-command policies gated on
    `current_member_ids()`), like `push_subscription`. `authenticated` holds all
    four grants; `service_role` holds `select` alone — the evaluator reads
    preferences and never writes one.

- **notification_log** — the notifiers' dedupe ledger: one row per push
  `notify-eval`, `up-sync` or `up-webhook` sent.
  - `id`, `household_id`, `member_id`, `trigger`, `dedupe_key`, `sent_at`
    (`default now()`). `unique (member_id, trigger, dedupe_key)` is the dedupe —
    a key already present (within the trigger's re-notify window) is not re-sent.
    Composite FK `(member_id, household_id)` → `members` `on delete cascade`;
    indexed on `(household_id)` and `(member_id, trigger, sent_at)`.
  - `dedupe_key` per trigger: the financial year for `buffer_negative`
    (re-notified after 14 days) and `fy_boundary`, `<goal_id>:<target_date>` for
    `goal_eta_slipped`, the budget line id for `temporary_item_expiring`, the purchase id for
    `gift_purchase_unassigned`, the transaction id for `gift_candidate_new` and
    `transaction_review`, `<member_id>:<failed_at>` for `up_disconnected`, and the account id for
    `account_balance_low`, whose row is deleted once the balance recovers, and
    `<next payday>:<dated changes>` for `pay_split_change`. A
    send logged twice by concurrent notifiers keeps the first row.
  - RLS is enabled with **no `authenticated` policy and no `authenticated`
    grant** — a member sees that a notification arrived, never the ledger.
    `service_role` holds `select`, `insert` and `delete`.

## Storage buckets

Files live in **private** Supabase Storage buckets, never public. Every object key
starts with the owning `<household_id>` as its first path segment, and a
`for all to authenticated` policy on `storage.objects` matches that segment against
`household_ids_for_current_user()` — the same membership boundary as the tables,
applied to the files.

- **receipts** — deduction receipts, keyed
  `<household_id>/<deduction_id>/<file>`; the row is `deduction_receipt`. Also
  holds trade documents, keyed `<household_id>/<document_id>/<file>`; the row is
  `trade_document`.
- **payslips** — attached payslip documents, keyed
  `<household_id>/<payslip_id>/<file>`; the key is `payslip.file_path`.

A member leaving their household takes their files with them: `leave_household`
rewrites the keys it moves to the new household's prefix and the
`leave-household` edge function moves each object there with the service role.

**Any type of file** is accepted in both buckets — a Word or Excel document, a
saved email, a HEIC photo, plain text — up to **25 MiB** (the buckets'
`file_size_limit`, which the PWA also checks before it uploads). The `<file>`
segment is the original name reduced to letters, digits, dots, dashes, and
underscores behind a generated uuid, so no name a device produces is rejected as a
key. The file's extension alone decides how it is treated, in the PWA
(`lib/uploadFile.ts`) and in the edge functions (`_shared/fileType.ts`): a PDF,
JPEG, PNG, GIF, or WebP is stored under its own content type, shown inline when
opened, and read by the extraction functions; every other type is stored as
`application/octet-stream` and opened as a forced download, so HTML or SVG is
never rendered. A HEIC/HEIF photo is re-encoded as JPEG in the browser where it
can decode it, and otherwise kept as is. Extraction is skipped for a type the
model cannot read: the file is still stored and attached.

## RPCs

Membership and invites run through `SECURITY DEFINER` functions so a
not-yet-member can act past RLS in the narrow ways allowed:

- `create_household(name, member_name)` — create a household and enrol the
  caller as its first member.
- `join_household(code, member_name)` — enrol the caller via an active,
  unexpired invite code, then consume the code.
- `leave_household()` → `jsonb` — move the caller's member, keeping its id, and
  everything they own into a new household named `<name>'s household` (the
  trimmed name cut to 88 characters so it fits `households_name_valid`, or
  `Household` for a blank name) with the old one's timezone, returning
  `{ household_id, files }`. Refused for the household's only member (`household_sole_member`) and for a caller with no
  household (`not_a_member`); called by the `leave-household` edge function,
  which then moves each listed file (`{ bucket, from, to }`) in Storage with the
  service role, the path columns already naming the new prefix. Per table:
  - **Moves:** `members`; the member's `inflows`, `tax_profile`, `help_debt`,
    `super_profile`, `super_contribution`, `payslip` and `payslip_line`,
    `deduction_group`, `deduction` and `deduction_receipt`, `equity_grant` with
    its `equity_exercise` and `equity_sale`, `trade`, and a `trade_document`
    only their trades read from; their own `accounts` (and an ownerless super
    account only their `super_profile` links) with `account_balance`,
    `transactions`, and `up_cover`; their `member_allowance`, its drawn
    `budget_line`s, and the `spend_rule`s (with versions) targeting either;
    `transaction_allocation` where the transaction and its target move
    together; `notification_preference`, `notification_log`,
    `push_subscription`, and `apns_device`. The Up token,
    webhook, `up_webhook` row, and `openfeed_connection` with its token are keyed by
    member and follow it. A
    household pay account that is theirs or joint becomes the new household's.
  - **Copies:** each other joint (ownerless) account, under new ids, with its
    `account_balance`, `transactions` (keeping notes, the review and flag dates,
    and covers), `up_cover`, `gift_transaction_dismissal`s,
    `transaction_allocation` sets aimed at the member's allowance or items, and
    linked `savings_goal`s (`managed_by` kept only while the member has Up
    connected). A copy drops the household's `category_id` and names no
    co-member. A transaction claimed as a gift hidden from the member
    (`hidden_gift_transaction_ids_for_current_member`) is left out, so leaving
    never reveals one. The member's own references (a deduction's transaction, a
    super profile's or allowance's account, a transaction's
    `covered_from_account_id`, the pay account) point at the copies. `up-sync`
    adopts a copy by its `(household_id, source, external_id)`.
  - **Splits:** in a two-member household each joint inflow becomes an
    ordinary inflow per partner at the share `member_split_percent` assesses
    them (the primary's share rounded half up, as `splitByPercent`): the
    member's moves, the other's stays; a share of nothing leaves no inflow.
    With more members a joint inflow already reads as its primary's alone and
    follows them.
  - **Goals:** those with the member's `owner_member_id` move with their savers;
    budget lines left behind that funded one lose the link.
  - **Stays, no longer naming the member:** the shared plan (`budget_line`,
    `breakdown`, every other `savings_goal`, gift tables, `wishlist_item`,
    `categories`, `household_default_budget_line`, `calendar_feed`,
    `share_grant`, the invite code) and joint accounts. The member's own
    `gift_recipient` becomes an external recipient of the same name holding the
    household's budgets and purchases for them (dropped when nothing names it),
    so their "Gifts for" line folds into the external line; a moved
    transaction's link from a `gift_purchase`, `deduction`, or `up_cover` is
    cleared, while its `gift_transaction_dismissal` moves with it; attribution to the
    member (`transactions.member_id`, `reviewed_by_member_id`,
    `category_flagged_wrong_by_member_id`, `transaction_allocation.member_id`,
    `super_contribution.contributor_member_id`, `wishlist_item.member_id`,
    `share_grant.created_by_member_id`) is cleared; and routing to a moved
    account (`pay_split` rows, `savings_goal.linked_account_id`,
    `budget_line.destination_account_id`, a co-member's
    `member_allowance.destination_account_id`, `super_profile.linked_account_id`,
    `transactions.covered_from_account_id`) is dropped. A moved row's own
    references into the household it left (a transaction's `category_id`, a
    payslip line's kept inflow) are cleared
    the same way.
  - **Discarded:** spend placed across the boundary — a moved transaction
    toward a shared item or a co-member's allowance, or a shared transaction
    toward the member's allowance or items (kept on their copy) — with the rest of its
    transaction's allocation set (`discard_transaction_allocation_set`).
  The new household's own member gift recipient is created, both
  households' derived lines are reconciled, and each household left with one
  member turns its allowance into plain items (`convert_sole_member_allowance`;
  the moved allowance forgets `remainder_budget_line_id` first).
- `create_invite_code()` — generate a single-use code (7-day expiry) for the
  caller's household.
- `revoke_invite_code()` — clear the caller's household's invite code.
- `set_household_pay_account(account_id)` — set (or, with null, clear) the
  caller's household `pay_account_id`. Rejects anything that is not a
  `type = 'transaction'` account in the caller's household, so households writes
  stay controlled without opening a broad column update.
- `review_transaction(p_transaction_id, p_note default null, p_reviewed default true) returns transactions`
  — with `flag_transaction_category` and `answer_backfill_review`, the only client
  write paths to `transactions`. Sets the note (null leaves it, blank clears it, anything else
  is stored trimmed) and the review state (true stamps `reviewed_at = now()` and
  the caller's member in the transaction's household and clears the
  wrong-category flag, false returns it to unreviewed, null leaves it),
  returning the row.
  It runs as its owner so a member cannot stamp a co-member as the reviewer, and
  re-applies the read policy's predicate itself — the balance-visible account set
  and the gift gate — raising `no_data_found` for a transaction the caller cannot
  see.
- `backfill_review_offer(p_from default null, p_to default null) returns table (transactions, first_on, last_on)`
  — how many backfilled transactions the caller can mark reviewed, and the first
  and last day they were made, within the inclusive range: unreviewed,
  categorisable, unflagged Up transactions the caller can see, first seen over 48
  hours after they were made and since the caller's last answer. Counts none
  while a connected account the caller can see still has history to read. Always
  one row.
- `answer_backfill_review(p_mark_reviewed, p_from default null, p_to default null) returns integer`
  — closes the caller's offer, stamping `backfill_review_answered_at`. True marks
  the offered transactions in the range reviewed by the caller's member, keeping
  their notes; false marks none. Returns how many it marked. Both read the rows
  through `backfilled_transactions_to_review()`, which runs as its owner,
  re-applies `review_transaction`'s visibility predicate and is granted to no
  client.
- `flag_transaction_category(p_transaction_id) returns transactions` — flags the
  Up category wrong: stamps `category_flagged_wrong_at = now()` and the caller's
  member and returns the transaction to unreviewed, leaving the category and
  note, returning the row. Runs as its owner and re-applies the same visibility
  predicate as `review_transaction`, raising `no_data_found` for a transaction
  the caller cannot see.
- `household_ids_for_current_user()` — the households the caller belongs to;
  the basis for every RLS policy.
- `current_member_ids()`, `household_super_account_ids()`, and
  `visible_balance_account_ids()` — the SECURITY DEFINER helpers behind per-account
  balance privacy: the caller's member ids, the household's super-linked account
  ids, and the account ids whose balance the caller may see (shared, own, or
  super) — the last gating the `account_balance` and `transactions` policies
  without recursing through the `accounts` policies.
- `hidden_gift_budget_ids_for_current_member()` — the SECURITY DEFINER helper
  behind private gifts: the gift-budget ids whose recipient is linked to one of
  the caller's members, gating the `gift_purchase` policies so a member never sees
  or logs a purchase for a gift meant for them.
- `hidden_gift_transaction_ids_for_current_member()` — its ledger counterpart: the
  transactions named by any purchase for the caller (against those same gift
  budgets, or ad hoc and tagged to the caller's recipient), so a payment split
  across gifts is withheld from each member one of its portions is for while its
  other portions stay readable to them, gating the
  `transactions` read and delete policies and `review_transaction` so the card spend behind a gift
  meant for the caller is withheld from them. SECURITY DEFINER precisely because
  the caller cannot read those `gift_purchase` rows themselves.

One RPC is a plain **invoker** function, elevating nothing: it exists for the
transaction, not for the privileges.

- `upsert_payslip_with_lines(payslip jsonb, lines jsonb) returns uuid` — writes
  one payslip and replaces its whole `payslip_line` set — earnings and tax lines
  alike, a line payload omitting `kind` writing the earning an unqualified line is
  — in a single call, and so a single transaction. A slip and its lines are one thing the member saves, and
  saving them as two calls leaves the pair half-written whenever the second
  fails — worst of all on an edit, where the clearing delete lands and the insert
  does not, taking every line with it. Keyed on the id the client mints, so
  pressing Save again after a failure rewrites that same slip rather than adding
  a second one to inflate the year-to-date totals. Running as the caller is the
  point: the household policies on both tables gate every statement in it exactly
  as they gate a direct write, and `household_id` is not updatable on conflict,
  so a slip cannot be moved or hijacked across households.
- `create_deduction_with_receipt(deduction jsonb, receipt_path text default null) returns uuid`
  — writes one deduction and replaces its `deduction_receipt` row in a single
  call. Only the add-deduction flow uses it: the form lets a member pick the
  receipt file before the deduction exists, uploading it straight to Storage
  (which has no foreign key), so the id the form mints has to reach both tables
  in one transaction — `deduction_receipt.deduction_id` is a real,
  non-deferrable foreign key, so a receipt row cannot be inserted first. Keyed
  on that same id, so a retried save rewrites the deduction and replaces its
  receipt rather than duplicating either. It carries the deduction's `basis`
  and, on the distance and hours bases, its `distance_km` or `work_from_home_hours`; the group it is filed under
  (`group_id`); its work-use apportioning (`full_amount_cents`,
  `work_use_percent`); its `category`; and the `transaction_id` it was created from: the add form writes every new deduction through this
  function, so a column it does not name is one the add path cannot set, and a
  work-travel deduction, a grouped payment, or a part-claimed expense would
  otherwise save wrong or fail the apportioning constraint outright. A payload
  naming no basis writes `amount`; naming no work-use percentage writes 100 (the
  column's own default), and naming no `full_amount_cents` leaves it null for
  `snapshot_deduction_full_amount` to fill from `amount_cents` — the same
  BEFORE INSERT trigger a direct insert relies on. Running as the caller: the
  household policies on both tables gate every statement exactly as a direct
  write would, and `household_id` is not updatable on conflict. Editing an
  existing deduction never calls this RPC — its receipt, managed from the edit form, is attached, replaced
  (the row's `storage_path` repointed), or removed through the ordinary
  `deduction_receipt` insert, update, and delete path, since the deduction id is
  already real.

The Up token and VAPID RPCs are also `SECURITY DEFINER`, but granted to
`service_role` alone (not `authenticated`) — they are the only path to secrets
that live in Vault:

- `store_up_token(member_id, token, history_start)` — upsert the token into Vault
  under `up_token:<member_id>`, stamp `members.up_connected_at`, and set
  `members.up_history_start` (left as it is when null), flagging the accounts
  already read that the start reaches behind for a resync.
- `up_token_for_member(member_id)` — return the decrypted token (server-side
  sync only).
- `clear_up_token(member_id)` — delete the Vault secret and null
  `up_connected_at`.
- `store_up_webhook(member_id, webhook_id, secret)` — upsert the member's Up
  webhook secret into Vault under `up_webhook_secret:<member_id>` and its id
  into `up_webhook`, replacing any prior pair.
- `up_webhook_secret_for_member(member_id)` — return the decrypted webhook
  secret (`up-webhook`'s signature check only).
- `clear_up_webhook(member_id)` — delete the webhook secret and its
  `up_webhook` row.
- `upsert_accounts(rows jsonb)` — the `up-sync` dual-write:
  for each row, upserts the account identity into `accounts` (on `(household_id,
  source, external_id)`) and its balance into `account_balance` (on `account_id`) in
  one transaction, so identity and balance never diverge. Each row carries its
  own `source` as data, so the one RPC serves any
  source. Another household's copy of the same account is left untouched, so a
  member who has left a household gets their own copy of its joint Up account
  through their own token and never takes the one they left.
- `sync_up_transactions(p_household_id, p_rows jsonb)` → `table(id, inserted)`
  — `up-sync`'s transaction upsert: lands each row in the household on
  `(household_id, source, external_id)`, reporting whether it inserted it (`xmax = 0`). It
  never writes `notes`, the review columns, `category_id`, or `created_at`, restamps
  `external_category_since` only when the category changes, holds each linked
  `gift_purchase` to its transaction's amount (scaling a split's portions in
  proportion), and leaves another household's copy of a joint transaction
  alone.
- `delete_up_transactions(p_household_id, p_external_ids text[])` — deletes the
  household's named Up rows, the ones the gift rescan found Up no longer has,
  keeping any a `gift_purchase` links, and the `up_cover` rows of those ids,
  re-pairing the affected accounts' covers.
- `record_up_covers(p_household_id, p_account_id, p_rows jsonb)` — `up-sync`'s
  and `up-webhook`'s record of the covers read on one of the household's
  accounts (each row's `external_id`, `from_external_account_id`,
  `amount_cents`, `posted_at`), upserted on `external_id`, then
  `resolve_up_covers(p_account_id)`; with no rows it only re-pairs. An account
  outside the household is ignored.
- `resolve_up_covers(p_account_id)` — replays the account's covers oldest
  first: a cover takes the newest expense on the account of the equal and
  opposite amount created at or before it that no earlier cover holds, and an
  undo releases the newest cover of its amount from its saver; then sets each
  purchase's `covered_from_account_id` to match. Idempotent. Granted to no role.
- `sync_up_categories(p_rows jsonb)` — `up-sync`'s refresh of `up_category`:
  upserts every category, parents first; a category Up stops listing is kept.
- `set_up_transaction_category(p_transaction_id, p_category text)` → `boolean`
  — `up-categorise`'s record of a category written back to Up: sets an Up row's
  `external_category` and, from `up_category`, its `external_parent_category`,
  restamping `external_category_since` only on a change; false when no Up row
  has the id. Both are SECURITY DEFINER and `service_role`-only.
- `set_household_default_budget_line(p_budget_line_id, p_from date default null)`
  — set (or, with null, clear) the caller's household default item from local
  day `p_from` (today when null) on, superseding any later row;
  `default_budget_line_invalid` for a line outside the household, drawn from an
  allowance, retired, or starting after `p_from`.
- `set_household_pay_cycle(p_cadence, p_payday_anchor date default null, p_from date default null)`
  — change the caller's household pay cycle from local day `p_from` (today when
  null) on. It replaces a change made that day and any still to come, so at most
  one is pending; setting the cycle already in force only cancels those.
  `pay_cycle_cadence_invalid` for a cadence other than weekly, fortnightly or
  monthly; `pay_cycle_from_past` for a day before today.
- `retire_budget_line(p_budget_line_id, p_retire_on date default null, p_new_default_budget_line_id uuid default null)`
  — stops budgeting for a manual line the caller can manage from local day
  `p_retire_on` (today when null), which must fall after its start: every
  version of a rule targeting it ends at the start of that day (a rule left with
  none is removed) and `retired_on` is set. Spend already counted toward it
  stays. Where the line is the default on that day or later,
  `p_new_default_budget_line_id` becomes the default from that day. Errors:
  `budget_line_not_found`, `budget_line_derived`, `budget_line_retired`,
  `budget_line_retire_before_start`, `budget_line_default_replacement_required`,
  `default_budget_line_invalid`.
- `keep_budget_line(p_budget_line_id)` — keeps a manual line as it is: removes the
  change coming to it (the version whose `replaces_id` names it), or clears an end
  still to come, and reopens the rule versions that end closed. A Temporary line
  gets back the end it had (`replaced_retired_on`); a default handed to another line
  stays there. `retire_budget_line` and `change_budget_line_from` withdraw what was
  coming in the same way before writing their own, and deleting the coming version
  (`settle_deleted_budget_line`) has the same effect, while deleting a line takes the
  change coming to it along. Errors: `budget_line_not_found`, `budget_line_managed`,
  `budget_line_derived`, `budget_line_not_ending` (nothing is coming),
  `budget_line_retired` (already ended), `allowance_overdrawn`.
- `change_budget_line_from(p_budget_line_id, p_change_on, p_line_group, p_name, p_amount_cents, p_frequency, p_interval_count default null, p_details jsonb default '{}')`
  → `uuid` — changes a manual line from local day `p_change_on` (today when
  null): retires it that day and inserts its replacement starting that day with
  the given group, name, amount and cadence. `p_details` sets the replacement's
  `goal_id`, `destination_account_id`, `allowance_member_id` and
  `management_url` by key, JSON null clearing one; an absent key keeps the old
  line's value where the new group allows it (a funding account only on a line
  not drawn from an allowance). `foreign_currency` and `foreign_amount_cents`,
  given together, price the replacement in another currency (both null: in
  AUD); with neither given, the old line's foreign price carries over only when
  `p_amount_cents` is unchanged. Any other key raises
  `budget_line_change_details_invalid`. A given value the group cannot carry
  fails the `budget_line` checks, and the composite foreign keys hold each to
  the household. SECURITY DEFINER, so it holds the allowance policy itself: a
  line drawn from another member's allowance raises
  `budget_line_allowance_not_own`, and drawing the default item from one
  `default_budget_line_invalid`. Each live rule
  targeting it is copied onto the replacement, in force from the change (or its
  own later start) at the same `sort_order`; where the line was the default the
  replacement takes over from that day. The retired line leaves the allowance
  overdraw total first, so the replacement draws within it. Errors as
  `retire_budget_line`, plus `allowance_overdrawn`.
- `budget_lines_with_counted_spend()` → `setof uuid` — the caller's visible
  budget lines spending in the household has ever counted toward (read
  household-wide, resolving the household's spend once; the lines
  `budget_line_has_counted_spend` holds for): these can be retired but not
  deleted.
- `apply_exchange_rates(p_rates jsonb, p_rate_on date)` → `integer` —
  `service_role` only (called by `exchange-rate-sync`). Upserts a day's rates
  (currency code to units per AUD) into `exchange_rate`, never replacing a newer
  day's rate with an older one, then reconverts every budget line in another
  currency that has not retired, returning how many moved. A line whose
  allowance cannot cover its new figure keeps its last one (the overdraw guard's
  refusal is caught per line and raised as a warning).
- `foreign_to_aud_cents(p_amount_cents bigint, p_currency text)` → `bigint` —
  an amount in hundredths of a currency's unit as AUD cents at the latest rate,
  rounded; null for a currency with no rate. No client grant; used by the
  `budget_line_price_foreign` trigger and `apply_exchange_rates`.
- `set_transaction_spend_target(p_transaction_id, p_target_kind, p_budget_line_id default null, p_allowance_member_id default null)`
  — sends the whole of a spend transaction the caller can see to a target as
  their `member_choice`, replacing any choice or suggestion; a joint-account
  transaction's choice is shared, the last write winning. Raises
  `no_data_found` (`transaction not found`), `transaction_not_spend` (a
  transfer or uncategorised income), or `spend_target_invalid` (a line outside
  the household or drawn from a co-member's allowance, or any allowance but the
  caller's own), or `spend_target_inactive` (a line not started or already
  retired on the transaction's local posting day).
  `clear_transaction_spend_target(p_transaction_id)` removes the
  choice or confirmed suggestion. Both SECURITY DEFINER, re-applying the
  `transactions` read predicate.
- `create_spend_rule(p_target_kind, p_budget_line_id, p_allowance_member_id, p_description_pattern, p_description_match default 'contains', p_up_category_ids, p_account_ids, p_amount_cents, p_amount_min_cents, p_amount_max_cents, p_text_pattern, p_apply_from date)`
  → `uuid` — a rule at the end of the order. `update_spend_rule(p_rule_id, <the
  conditions>, p_apply_from)` → `integer` (the new version) replaces a live
  rule's conditions, keeping its place. `delete_spend_rule(p_rule_id,
  p_apply_from)` retires it; one retired from before it first applied is
  removed. Each applies from now, or with `p_apply_from` from the start of that
  local day (backdating, re-resolving the transactions posted since):
  versions starting at or after that moment are superseded, the one spanning
  it ends there. `reorder_spend_rules(p_rule_ids uuid[])` orders every live rule
  the caller can see, from now; the rules share out the `sort_order` slots they
  already hold, so a co-member's private rules keep their places, and only a
  moved rule gains a version. Errors: `spend_target_invalid`,
  `spend_rule_condition_required`, `spend_rule_amount_invalid`,
  `spend_rule_account_invalid` (an account the caller cannot name),
  `spend_target_inactive` (a line retired by the day the rule applies from),
  `spend_rule_apply_from_future`, `spend_rule_not_found`, `spend_rule_retired`,
  `spend_rule_order_mismatch`. A rule may target only the caller's own
  allowance.
- `spend_resolution(p_start date default null, p_end date default null, p_transaction_ids uuid[] default null)`
  → `(transaction_id, posted_at, status, target_kind, budget_line_id,
  allowance_member_id, amount_cents, reason, rule_id, rule_version)` — one row
  per allocation of every spend transaction the caller can see (posted on local
  dates `p_start`..`p_end` and among `p_transaction_ids` when given), with
  `amount_cents` positive spend (a refund negative) and `reason`
  (`member_choice` | `confirmed_suggestion` | `rule` | `item_details` |
  `suggestion` | `default`, the rule and version for `rule`; `item_details`
  names the item whose own details caught it). SECURITY DEFINER so a joint
  transaction resolves alike for both partners under every rule, a co-member's
  private ones included; it re-applies the `transactions` read predicate, and a
  target private to a co-member reads as `allowance` with their member id and no
  line, rule, or version.
- `actual_spend_by_target(p_start date, p_end date)` → `(target_kind,
  budget_line_id, allowance_member_id, status, spent_cents, transaction_count)`
  — `spend_resolution` summed per target and status (pending apart from
  settled). SECURITY INVOKER.
- `preview_spend_rule(p_rule_id, p_target_kind, p_budget_line_id, p_allowance_member_id, <the conditions>, p_apply_from, p_retire default false)`
  → `(transaction_id, posted_at, status, amount_cents, from_target_kind,
  from_budget_line_id, from_allowance_member_id, from_reason, to_target_kind,
  to_budget_line_id, to_allowance_member_id, to_reason, to_rule_id)` — applies a
  create (no `p_rule_id`), edit (`p_rule_id`), or retirement (`p_retire`) exactly
  as the RPC would, reads the resolution of each transaction posted since it
  applies, rolls it back, and returns those whose target would change. Only a
  backdated change returns rows. Raises what the change would.
- `payee_spend(p_start date, p_end date default null)` → `(payee, description,
  target_kind, budget_line_id, allowance_member_id, reason, spent_cents,
  transaction_count)` — `spend_resolution` over local days `p_start..p_end`
  grouped by payee (`lower(btrim(description))`, unnamed transactions left out)
  and by target and reason; `description` is the payee as most recently shown.
  SECURITY INVOKER.
- `payee_spend_choices(p_payees text[])` → `(payee, target_kind, budget_line_id,
  allowance_member_id, choice_count)` — how many visible transactions of each
  payee (compared trimmed, ignoring case) a member sent to each target by hand
  or by confirming a suggestion. SECURITY INVOKER, so the `transaction_allocation`
  policy leaves out a co-member's allowance choices.
- `sync_up_goals(household_id, owner_member_id, targets jsonb, unread_external_ids text[])`
  — `up-sync`'s savers pass, over the savers one member owns individually or,
  with a null `owner_member_id`, the household's joint ones. `targets` holds
  every such saver with a target (`external_id`, its Up account id; `name`;
  `target_amount_cents`; `target_date`). A goal already linked to one becomes
  Up's (the member's own first, then one a live budget line funds, then the
  oldest), a managed goal takes Up's details, and a saver with neither gets a
  goal. A managed goal whose saver is not in `targets` is deleted unless its
  saver is in `unread_external_ids`; a null `unread_external_ids` deletes
  nothing. It does nothing when no member in scope has Up connected. SECURITY
  DEFINER, `service_role` only.
- `reconcile_source_accounts(household_id, owner_member_id, source, present_external_ids text[])`
  — the `up-sync` per-member account reconcile: over one
  member's individually-owned accounts of the given `source`, clears
  `deleted_from_source_at` on the ones in the list, deletes the absent ones
  nothing references (`account_balance` cascades), and stamps
  `deleted_from_source_at` on the absent ones a `savings_goal`, `budget_line`,
  `households.pay_account_id`, or `super_profile` still holds. An empty list is
  a valid "this member has no accounts on this source" result. Joint accounts
  and other households' rows are out of scope. `up-sync` calls it with
  `p_source => 'up'`, and the openfeed RPCs with
  `'openfeed'`.
- `begin_openfeed_connection`, `take_openfeed_authorization`, `hold_openfeed_consent`,
  `take_openfeed_consent`, `clear_expired_openfeed_attempts`,
  `store_openfeed_connection` — an attempt's steps: each `take_` spends the caller's
  unexpired attempt once. SECURITY DEFINER, `service_role` only, as are the rest here.
- `claim_openfeed_connection(p_member_id)` — leases a connection to one sync for five
  minutes and returns its refresh token, or nothing while another sync holds it.
  `rotate_openfeed_token`, `save_openfeed_accounts` and `end_openfeed_sync` name that
  lease and write nothing once it is lost. `save_openfeed_accounts` keeps the name of an
  account its member renamed and the balance of one read without a balance, and reconciles through `reconcile_source_accounts`.
- `clear_openfeed_connection(p_member_id)` — disconnects a member, deleting their token,
  balances and unused accounts, and returns the token and grant to revoke.
- `reconcile_joint_up_accounts(household_id, present_external_ids text[])` — the
  joint twin of the above, and Up-specific: over one household's joint
  (`owner_member_id is
  null`) `source = 'up'` accounts, clears `deleted_from_source_at` on the ones
  in the list, deletes the absent ones nothing references (`account_balance`
  cascades), and stamps `deleted_from_source_at` on the absent ones a
  `savings_goal`, `budget_line`, `households.pay_account_id`, or `super_profile`
  still holds. `up-sync` calls it once per household, only when every connected
  member synced with a readable token, passing the union of the ids those
  tokens returned. An empty list is a valid "no member reported any Up account"
  result. Individually-owned accounts and other households' rows are out of
  scope.
- `vapid_keys()` — the Web Push VAPID credential set (base64url public key,
  base64url private key, `mailto:` subject) as one row, nulls when unset. One
  function rather than three: the sender needs all of it in the same breath (the
  private key to sign the VAPID JWT, the public key for its `k=` parameter, the
  subject for its `sub` claim), so this is one round trip and one grant. It has no
  store counterpart — the operator sets and rotates the secrets by hand
  ([`operations.md`](operations.md#web-push-vapid-keypair-setup)).
- `apns_keys()` — the APNs credential set (key id, team id, bundle id, and the
  `.p8` private key) as one row, nulls when unset, for the same reason as
  `vapid_keys()`: the sender needs all of it together (the key to sign the ES256
  provider token with its `kid` and `iss`, the bundle id for the `apns-topic`). The
  operator sets and rotates the secrets by hand
  ([`operations.md`](operations.md#apns-auth-key-setup)).
- `anthropic_api_key()` — the Anthropic API key from Vault, for the
  `payslip-extract` edge function. Read-only, the same shape as
  `up_token_for_member`: there is no store counterpart because no client ever
  supplies this key, so the operator writes it by hand
  ([`operations.md`](operations.md#anthropic_api_key-setup)). Null when unset,
  which degrades extraction to manual entry rather than failing.

Because these RPCs run as their owner, `service_role` needs no grant on the
tables they write; the surgical grant stance is in
[`operations.md`](operations.md#service_role-grants).

Every function in the schema — RPC, helper, and trigger alike, `SECURITY DEFINER`
or invoker — is declared `set search_path = ''`, so each body schema-qualifies
everything it names and nothing it resolves can be shadowed by a relation, type,
or operator planted in a schema earlier on the caller's path. The RLS suite
asserts the invariant over the whole of `pg_proc`, so a function that omits the
setting fails CI.

No `SECURITY DEFINER` trigger function is executable by `public`, `anon` or
`authenticated`, including `rls_auto_enable`, the event trigger function Supabase
creates on the hosted project that turns RLS on for every new table. Postgres
grants `EXECUTE` to `PUBLIC` by default, so the migration that creates such a
function revokes it; triggers fire without it. The RLS suite asserts this over
`pg_proc` too.

## Reconcile

The derived budget lines — the breakdown roll-ups and the gift lines — are
maintained entirely in the database, by `SECURITY DEFINER` functions that are
granted to **no role at all**. They are unreachable over PostgREST and run only as
their owner from the triggers below, so the derived lines cannot be forged or left
stale by a client.

- `reconcile_derived_lines(household_id)` — the whole pass for one household:
  computes the derived lines the current sources imply and applies the creates,
  updates, and deletes needed to match, no-opping when they already do. It reads
  each roll-up through `reconcile_generic_total` (a breakdown's annualised items),
  `reconcile_gift_total` (a recipient's gift budgets, plus — for the external,
  null-member partition only — the household's `gift_discretionary_budget`
  amount), and `reconcile_buyer_account` (the *other* member's
  `type = 'transaction'` account, which funds a "Gifts for &lt;member&gt;" line),
  with `reconcile_annual_cents` normalising an amount + frequency + interval to
  annual cents and `budget_line_derived_fields` resolving one line's group,
  name, amount, and destination. The external partition's line is created or
  kept whenever it has budgets, is routed, **or** the discretionary buffer's
  amount is positive — folding the buffer straight into "Gifts (others)" rather
  than minting a line of its own.
- Seven `AFTER` triggers named `reconcile_derived_lines` call it whenever a
  source changes, each narrowed to the columns that can move a roll-up:
  `breakdown_item` (insert/delete/update of `amount_cents`, `frequency`,
  `interval_count`, `breakdown_id`), `breakdown` (update of `name`,
  `line_group`), `gift_budget` (insert/delete/update of
  `budgeted_amount_cents`, `recipient_id`), `gift_recipient` (delete/update of
  `member_id`), `members` (insert/delete/update of `name`), `accounts`
  (insert/delete/update of `owner_member_id`, `type`, `name` — the three columns
  that decide which account funds a gift line), and `gift_discretionary_budget`
  (insert/delete/update of `budgeted_amount_cents`).
- `budget_line_normalize_derived` — a `BEFORE INSERT OR UPDATE` trigger on
  `budget_line` that canonicalises any derived row on write, so a hand-issued
  write cannot leave a derived line inconsistent with its source.

Two more triggers sit outside the reconcile: `add_gift_recipient` on `members`
(`AFTER INSERT`, auto-creating the member's permanent gift recipient) and
`prevent_member_recipient_edit` on `gift_recipient` (`BEFORE UPDATE`) — both
described under [Gift tables](#gift-tables).

## Derived / computed (not stored)

- Planned spend per group and the live remaining buffer: projected after-tax
  income less budget-line allocations,
  normalised to a common period from each line's `frequency`.
- Savings-goal progress and required contribution rate: `current_balance_cents`
  against `target_amount_cents` and `target_date`, projected from the summed
  contributions of the budget lines funding it.
- Tax estimate: the tax engine over each member's `tax_profile`, `help_debt`,
  `deduction` rows, concessional `super_contribution` rows, and taxable inflows
  for a financial year.
- Where each transaction's spend counts, and per-target actual spend:
  `spend_resolution` and `actual_spend_by_target` over `transactions`, the rule
  versions, and the allocations.
