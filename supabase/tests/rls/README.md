# SQL assertions

Automated proof that the schema behaves as designed: Row-Level Security isolates
households, the derived-line triggers match the client reconciler, a payslip is
filed under the financial year its pay landed in, and its lines carry the whole of
its reconciliation. These run in CI (the `rls` job) against a plain Postgres
instance and can also be run locally.

## Files

- `setup_auth.sql` — CI-only shim of the auth primitives Supabase provides
  (`auth.users`, `auth.uid()`, `auth.jwt()`, and the `anon`/`authenticated`/
  `service_role` roles). Not used in production.
- `rls_isolation.sql` — the assertions: a member sees only their own household's
  rows, a second user is fully isolated, cross-household writes are rejected, and
  the within-household boundaries hold (per-account balance privacy, private gift
  purchases — budget-linked and ad hoc alike, each tag-hidden from its own
  recipient — and own-device-only push subscriptions).
- `derived_line_triggers.sql` — the assertions that the derived-budget-line
  reconcile triggers produce the exact tuple the client reconciler does, across
  the generic-breakdown and gift lifecycles (add/update/remove items and budgets,
  routing preservation, buyer-account funding, member add/rename/remove, and
  idempotency), plus the household's ad hoc discretionary gift buffer folding
  into the external ("Gifts (others)") partition: a zero amount mints no line, a
  positive one does, it adds to any external gift budgets in the same partition,
  and zeroing or deleting the buffer removes the line once nothing else keeps it.
- `payslip_financial_year.sql` — the assertions that `payslip.financial_year` is
  the year the pay landed in: the derivation at the 30 June boundary, the backfill
  migration moving exactly the rows that disagree with it and rewriting nothing on
  a second pass, and the check constraint refusing a slip filed by the year its
  work fell in. It runs the backfill from the migration file itself (`\ir`), so
  the assertions cover the shipped SQL rather than a copy of it.
- `deduction_basis.sql` — the assertions that a deduction's `basis` and
  `distance_km` are held to the `deduction_basis_attribution` pairing constraint:
  an unqualified insert defaults to the amount basis with no distance, a
  distance-basis row must name a non-negative distance, an amount-basis row must
  name none, and a valid distance-basis row round-trips the client-computed
  `amount_cents` unchanged (the database does not re-derive it from the
  cents-per-km rate, which lives in `@nest/tax`, not in Postgres).
- `deduction_hours.sql` — the assertions that the `hours` basis is held to
  `deduction_basis_attribution` (hours required and non-negative, no distance
  alongside, no hours on the other bases), restricted to work expenses
  (`deduction_hours_basis_work_expense`), pinned at 100% work use, immutable
  once saved, and carried by `create_deduction_with_receipt`.
- `deduction_category.sql` — the assertions that a deduction's `category`
  defaults to `work_expense`, that `deduction_work_use_basis` pins
  `work_use_percent` at 100 for a donation and a tax agent fee, that
  `deduction_distance_basis_work_expense` refuses the `distance` basis for
  either of them, and that the add path's `create_deduction_with_receipt`
  carries the category it is given (defaulting it to `work_expense`).
- `deduction_donation_group.sql` — the assertions that
  `file_donation_in_default_group` files a member's donations into their
  `donations`-kind group (the first donation of a year creates it, later ones
  reuse it, clearing a donation's group snaps it back, each year gets its own),
  that only donations can sit in that group and donations can sit in no other,
  that the group cannot be renamed, re-kinded, or deleted while a group the
  member names "Donations" is an ordinary one, and a work expense is never
  auto-grouped; plus the migration run from its own file against pre-migration
  data, which flags the existing groups, creates the missing ones, moves
  donations in and other categories out, and rewrites nothing on a second pass.
- `deduction_single_receipt.sql` — the assertions that the database holds a
  deduction to one receipt, and that the migration introducing the constraint
  keeps the earliest of several receipts, drops only the surplus rows, leaves a
  single receipt alone, and rewrites nothing on a second pass.
- `deduction_transaction.sql` — the assertions that `deduction.transaction_id`
  links a deduction to its source transaction: `create_deduction_with_receipt`
  carries the link and a retried save keeps it, a transaction backs at most one
  deduction, another household's transaction is refused, deleting the deduction
  frees the transaction, and deleting the transaction clears the link and keeps
  the deduction.
- `deduction_group.sql` — the assertions that grouping a member's deductions
  keeps each payment a deduction in its own right: the group totals its members,
  the composite reference refuses a payment from another financial year or
  another member, the add path's `create_deduction_with_receipt` files a payment
  in the group its payload names, and dropping a group clears its payments'
  `group_id` while leaving the payments themselves — and every other column on
  them — untouched.
- `deduction_work_use.sql` — the assertions that a deduction's work-use
  apportioning is held to its three constraints: `amount_cents` must equal
  `full_amount_cents` at `work_use_percent`, the percentage must fall in (0, 100],
  a distance-basis row is pinned at 100%, and the add path's
  `create_deduction_with_receipt` carries the apportioning it is given.
- `reconcile_source_accounts.sql` — the assertions that the sync reconcile RPC
  (SECURITY DEFINER, `service_role` only) deletes a member's individually-owned
  account of one source the sync stopped reporting when nothing references it
  (its `account_balance` cascading away), flags `deleted_from_source_at` when a
  savings goal still holds it, clears the flag when the account reappears,
  leaves joint accounts and other households' rows alone, and never touches a
  same-member account from a different source.
- `wishlist_item.sql` — the assertions that `wishlist_item` carries the same
  household-wide policy as the other planning tables: a member reads and writes
  only their own household's rows, its amount must be positive, `set_updated_at`
  stamps every update, a second household is fully isolated and cannot write in,
  and a co-member who joins sees every wishlist row — the `member_id` tag is a
  display label, not a privacy boundary.
- `reconcile_joint_up_accounts.sql` — the assertions that the joint twin of that
  RPC (SECURITY DEFINER, `service_role` only) reconciles a household's joint
  (`owner_member_id is null`) `source = 'up'` accounts against the union of its
  members' tokens' ids: it deletes an unreferenced joint account no token
  reports (its `account_balance` cascading away), flags `deleted_from_source_at`
  when a savings goal still holds it, clears the flag when the account reappears,
  and leaves individually-owned accounts and other households' rows alone.
- `up_managed_goals.sql` — the assertions for the savings goals Up manages:
  `sync_up_goals` (SECURITY DEFINER, `service_role` only) makes one per saver with
  a target, takes over a goal already linked to one with its planning settings and
  budget lines, and removes one only when its saver was read without a target; a
  member never sees a co-member's individual saver through its goal; the guard
  trigger refuses every client write to what Up owns, `commit_planning_changes`
  included; and disconnecting, closing a saver, and leaving the household each
  keep the budget lines that funded a goal.
- `notification_preference.sql` — the assertions that a member's notification
  on/off choices are theirs alone, the same boundary `push_subscription` draws:
  a member reads and changes only their own rows, cannot attribute one to a
  co-member, a co-member's update/delete of their row matches nothing, the
  `(member, trigger)` pair is unique, only `account_balance_low` takes a (positive)
  threshold and a toggle keeps it, a separate household sees none, and
  `service_role` (the evaluator) holds `select` and nothing else.
- `apns_device.sql` — the assertions that a native install's APNs token is its
  member's alone, the same boundary `push_subscription` draws: a member reads and
  deletes only their own devices, cannot register one for a co-member, a separate
  household sees none, `register_apns_device` refreshes a token in place and
  reassigns it to the caller when the install changes hands, only `sandbox` and
  `production` environments are accepted, `service_role` holds `select`/`delete`
  only, and `apns_keys()` is not executable by a member.
- `notification_log.sql` — the assertions that the evaluator's dedupe ledger is
  its own: `authenticated` has no grant and no policy (a direct select is
  refused), RLS is enabled, `service_role` holds `select`/`insert`/`delete` only, and the
  `(member, trigger, dedupe_key)` unique key rejects a repeat send while a fresh
  key is a distinct notification.
- `calendar_feed.sql` — the assertions that a household's calendar-feed token
  is minted, replaced, and revoked only through `create_calendar_feed_token` /
  `revoke_calendar_feed_token`: a fresh household has no feed, creating one
  returns a 64-hex-char token whose `sha256` hex is the only thing stored, a
  second call replaces the row (a new token, not a second row), `token_hash` is
  never selectable by `authenticated` while `household_id` and `created_at` are,
  a direct insert/update/delete on `calendar_feed` as `authenticated` is refused,
  a co-member's household cannot see another household's feed, and
  `revoke_calendar_feed_token` deletes the row (a no-op when there is none).
- `budget_line_management_url.sql` — the assertions that a budget line's
  `management_url` is optional (null by default) and held to the
  `budget_line_management_url_http` check: a stored value must be a trimmed
  http(s) URL with a host and at most 2048 characters; blank, padded,
  whitespace-bearing, non-http(s), host-less, bare-domain, and over-long values
  are refused on insert and update.
- `budget_line_foreign_price.sql` — the assertions for a budget line priced in
  another currency: the price converts to `amount_cents` at the stored rate when
  set or changed, a typed AUD amount makes the line an AUD one, a half-set or
  negative price, a currency with no rate, and a derived line are refused, and
  members read the rates but never write them; `change_budget_line_from` and
  `commit_planning_changes` carry the price; and `apply_exchange_rates` reprices
  live lines, leaves retired ones, keeps the last figure of a line its allowance
  cannot cover, and never replaces a newer day's rate with an older one.
- `member_allowance.sql` — the assertions for the per-member spending allowance:
  the permanent allowance (created with each member, zero until set; insert and
  delete refused for members and the owner role, member and household immutable,
  only amount/cadence/account editable; removed with its member or household),
  one non-negative allowance per member on the budget line cadence rule, a
  manual Discretionary line drawn from it through `allowance_member_id` (other
  groups, derived lines, a line with its own destination, and a member with no
  allowance are refused), `commit_planning_changes` carrying the column, deleting
  a member releasing the lines drawn from their allowance, household isolation and co-member editing, and
  `service_role` holding `select` only.
- `super_link_privacy.sql` — the assertions that a member can link only a joint
  account or their own from a super profile, by insert, upsert, or update and from
  either member's profile, so a co-member's private balance stays hidden, while a
  co-member can still save a profile that keeps its existing link.
- `allowance_privacy.sql` — the assertions that a budget line drawn from a member's
  allowance is readable and writable only by that member: a co-member sees,
  edits, and deletes none of them, cannot draw a line (or repoint one) at another's
  allowance, and `commit_planning_changes` is held to the same policy;
  no function exposes the drawn totals; a released line is an ordinary shared
  line; and the owner role still reads every line.
- `gift_purchase_split.sql` — the assertions for split gift purchases: several
  purchases share one transaction, each budget counting only its own portion; the
  portions must add up to the transaction at commit; a member never reads their
  own portion or the payment behind it (a gift-budget portion or an ad hoc one
  tagged to them) while reading its other portions, and cannot delete a portion
  to break the sum; `split_gift_purchase` updates, adds, and deletes portions
  under the caller's RLS, refusing a split that does not add up or a portion for
  the caller's own gift, and splits a hand-entered purchase; and a held payment
  settling at a new amount re-prices its portions in proportion.
- `spend_allocation.sql` — the assertions for where spend counts: a member's
  choice beats every rule, rules resolve under the version in force at a
  transaction's posting time (an edit, a reorder, or a retirement from now
  leaves earlier transactions as they were; a backdated edit moves them), first
  match by order, then the default item or, from a member's own account, their
  allowance; the household's real cases (rent by payee and amount, water and
  electricity by saver or note, gym, groceries plus a servo choice, gifts by
  category with charity sent to Not budgeted); `preview_spend_rule` reporting
  what a backdate would move and changing nothing; pending and settled told
  apart, transfers and uncategorised income left out, refunds netting off; an
  allocation set following its transaction's amount, held to its spend, and
  discarded whole when it loses a row, its line's delete refused; and privacy: a
  co-member's private account never counts, an allowance rule or choice reads to
  a co-member as that member's allowance with nothing named, and another
  household sees nothing.
- `budget_line_lifespan.sql` — the assertions for item lifespans: a new item
  starts today, `retired_on` is written only by `retire_budget_line` and never
  cleared; past rent stays on a retired Rent item while later rent no longer
  matches its rule, which stops at the retirement; a rule targeting an item not
  yet started falls through; member choices refused outside the lifespan; delete
  refused with counted spend and allowed without; change from a date splitting
  spend between the old and new items and carrying the rules, the default, and
  the allowance; the dated default resolving old uncaught spend to the old
  default and needing a replacement to retire; and a household's removal taking
  its items.
- `item_spend_rules.sql` — the assertions for budget items' implicit rules: an
  item catches spend whose payee contains its name (ignoring case) within 10%
  of its amount (both bounds inclusive) on its funding account when it has one,
  refunds included; member choices and explicit rules win; several matches pick
  the longest name, then the closest amount, then the lowest id; an item not yet
  started and a savings line catch nothing; a renamed or re-priced item stops
  matching; caught spend refuses the item's delete; `payee_spend` reports the
  reason; and a co-member reads an allowance-drawn item's catch as that
  member's allowance, unnamed, with its rule unlisted in `item_spend_rules`.
- `transaction_review.sql` — the assertions that `review_transaction` and
  `flag_transaction_category` are, with `answer_backfill_review`, the only client write paths to
  `transactions`: members hold no update grant, a note is stored trimmed (blank
  clears, null leaves) and a review stamps the caller's member (false clears,
  null leaves), a joint-account row's note and review are shared with last write
  winning, flagging the category wrong stamps the caller's member and returns
  the row to unreviewed leaving its category and note, marking it reviewed or
  changing its category clears the flag (writing the same category does not),
  and a co-member's individual account and another household are out of reach.
- `backfill_review.sql` — the assertions that `backfill_review_offer` counts only
  the backfilled, unreviewed, unflagged transactions the caller can see, within an
  inclusive range on the household's calendar, and nothing while a connected
  account still has history to read; and that `answer_backfill_review` marks only
  that range, keeps notes, closes the offer for the caller alone and reopens it
  for what lands later.
- `up_history_start.sql` — the assertions that `store_up_token` stores where a
  member's Up history starts and flags for a resync only the accounts already read
  that no start reaching as far back covers (a joint account counting its
  connected members), and that a client can neither write the start nor call it.
- `up_customer_handles.sql` — the assertions that `up_customer_handles` learns
  each member's Up handles from their own individual accounts alone (never a
  joint account, never another household), that only `service_role` may call
  it, and that `service_role` reads `up_category` without a write grant.
- `payee_categories.sql` — the assertions that `payee_categories` counts the Up
  categories of the household's transactions for the payees named (trimmed,
  ignoring case), per account, leaving out one flagged as wrongly categorised
  and one a gift purchase links, and that only `service_role` may call it.
- `allowance_overdraw.sql` — the assertions that an allowance is never overdrawn:
  a zero allowance admits no line; creating, raising, or repointing a drawn line
  (and `commit_planning_changes` creates and updates) past the allowance is
  refused with `allowance_overdrawn`, one cent over included, comparing annual
  cents across cadences; lowering an allowance by amount, frequency, or interval
  below the drawn total is refused, for a co-member too; trimming a line,
  unrelated edits, releasing a line, and lowering an allowance to exactly the
  drawn total are allowed.
- `inflow_joint_split.sql` — the assertions that a joint inflow's `is_joint` and
  `member_split_percent` are held to the `inflows_joint_split` check constraint:
  a plain inflow defaults to not-joint with no percent, a recurring taxable
  `other` inflow can be joint with a percent 0–100 (bounds included), and the
  database refuses a percent without `is_joint`, an `is_joint` without a percent,
  a percent outside the range, a joint salary, and a joint one-off.
- `trade.sql` — the assertions that a share or ETF trade defaults to the manual
  source with no external id and no brokerage, keeps fractional units, is held
  to an upper-case non-empty ticker, positive units, and a non-negative price
  and fee, is keyed unique on `(source, external_id)` (with manual trades
  coexisting and an upsert on the key updating in place), and is readable by
  `service_role` for the EOFY share view.
- `trade_unit_price.sql` — the assertions that the migration holding a trade's
  unit price exactly (`price_per_unit_microdollars`) preserves every stored
  price: a cent becomes 10,000 microdollars, a zero stays zero, a large price
  converts without loss, no row is touched (`updated_at` holds), fees stay in
  cents, the price cannot be negative, and `create_trades_with_document` saves a
  partial-cent price (`33.083072`) exactly. It rebuilds the whole-cent shape and
  runs the migration over it.
- `equity_exercise_sale.sql` — the assertions that an equity exercise snapshots
  the grant's strike when none is given (and a later strike edit leaves it
  alone), a sale defaults to no fee, quantities are positive and prices and fees
  non-negative, only an option grant takes an exercise, exercised units cannot
  exceed the grant and sold units cannot exceed what is held (exercised units
  for options, the grant's quantity for shares) with fixed error messages —
  also on every edit or delete of an exercise, sale, or grant — another
  household sees and writes nothing, a grant's delete cascades to its exercises
  and sales, and `service_role` reads all three tables for the EOFY share view.
- `household_tax_profiles.sql` — the assertions that any member reads and writes
  a co-member's `tax_profile` and `help_debt` rows, and sets a co-member's date of
  birth through `set_member_date_of_birth` (the only write path; the direct column
  grant is gone, and `name`/`email` stay own-row), while a member of another
  household sees none of it, cannot write into the household, cannot attach a
  profile to another household's member, and cannot set its date of birth.
- `share_grant.sql` — the assertions that an EOFY share grant is minted,
  replaced, and revoked only through `create_share_grant`/`revoke_share_grant`:
  a fresh household has no share, creating one returns a 64-hex-char token and
  the row it describes, a second call replaces the row (mints a new token
  rather than adding a second row), `token_hash` is never selectable by
  `authenticated` while the other columns are, a direct insert/update/delete on
  `share_grant` as `authenticated` is refused outright, a co-member's household
  cannot see another household's share, and `revoke_share_grant` deletes the
  row (a no-op when there is none).
- `member_vault_cleanup.sql` — the assertions that deleting a member deletes
  their Up token and Up webhook secret from Vault, directly or through their
  household's cascade, leaving a co-member's, another household's, and
  non-member secrets untouched, and that a member with no secrets deletes
  cleanly.
- `redbark_connection.sql` — the assertions that a Redbark bank connection is
  readable by any member of its household (a co-member's connection included —
  attribution, not privacy, same as `accounts.owner_member_id`) but never
  isolated the way per-account balance privacy is, that no direct
  insert/update/delete reaches the table as `authenticated` (every write goes
  through `redbark-connect-complete`/`redbark-disconnect`/`redbark-sync`), that
  a different household's connection is invisible, and that `service_role`
  holds every grant.
- `openfeed_connection.sql` — the assertions that household members read an
  openfeed connection's status but never its grant, lease, attempts or tokens,
  and no client can call its RPCs; that an attempt is single use, short-lived
  and bound to its member; that a sync writes only under its lease; that a
  missing balance keeps the known one, an empty read deletes nothing, and a
  co-member's account is left alone; and that revocation and disconnecting
  delete balances and unused accounts, reconnecting restoring the rest.
- `leave_household.sql` — the assertions that a member leaving takes their own
  data into a new household (same member id, the old timezone, their pay
  account): their accounts with balances, transactions and covers, inflows,
  tax, super, HELP, payslips with lines, deductions with receipts, equity,
  trades with their document, allowance with its item, rule and placed spend,
  device and notification settings, with stored-file keys moved to the new
  prefix; each joint account stays and is copied with its balance,
  transactions (notes, reviews, covers, dismissals, spend toward their
  allowance) and saver goal, less a transaction claimed as a gift for them,
  and their deduction and allowance follow the copy; a joint inflow splits by its shares; the shared plan stays, no
  longer naming them or routed to their accounts, their gift recipient
  becoming an external one so the "Gifts for" line folds away; spend placed
  across the boundary is discarded; each household sees only its own rows
  afterwards; the only member (and a user with no household) is refused; a
  sync never takes another household's account and adopts the leaver's
  copy of a joint one; the new household's name
  fits `households_name_valid` (a long member name is cut, a blank one names
  it "Household"); every composite foreign key is deferrable; and both
  households, each left with one member, turn their allowances into plain
  items.
- `household_name.sql` — the assertions that a member renames their own
  household, a blank name or one over 100 characters is refused, and a user
  outside the household renames nothing.
- `household_pay_cycle.sql` — the assertions that every household has a pay
  cycle, a new one (created or left into) opening on fortnightly;
  `set_household_pay_cycle` changes it from today or a coming day, keeps the
  cycles before it, replaces a same-day or pending change, and leaves no row for
  the cycle already in force; a cadence other than weekly, fortnightly or
  monthly and a day before today are refused; members cannot write the table
  directly; and no household reads or changes another's.
- `pay_split_cadence.sql` — the assertions that `confirm_pay_split` records an
  amount with the pay cycle it is for and its fortnightly equivalent, refuses
  any other cadence and another household's account; and that a client writing
  only `confirmed_fortnightly_cents` always leaves a fortnightly confirmation.
- `service_role_pay_split_grant.sql` — the assertions that `service_role` reads
  confirmed pay splits and cannot write them.
- `sole_member_allowance.sql` — the assertions that a household with one
  member budgets with plain items: `convert_sole_member_allowance` (not
  callable by clients) makes drawn items ordinary (live ones funded from the
  allowance's account), turns the undrawn remainder into an item named after
  the allowance on its cadence from the household's first day of spend, aims
  rules and choices at it (Not budgeted when nothing was left undrawn), zeroes
  the allowance, and changes nothing on a second run; uncaught spend on the
  member's own account counts toward the item; every use of an allowance is
  refused as `allowance_sole_member`; and when a second member joins nothing
  converts back, spend from before the join staying on the item.
- `temporary_budget_lines.sql` — the assertions for Temporary budget lines:
  rerunning the migration over representative `temporary_item` rows (live, ended,
  ending today, created after their end, another household's) keeps each one's
  id, name, amount, cadence, dates and timestamps; the end is required on a
  Temporary line, editable, and refused on any other; a line moves into and out
  of Temporary with a valid end; spend counts up to the end of the last active
  day in the household's timezone and stays there after it, while rules and the
  default stop; `change_budget_line_from` and `commit_planning_changes` carry the
  end; `temporary_item` reads and writes the lines under household isolation; and
  `budget_line` returns Temporary lines only to a request that reads them.
- `up_maybuys.sql` — the assertions for Up Maybuys: `sync_up_goals` gives each a
  goal and one managed Temporary line, whose last day follows the plan in the
  household's timezone through month ends; the line changes in place, stops when
  the Maybuy is paused, saved, gone or deleted with its past kept, is handed back
  and taken again with the goal, and begins afresh in a leaver's new household; an
  unread Maybuy changes nothing; every client write to either row is refused,
  planning mode and `temporary_item` included, as is any rule, choice, default or
  second funding line; a co-member sees the line unnamed and never the goal; and
  a request that does not read Maybuys sees no Maybuy goal.

## What runs

`setup_auth.sql` → every file in `supabase/migrations/` in order →
`rls_isolation.sql` → `derived_line_triggers.sql` →
`payslip_financial_year.sql` → `payslip_lines.sql` → `deduction_basis.sql` →
`deduction_group.sql` → `deduction_work_use.sql` → `deduction_category.sql` →
`deduction_donation_group.sql` → `share_grant.sql` →
`notification_preference.sql` → `apns_device.sql` → `notification_log.sql` →
`reconcile_source_accounts.sql` → `reconcile_joint_up_accounts.sql` →
`up_managed_goals.sql` →
`member_vault_cleanup.sql` → `redbark_connection.sql` → `openfeed_connection.sql` → `wishlist_item.sql` → `calendar_feed.sql` →
`inflow_joint_split.sql` → `trade.sql` → `trade_unit_price.sql` →
`equity_exercise_sale.sql` → `leave_household.sql` → `household_name.sql` →
`household_pay_cycle.sql` → `service_role_pay_split_grant.sql` →
`pay_split_cadence.sql` →
`sole_member_allowance.sql` → `temporary_budget_lines.sql` → `up_maybuys.sql`.
Because the real migrations and policies are applied, the assertions test the
actual security boundary and trigger behaviour, not a reimplementation.

## Run locally

`payslip_financial_year.sql`, `payslip_lines.sql`,
`deduction_donation_group.sql`, `trade_unit_price.sql`, and
`temporary_budget_lines.sql` include a migration by a path relative to their
own location, so run the scripts by path with a client on the
host rather than piping them into the container on stdin.

```sh
docker run -d --rm --name pba-rls -e POSTGRES_PASSWORD=postgres -p 55432:5432 postgres:17
until docker exec pba-rls pg_isready -U postgres -q; do sleep 1; done
export PGHOST=localhost PGPORT=55432 PGUSER=postgres PGPASSWORD=postgres
psql -v ON_ERROR_STOP=1 -f supabase/tests/rls/setup_auth.sql
for f in supabase/migrations/*.sql; do psql -v ON_ERROR_STOP=1 -f "$f"; done
psql -v ON_ERROR_STOP=1 -f supabase/tests/rls/rls_isolation.sql
psql -v ON_ERROR_STOP=1 -f supabase/tests/rls/derived_line_triggers.sql
psql -v ON_ERROR_STOP=1 -f supabase/tests/rls/payslip_financial_year.sql
psql -v ON_ERROR_STOP=1 -f supabase/tests/rls/payslip_lines.sql
psql -v ON_ERROR_STOP=1 -f supabase/tests/rls/deduction_basis.sql
psql -v ON_ERROR_STOP=1 -f supabase/tests/rls/deduction_group.sql
psql -v ON_ERROR_STOP=1 -f supabase/tests/rls/deduction_work_use.sql
psql -v ON_ERROR_STOP=1 -f supabase/tests/rls/deduction_category.sql
psql -v ON_ERROR_STOP=1 -f supabase/tests/rls/deduction_donation_group.sql
psql -v ON_ERROR_STOP=1 -f supabase/tests/rls/share_grant.sql
psql -v ON_ERROR_STOP=1 -f supabase/tests/rls/notification_preference.sql
psql -v ON_ERROR_STOP=1 -f supabase/tests/rls/apns_device.sql
psql -v ON_ERROR_STOP=1 -f supabase/tests/rls/notification_log.sql
psql -v ON_ERROR_STOP=1 -f supabase/tests/rls/reconcile_source_accounts.sql
psql -v ON_ERROR_STOP=1 -f supabase/tests/rls/reconcile_joint_up_accounts.sql
psql -v ON_ERROR_STOP=1 -f supabase/tests/rls/up_managed_goals.sql
psql -v ON_ERROR_STOP=1 -f supabase/tests/rls/member_vault_cleanup.sql
psql -v ON_ERROR_STOP=1 -f supabase/tests/rls/redbark_connection.sql
psql -v ON_ERROR_STOP=1 -f supabase/tests/rls/openfeed_connection.sql
psql -v ON_ERROR_STOP=1 -f supabase/tests/rls/wishlist_item.sql
psql -v ON_ERROR_STOP=1 -f supabase/tests/rls/calendar_feed.sql
psql -v ON_ERROR_STOP=1 -f supabase/tests/rls/inflow_joint_split.sql
psql -v ON_ERROR_STOP=1 -f supabase/tests/rls/trade.sql
psql -v ON_ERROR_STOP=1 -f supabase/tests/rls/trade_unit_price.sql
psql -v ON_ERROR_STOP=1 -f supabase/tests/rls/equity_exercise_sale.sql
docker rm -f pba-rls
```
