# Up ledger + reconciliation

A phase (tracked in Linear): pull *all* actual Up transactions to reconcile
spend and tax against the plan. It is layered on top of the plan-only app, Up
savers, super, and gifts, and breaks into four stages:

- [x] Account/transaction sync: per-member webhooks for real-time ingestion,
  backed by a scheduled poll, deduped on `external_id`.
- [x] Ledger UI (accounts + transactions) over synced data: the transactions
  list and review screen (below) and the accounts view.
- [x] Reconcile actual spend against the budget.
- [x] Track actual tax paid (PAYG withheld) vs the estimate: payslips supply
  actual withholding, and Up salary credits corroborate each slip's net pay.

Transaction sync is the foundation; a read-only ledger UI sits over it, then the
two reconciliation layers that consume the synced data.

## What exists

The account sync, the transaction poll, webhook ingestion, and recategorising
from Nest are built and deployed.

- **`_shared/up.ts`** — a typed Up client (JSON:API, bearer per-member token). It
  models `UpTransaction` (status `HELD`/`SETTLED`, `description`, `message`,
  `isCategorizable`, `amount`, `createdAt`, `settledAt`, `transactionType`,
  `deepLinkURL`, `note`, `performingCustomer`; relationships `account`,
  `category`, `parentCategory`, `transferAccount`) and exposes
  `listTransactions({ since, category })`, `listAccountTransactions(accountId,
  since)` and `getTransaction(id)` (null on a `404`), each list with
  `page[size]=100`, walking `links.next` to completion. `listSavers()` pages through
  `GET /savers` the same way (`UpSaver`: `saverType`, `saverInfo`'s name, target
  and date, and the `account` it belongs to). A `429` on a read is
  retried up to three times after Up's `Retry-After` (else an exponential
  backoff from one second), each wait capped at 30 seconds. `listCategories()`
  reads the unpaginated taxonomy, and `categoriseTransaction(id, categoryId)`
  `PATCH`es a transaction's category (a child id, or null to clear it; `204` on
  success, a `429` thrown rather than retried). `listWebhooks()`,
  `createWebhook(url, description)` (returning the id and its once-only
  `secretKey`) and `deleteWebhook(id)` (a `404` counts as deleted) manage the
  member's webhooks. It does **not** model tags.
- **`up-sync/map.ts`** — `mapTransaction(tx, accounts)` maps an `UpTransaction`
  onto the row `sync_up_transactions` takes (see the field mapping below),
  resolving the account from a lookup the sync layer passes in and returning
  null — a skip — for an account that is not synced and for an
  [automatic transfer](#automatic-transfers). It stays pure, and never
  produces `notes` or `category_id`. `mapSaverGoal(saver)` maps a saver onto the
  goal it stands for, or null.
- **`up-sync/`** (index + sync) — four passes per member, in order: every
  account's balance; the [goals of savers with targets](#savers-with-targets); every account's transactions since its own high-water mark;
  a rescan of the gift category over a 365-day trailing window. Two callers: a
  member's manual refresh (JWT, scoped to their household) and the hourly
  `pg_cron` service-role invocation (all households), told apart by the JWT
  `role` claim. Accounts dedupe on `(household_id, source, external_id)`,
  collapsing joint accounts to one shared row per household (`owner_member_id`
  null; see [Joint accounts across households](#joint-accounts-across-households)),
  attributing individual accounts to their owner, and prefixing individual spending-account names.
  Once per run, through the first member whose token lists their accounts, it
  refreshes `up_category` from `GET /categories` via `sync_up_categories`.
  Idempotent throughout.
- **`up-categorise/`** — recategorises one Up transaction, or a batch, from Nest (see
  [Recategorising from Nest](#recategorising-from-nest-up-categorise)). The MCP
  server's `categorise_transaction` tool calls it.
- **`up-webhook/`** — real-time ingestion (see [Webhook](#webhook--near-real-time-up-webhook)),
  deployed with `verify_jwt = false` (Up calls it unauthenticated); the
  member's own HMAC secret is the boundary. The flow is `handle.ts`.
- **`_shared/upWebhook.ts`** — per-member registration (see
  [Webhook registration](#webhook-registration)), shared by `up-connect` and
  `up-sync`.
- **`public.up_webhook`** — `member_id` (primary key, cascading from
  `members`), `webhook_id` (Up's id), `created_at`. Server-only: no
  `authenticated` grant or policy; `service_role` holds `select` and writes
  through `store_up_webhook` / `clear_up_webhook`, which keep the row and its
  Vault secret (`up_webhook_secret:<member_id>`, read only through
  `up_webhook_secret_for_member`) in step.
- **`public.transactions`** — `household_id`, `account_id` (FK
  `(id, household_id)`), `member_id` (nullable attribution), `category_id`
  (nullable), `external_category` (Up's child category),
  `external_parent_category`, `external_category_since` (when the sync first saw
  the current category), `posted_at`, `amount_cents` (signed), `description`,
  `kind` (`income`/`expense`/`transfer`), `status` (`pending`/`settled`),
  `source` (`up`/`manual`), `external_id`, `is_categorizable`,
  `transaction_type`, `deep_link_url`, `up_message`, `up_note`,
  `performing_customer_name`, and `notes`, `reviewed_at`,
  `reviewed_by_member_id` and the wrong-category flag
  (`category_flagged_wrong_at`, `category_flagged_wrong_by_member_id`) — the
  household's own, which the sync never sets and members set through
  `review_transaction`, `flag_transaction_category` and `answer_backfill_review`,
  their only write paths to the table. A change to `external_category`, by the sync or
  `up-categorise`, clears the flag (a `before update of external_category`
  trigger). `unique (household_id, source, external_id)` and `unique (id, household_id)`;
  RLS gates each row on the balance-visible account set and withholds a row
  claimed as a gift for the caller
  (`hidden_gift_transaction_ids_for_current_member()`: the spend behind
  someone's surprise stays out of their ledger view too); indexed on household,
  account, category, posted_at. **Populated with every Up transaction.**
- **`public.up_category`** — Up's category taxonomy (`id`, `name`,
  `parent_id`, null for a parent), shared by every household; `authenticated`
  reads it, and only `sync_up_categories` writes it.
- **`public.categories`** — hierarchical income/expense taxonomy per household
  (`parent_id`, `kind`, `is_archived`). Exists but unpopulated; not linked to Up's
  category taxonomy, so a synced row's `category_id` is null and its Up category
  sits in `external_category`.
- **`service_role` grants** — surgical: `select` on `members`,
  `select`/`insert`/`update` on `accounts` and on `account_balance`, and
  `select` on `transactions` and `up_webhook`. `transactions`, `up_category` and
  `up_webhook` are written only through the `sync_up_transactions`,
  `delete_up_transactions`, `sync_up_categories`, `set_up_transaction_category`,
  `store_up_webhook`, and `clear_up_webhook` SECURITY DEFINER RPCs, so
  `service_role` holds no write grant on any of them (per the surgical grant policy,
  [`operations.md`](operations.md#service_role-grants)).

## Up API facts that shape the design

From <https://developer.up.com.au/> (base `https://api.up.com.au/api/v1`,
`Authorization: Bearer <token>`, JSON:API). The API is read-only except for a
transaction's category and tags and for webhooks:

- **List:** `GET /transactions` and `GET /accounts/{id}/transactions`, newest
  first. Params: `page[size]`, `filter[since]` / `filter[until]` (RFC-3339, both
  bounding `createdAt`, which `posted_at` holds),
  `filter[status]` (`HELD`/`SETTLED`), `filter[category]`, `filter[tag]`.
  Pagination is opaque cursors in `links.next` — follow until `null`, never
  construct URLs.
- **Savers:** `GET /savers` — paginated, the token owner's active savers, joint
  ones included. `saverType` (`SAVER`, `MAYBUY`, `SAVE_UP_1000`, `ESSENTIALS`,
  `HOME_DEPOSIT`), `saverInfo` (`name`, `goalAmount` and `goalDate`, both
  nullable), and an `account` relationship to the account holding the balance.
  A `MAYBUY` also has `maybuyInfo`: `url`, `price`, `installments`,
  `installmentFrequency` (`DAILY`, `WEEKLY`, `FORTNIGHTLY`, `MONTHLY`),
  `installmentAmount`, `status` (`ACTIVE`, `PAUSED`, `SAVED`, `BOUGHT`,
  `NOT_BOUGHT`, `DELETED`), `createdAt`, `savedAt`, `boughtAt`, `completedAt`,
  `completedInstallments`, `remainingInstallments`, `remainingAmount` and
  `nextScheduledAt`.
- **Single:** `GET /transactions/{id}` — the gift rescan's re-read, and the
  webhook path's fetch; `404` once Up no longer has the transaction.
- **Category write:** `PATCH /transactions/{id}/relationships/category` sets a
  categorisable transaction's child category (`data: {type: 'categories', id}`),
  or clears it (`data: null`), answering `204`. Tags are added and removed
  through `/transactions/{id}/relationships/tags`. Nest writes the category
  (`up-categorise`), never tags.
- **Transaction resource:** `status` (`HELD`/`SETTLED`), `amount`
  (`valueInBaseUnits` signed int cents), `description`, `message`, `rawText`,
  `createdAt`, `settledAt` (null while `HELD`), `isCategorizable`,
  `transactionType`, `deepLinkURL`, `note` (`{text}` or null),
  `performingCustomer` (`{displayName}` or null — the 2Up cardholder), `roundUp`,
  `cashback`, `foreignAmount`, `cardPurchaseMethod`, `holdInfo`. Relationships:
  `account`, `category` (child only, nullable), `parentCategory` (nullable),
  `tags` (array), `transferAccount` (nullable — set on inter-account transfers),
  `attachment`.
- **Webhooks:** `POST /webhooks` `{data:{attributes:{url, description}}}` returns
  `secretKey` **once** (store it — it keys the HMAC). Max **10 webhooks per
  user**. `GET/DELETE /webhooks/{id}`, `POST /webhooks/{id}/ping`,
  `GET /webhooks/{id}/logs`. Events: `PING`, `TRANSACTION_CREATED`,
  `TRANSACTION_SETTLED`, `TRANSACTION_DELETED`. **Webhooks are per-token (per
  user).** A delivery's body carries only the transaction id, not the member — so
  each member's webhook URL names them (see member routing below).
- **Rate limits:** `429` on throttle, `X-RateLimit-Remaining` header; the
  client retries after `Retry-After`, else with exponential backoff.
- **Categories:** `GET /categories` — non-paginated, fixed parent/child taxonomy
  (e.g. child `restaurants-and-cafes` under parent `good-life`). Child only can be
  assigned to a transaction. Mirrored into `up_category` each sync run.
- **Tags:** `GET /tags` — paginated custom labels, max 6 per transaction. Nest
  does not ingest them: nothing needs them, and the gift use case is served by
  `external_category`.

## Savers with targets

`up-sync` keeps one savings goal per Up saver with a target, so a target set in Up
is a goal in Nest without anyone adding it. What Up and Nest each own on such a
goal is in [`budget-and-savings.md`](budget-and-savings.md#goals-up-manages).

- After a member's accounts land, their savers are read and mapped
  (`mapSaverGoal`: a target above zero, an account to link; a `MAYBUY` goes through
  [`readMaybuy`](#maybuys)).
  Targets on their individual savers go to `sync_up_goals` for that member,
  before their account reconcile, so a closed saver's goal is gone before the
  reconcile looks for what still references its account.
- Joint savers settle once per household after the member loop, before the joint
  reconcile, each target taken once however many tokens reported it. A joint goal
  is removed only when every connected member's savers were read in the run.
- A saver whose account the token lists but `GET /savers` does not is unread, not
  untargeted: its goal is left alone.
- A failed read, whatever its status, changes no goal, is logged, and costs
  nothing else in the run. It never marks the token rejected, since the same token
  has just listed the member's accounts.

### Maybuys

A Maybuy travels the same path as a saver with a target, with its instalments
alongside. `readMaybuy` (`up-sync/map.ts`) takes the name from the saver, the target
from `price`, and decides from `status`:

| Up's status                       | Goal                                         | Budget line                     |
| --------------------------------- | -------------------------------------------- | ------------------------------- |
| `ACTIVE`, instalments remaining   | kept, dated to the last instalment           | live, ending on that day        |
| `PAUSED`                          | kept, undated                                | ended; a new one starts on resume |
| `SAVED`, or `ACTIVE` with none left | kept, complete                             | ended                           |
| `BOUGHT`, `NOT_BOUGHT`, `DELETED` | deleted                                      | ended                           |

- **The last instalment** is worked out in the database (`last_instalment_on`) in
  the household's timezone, from `nextScheduledAt`, the frequency and
  `remainingInstallments`. Monthly instalments keep their day, falling back to the
  last day of a shorter month. An overdue next instalment counts from today.
- **The budget line** is not sent by the sync: a trigger on `savings_goal`
  (`keep_maybuy_line`) derives it, so a disconnect, a member leaving or a closed
  account treats it as it treats the goal.
- A Maybuy with a field missing or unexpected, or a status Nest does not know, is
  skipped and logged by id and reason. Its goal and line stay as they are and the
  run carries on.
- A Maybuy absent from a savers read that succeeded is gone, even while its account
  is still listed. If any saver in that read names no account, nothing is treated
  as gone.
- Up's documentation says a Maybuy automates a savings plan and marks its
  instalments scheduled (`autoTransferEnabled`, `nextScheduledAt`), so Nest takes Up
  to move the money itself and leaves it out of pay splits.

The mapping follows Up's published specification and is tested on its example; no
live Maybuy has been read.

## 1. Transaction sync (foundation)

Ingestion into `public.transactions` is idempotent on `(household_id, source='up',
external_id)`, mirroring the account dedupe. Webhooks land a transaction within
seconds; the hourly poll is the backstop for any delivery that never arrives.

### Joint accounts across households

A joint account's holders can belong to separate households. Each household keeps
its own copy of the account, its balance, transactions, covers and saver goals,
synced only through its own members' tokens, and counts the full balance and
spending. Notes, reviews, category flags, gift links and spend targets belong to
one copy and never reach the other household. A member who leaves a household
takes a copy of each joint account into their new one, with its transactions,
reviews, notes and covers (`leave_household`); their next sync carries it on. A recategorisation made from Nest is recorded on
the caller's copy at once; the other household's follows on the same terms as one
made in the Up app.

### Scheduled poll (built)

Per connected member, after the account and savers passes, `up-sync` runs two transaction
passes, each settled independently so a failure in one costs only that pass for
that member.

**Ledger pass.** For each of the member's Up accounts, `listAccountTransactions`
from that account's own `since`, mapped against the accounts just upserted and
landed through `sync_up_transactions` in batches of 500. A joint account seen
through both partners' tokens is read once per household per run, through the first.

- `since` is the account's `ledger_read_through` minus 24 hours. The mark is the
  newest `createdAt` the pass has read on the account, automatic transfers
  included, so a Round Up saver holding no rows still advances; it moves only
  once the pass's rows have landed, so a run that fails part-way re-reads the
  same span. The gift rescan and the webhook never move it. The overlap means a
  hold that settles after a later transaction was synced, and clock skew, are
  not stepped past; the upsert makes the overlap
  harmless. `filter[since]` bounds `createdAt`, and a transaction that settles
  days after creation is re-read inside the overlap while it is the account's
  latest, its `status`/`settledAt` flowing through the upsert.
- An account the pass has read nothing on backfills from its [history
  start](#history-start). Because the mark is per account, an account newly
  visible to a member backfills even when their others are current, and an empty
  account costs one empty page. The 24-hour overlap never reaches before the start.
- An account with `ledger_resync_pending` re-reads from its history start instead
  of its mark, re-landing every row from there. A migration sets it to rewrite
  stored rows after a mapping change, without manual SQL, and `store_up_token`
  sets it when a member reconnects with an earlier start.
- A span longer than 90 days is read oldest first in 90-day windows
  (`filter[since]` / `filter[until]`), beginning no earlier than the Up account's
  own `createdAt`. Each window lands its rows, records and re-pairs its covers,
  then moves the mark to its end, so a run cut short carries on from there, and a
  resync flag clears with its first window. A run starts no further history
  window past 60 seconds, keeping within the 150 seconds an edge function may
  take; every account's last window is always read, so an account that is up to
  date never waits on another's backfill. The hourly poll finishes the rest.

#### History start

Connecting Up asks "How far back do you want to sync?" and `up-connect` takes the
answer as `history`, resolving it (`_shared/upHistory.ts`) on the household's
calendar to an instant stored with the token in `members.up_history_start`. It is
fixed from then on: an account opened years later still reads from it.

| Choice                  | `history`             | Start                              |
| ----------------------- | --------------------- | ---------------------------------- |
| Don’t go back           | `none`                | The moment of connecting           |
| This month              | `this_month`          | The 1st                            |
| Last 3 months           | `last_3_months`       | The same day three months ago      |
| This financial year     | `this_financial_year` | 1 July                             |
| Last financial year     | `last_financial_year` | 1 July of the prior financial year |
| All time                | `all_time`            | 1970-01-01                         |

No `history` means last financial year, and an unknown one is a `400` before
anything is stored. A member with no stored start reads from midnight AEST on
1 July of the prior financial year.

- **Joint accounts** read from the earliest start among the household's connected
  members, whichever token reads them.
- **Reconnecting** with an earlier start flags the accounts already read for a
  resync, a joint one only when no connected partner's start already reaches as
  far. A later start deletes nothing, and an account still resumes from its mark,
  so payments made while disconnected are read.
- **The gift rescan** reaches no further back than the member's start, and **the
  webhook** skips a payment made before the account's start unless the ledger
  already holds it, so a late settlement adds no older row.
- **Review.** Backfilled rows arrive unreviewed like any other (pay, interest and
  transfers aside) and are never notified, so a long history fills To review.
  Once it has all been read, To review [offers to mark it
  reviewed](#marking-a-synced-history-reviewed).

**Gift rescan.** The per-account mark never revisits a transaction behind it, and
a transaction's category is not part of any cursor Up offers — no `updatedAt`, no
event on recategorisation, and `filter[since]` filters on `createdAt`, which never
moves. Most gift spend is categorised by hand well after the purchase (Up files it
under the merchant's category first), so every run also lists
`listTransactions({ since, category: 'gifts-and-charity' })` over a 365-day
trailing window (a year keeps a full annual cycle of occasions in scope, and is a
handful of pages once `filter[category]` has narrowed it) and lands it, catching a
transaction moved into gifts behind the mark.

A stored gift-category row in the window, on one of the member's accounts, that
Up no longer lists in the category was recategorised away or deleted. Each is
re-read with `getTransaction`: one that exists is refreshed in place with its new
category — the row, and any dismissal or purchase on it, stays, and drops out of
the inbox — and one Up answers `404` for is deleted through
`delete_up_transactions`, unless a `gift_purchase` links it (the household already
claimed it). A row recategorised away once older than the window keeps its gift
category; dismissing it as "not a gift" clears it from the inbox.

Recategorisation in the Up app between two non-gift categories behind the mark
is not caught (no webhook event fires for it either); nothing reads those categories until the category mirror
(stage 3). A recategorisation made from Nest is recorded on the row at once (see
below).

**`sync_up_transactions(p_household_id, p_rows)`** upserts on `(source,
external_id)` and returns `table(id, inserted)` (`xmax = 0` on a fresh insert),
which is what prompts review of a newly arrived transaction (see
[Review prompt](#review-prompt-on-first-sight)). It never writes `notes`,
`reviewed_by_member_id`, `category_id`, or `created_at`, and sets `reviewed_at`
only on insert, to now for a `Salary`, `Interest` or `Transfer` transaction
(pay, interest, and transfers, needing no decision), so a later sync never reviews or un-reviews a row; it restamps `external_category_since` only when
`external_category` changes, so the gift-candidate notification fires for a
recategorisation into gifts; it holds a linked `gift_purchase` to its
transaction's amount, scaling a split payment's portions in proportion with the
leftover cents on the largest; and it leaves another household's copy of a joint
transaction alone.

### Recategorising from Nest (`up-categorise`)

A member changes an Up transaction's category from Nest, and the change is
written back to Up so Up's own insights stay correct. `up-categorise`
(JWT-verified) takes `{ transaction_id, category_id }` — a Nest transaction id,
and an Up child category id or null to clear the category:

1. Reads the transaction through the caller's own RLS-scoped client, so a row
   outside their balance-visible accounts (or claimed as a gift for them) is
   `transaction_not_found`.
2. Refuses a non-Up row (`not_up_transaction`) and one Up marks uncategorisable
   (`is_categorizable = false`, e.g. a transfer: `not_categorisable`).
3. Checks the category against `up_category`: unknown is `unknown_category`, a
   parent is `parent_category`.
4. Reads the caller's own token through `up_token_for_member`; a member without
   one gets `up_not_connected`, whose copy points at Connections. The write uses
   the caller's token even on a joint account, so Up decides what that token can
   touch.
5. `PATCH`es the category. A failure is a stable code with fixed copy from
   `_shared/upFailure.ts` — `up_auth_failed` (401/403), `up_rate_limited` (429,
   retryable), `up_transaction_not_found` (404), `up_rejected` (400/422), else
   `up_unavailable` — and Up's body is only logged.
6. Records the category on the row through `set_up_transaction_category`
   (`external_category`, `external_parent_category` from `up_category`, and
   `external_category_since` restamped on a change), so a transaction moved into
   `gifts-and-charity` joins the Gifts inbox, and its gift-candidate
   notification, straight away. A failure here is `save_failed`: Up has the
   category but the row keeps the old one. No sync corrects it (the ledger pass
   re-reads only about the last day, and Up raises no event on a
   recategorisation), so the caller retries; setting the same category on Up
   again is idempotent.

`{ transaction_ids, category_id }` (1–100 distinct ids) recategorises a batch
with one category and one token read. An unknown or parent category, or no
token, fails the whole request as above; otherwise it answers `200` with
`results`, each `{ transaction_id }` or `{ transaction_id, code }` in request
order. Each transaction is read, checked and written in turn, one Up call at a
time; a `429` is retried after Up's `Retry-After` (else exponential backoff),
up to three times. Once a failure that holds for the whole token is seen —
`up_auth_failed`, or `up_rate_limited` those retries did not clear — the rest
report it without another call to Up. Any other failure is that transaction's
alone.

### Transactions list (`/transactions`)

The PWA's **Transactions** screen (Review nav group; `routes/TransactionsSection.tsx`,
`components/TransactionListScreen.tsx`, `hooks/useTransactionList.ts`,
`lib/transactionList.ts`) lists every transaction the signed-in member can see —
any source, status, kind, or review state — newest first (`posted_at`, then
`id`), 50 at a time through `.range()` with a **Load more** button. RLS limits
it to the member's balance-visible accounts, so a co-member's own spending
account never appears.

Filters run server-side and live in the URL's search params, so a filtered view
is linkable: `account` (an `account_directory` id), `from` and `to` (local
dates, `to` inclusive — compared against `posted_at` from local midnight),
`kind` (`income` / `expense` / `transfer`), `status` (`pending` / `settled`),
and `category` (an Up category id: a parent matches its children through
`external_parent_category`; `none` matches uncategorised rows). A malformed
value is ignored. **Clear filters** resets them all.

Rows are the review screen's rows, plus a tag naming whose transaction it is:
the account owner's name (`member_id`), or `Joint` for a joint account, naming
Up's `performing_customer_name` where present (`Joint · $alex`). Expanding a row
opens the same review form — category, Counts toward (spend only), Nest note, **Looks right**, **Save**,
**It's a gift**, **Create deduction** — for any transaction: `review_transaction`
takes any visible row, and the category picker is disabled where the row is not
categorisable (a transfer, a non-Up row). A review refreshes the list. Wide
screens show dense rows, narrow ones compact cards.

### Reviewing transactions (`/transactions/review`)

The PWA's review screen (`routes/TransactionReviewSection.tsx`,
`components/TransactionReviewScreen.tsx`, `hooks/useTransactionReview.ts`)
lists the signed-in member's unreviewed Up transactions (`source = 'up'`,
`reviewed_at` null, and `is_categorizable`), newest first and capped at the
newest 100, as the native app and MCP's `unreviewed` filter list them. A
`Salary`, `Interest` or `Transfer` transaction arrives reviewed (by no member),
so no transfer awaits review: between the household's own accounts or from
someone else (e.g. `Transfer from
$friend`, which lands as `kind = 'income'`). Other incoming payments
(`Direct Credit`, `Osko Payment Received`) await review. RLS already limits them to the member's
balance-visible accounts. It sits under To review in the nav's Review group, and `?id=<transaction id>` leads with that transaction, expanded and
scrolled to, even if it is already reviewed (what a notification opens). Once
reviewed from the screen it leaves the list like any other. The same
rows and review form appear on the [transactions list](#transactions-list-transactions),
which shows every transaction rather than only those awaiting review.

Each row (`components/TransactionRow.tsx`, shared with the transactions list)
shows the description, signed amount, account, `Covered from <saver>` for a
purchase Up covered from a saver (`Covered from a saver` where the member cannot
see it), date, a `Pending` pill while Up
holds it, a `Transfer` pill for a transfer, a `Wrong category` pill while a
member's flag from the review notification awaits a fix (changing the category,
or Looks right, clears it), its Up category (`Parent › Child` from `up_category`), and
Up's own note and message, read-only — Up's API cannot write either. Expanding
a row offers a category picker (Up's child categories grouped by parent) and
the household's own note, prefilled from `notes`, with three actions:

- **Looks right** — `review_transaction` with the note, marking it reviewed.
  Disabled while the picker holds a different category.
- **Save** — when the category changed, `up-categorise` first, then
  `review_transaction` with the note; enabled once the category or note differs.
- **It's a gift** — `up-categorise` to `gifts-and-charity`, then
  `review_transaction`, and a notice linking to Gifts, whose inbox lists it.

An outflow (negative `amount_cents`) with no deduction yet also offers **Create
deduction**, opening `/deductions?transaction=<id>` on the Deductions screen:
the signed-in member's add form, prefilled with the transaction's description
(or `Card purchase` when unnamed), its absolute amount, its local payment date,
and the financial year that date falls in. The member picks the category,
basis, and work use as usual; a donation still files into the Donations group,
and a receipt can still be attached. Saving stores `deduction.transaction_id`.
A transaction that has a deduction shows a `Deduction` pill and no button, and
the database refuses a second deduction on it. The deduction shows
`From <description> · <date>` beneath its row.

Every row with a `deep_link_url` also carries **Open in Up**: Nest cannot change
a cover, so fixing one happens in Up. A refused category change leaves
the transaction unreviewed and renders Nest's own copy per `up-categorise` code
(`up_not_connected` and `up_auth_failed` link to Connections). That includes
`save_failed`: Up took the category but Nest's copy did not, so the transaction
stays unreviewed with the picker's choice kept, and saving again retries.

Each unreviewed row has a checkbox, and a bar above the list selects all of
them (every unreviewed row the screen shows), counts the selection, and acts on
it:

- **Mark reviewed** — `review_transaction` for each, a few at a time, leaving
  each note as it is.
- **Set category** + **Apply** — `up-categorise`'s batch form (100 per
  request), then `review_transaction` for each one Up and Nest both took. A move
  into `gifts-and-charity` shows the Gifts notice.

A transaction either step fails stays unreviewed and selected, and an alert
names each one with Nest's copy for its code (linking to Connections where that
is the fix). The rest leave the list.

#### Marking a synced history reviewed

Above the list, the review screen offers to mark backfilled transactions
reviewed in one go (`components/BackfillReviewOffer.tsx`,
`hooks/useBackfillReview.ts`; `BackfillReview.swift` in the native app): **All**
of them, those made **Up to** a day, or those made **Since** one, both days
inclusive on the household's calendar. The button counts what it will mark, and
**Keep them to review** marks none.

- **Which rows.** `backfill_review_offer` counts the unreviewed, categorisable Up
  transactions the member can see whose first sight (`created_at`) came more than
  48 hours after they were made (`posted_at`), the line that keeps a backfill out
  of [review prompts](#review-prompt-on-first-sight). One flagged **Wrong
  category** is left out, so its fix is never lost.
- **When.** Only once every connected account the member can see has been read up
  to the present: `accounts.ledger_caught_up`, which the ledger pass sets with an
  account's last window and clears while older windows remain, with no
  `ledger_resync_pending`.
- **Answering.** `answer_backfill_review` marks the range reviewed by the member,
  keeping notes, and either answer stamps `members.backfill_review_answered_at`.
  That closes the offer for that member alone; the rest stay to review, and a
  later backfill is offered on its own. A joint transaction one partner marks is
  reviewed for both.

### Webhook — near-real-time (`up-webhook`)

**Member routing: per-member URL.** Each member's webhook delivers to
`up-webhook?m=<member_id>`. The handler reads `m`, loads that member's secret
from Vault (`up_webhook_secret_for_member`), and verifies the
`X-Up-Authenticity-Signature` HMAC-SHA256 over the raw body (`signature.ts`,
constant-time compare) before reading anything else. An unknown member, a
missing secret, and a bad signature are the same bare `401`; the id is opaque,
so a guessed one buys nothing without the secret.

- `PING` → `200`.
- `TRANSACTION_CREATED` / `TRANSACTION_SETTLED` → `getTransaction` with the
  member's Vault token, `mapTransaction` against the member's household's
  account (a transaction on an account not yet synced is skipped for the poll to
  land), and `sync_up_transactions`. The ids the upsert newly inserted prompt
  their review and a low-balance check (below).
- `TRANSACTION_DELETED` → `delete_up_transactions`, which keeps a row a gift
  purchase links.

A failure redelivery could fix (the database, an Up outage or rate limit) is a
`500`, so Up retries; one it could not (a token Up rejects, a member gone, a
transaction Up no longer has) is acknowledged with a `200` and logged. A signed
body that is not a valid event is a `400`.

A joint account is visible through both partners' tokens, so a joint
transaction fires **two** deliveries, one per member's webhook. The
`(household_id, source, external_id)` upsert collapses them to one row in a
household both share, attributed `member_id` null from the account, as the poll
does; partners in separate households each get their own row.

### Review prompt on first sight

Both ingestion paths hand the rows `sync_up_transactions` reports newly inserted
to `promptReviewOfInserted` (`_shared/notifyClient.ts`) — the poll once per
household after its members sync, the webhook per delivery — which sends a
`transaction_review` push through the shared delivery loop
(`_shared/notify.ts`). Best effort: a failure is logged and costs the ingestion
nothing, and `notify-eval` re-evaluates the last 2 days daily as a backstop. The
dedupe key is the transaction id, so whichever path runs first is the only one
to send.

- **Which rows.** `is_categorizable` (so transfers are
  skipped; pending holds are included), unreviewed (so pay and interest, which
  arrive reviewed, are skipped), and dated by Up
  (`posted_at`) within 48 hours of the ledger's first sight (`created_at`), so a
  backfill of history is never announced. A row a gift purchase links is
  skipped.
- **Who.** An individual account's owner. A joint account's transaction goes
  only to its purchaser, so a gift bought on it never pings its recipient. Up's
  `performingCustomer.displayName` is the customer's Up handle (`$alex`), not
  their Nest name, so `up_customer_handles` learns each member's handles from
  their own individual accounts — where every transaction is theirs — and a
  handle seen on exactly one member names them. A member with no handle on
  record matches on a whole or first name equal to the handle without its `$`.
  Without exactly one match nobody is notified, and the skip is logged.
- **Opt-in.** An absent `notification_preference` row means off for this
  trigger alone; the same toggle shows the Summary's "N to review" card.
- **Payload.** `Myer · $42.10` / `Clothing & Accessories — right category?`
  (the `up_category` name), opening `/transactions/review?id=<id>`. On iOS it
  offers **Looks right** (marks it reviewed) and **Wrong category** (flags the
  category wrong, leaving it unreviewed to fix in the app).

#### Suggested categories

Up's category is the starting point. When the payee's other transactions hold
different ones, the prompt suggests those too: a service station Up files under
Fuel, whose purchases have also been groceries and takeaway, reads `Fuel — or
Takeaway or Groceries?`. On iOS each is an action that sets the category and
marks the transaction reviewed. `suggestCategories`
(`_shared/categorySuggestions.ts`) takes up to three, most used first, then most
recently used. A payee only ever filed under the current category keeps the
plain prompt, as does every prompt when the history cannot be read.

`payee_categories` counts them over the whole ledger, a payee being the
description trimmed and ignoring case, as on the Payees screen. Only the
recipient's own and joint accounts count, and never a transaction flagged
**Wrong category** or one a gift purchase links, so a suggestion reveals nothing
the recipient cannot see.

### Low-balance warning

`warnOfLowBalances` (`_shared/notifyClient.ts`, deciding in `_shared/lowBalance.ts`)
sends `account_balance_low` when an open Up spending account's balance is below a
member's threshold. Best effort, as the review prompt is.

- **When.** The webhook, for a newly inserted transaction, reads the account from
  Up (`GET /accounts/{id}`, net of held transactions), stores the balance, and
  checks that account. The poll checks every spending account once per household
  after its members sync, covering a failed delivery and balance changes that land
  no transaction (a settlement at another amount, a cover, a round-up). Savers,
  home loans and accounts deleted in Up are never checked.
- **Who.** An individual account's owner; every member for a joint account, each
  against their own threshold (`notification_preference.threshold_cents`, $100.00
  when unset). The push names the account and balance, never the transaction, so a
  gift is not given away.
- **Once per fall.** The dedupe key is the account id. A check that finds the
  balance at or above the threshold deletes the log row, so the next fall notifies.

### Field mapping (Up transaction → `public.transactions`)

`mapTransaction` produces every column below except `category_id`. The account
lookup it takes is resolved in the sync layer, so the mapper stays I/O-free:

| `transactions` column | Source |
| --- | --- |
| `external_id` | `tx.id` |
| `source` | `'up'` |
| `account_id` | resolve from `tx.relationships.account.data.id` → the `accounts` row with `(source='up', external_id=<that id>)`; carry its `household_id` |
| `household_id` | from the resolved account |
| `member_id` | the resolved account's `owner_member_id` (null for joint — attribution mirrors the account) |
| `amount_cents` | `tx.attributes.amount.valueInBaseUnits` (already signed) |
| `posted_at` | `createdAt` — when the payment was made; settlement never moves it |
| `description` | `tx.attributes.description` |
| `status` | `SETTLED`→`settled`, `HELD`→`pending` |
| `kind` | `transferAccount` set → `transfer`; else `amount < 0` → `expense`, else `income` |
| `external_category` | `tx.relationships.category.data?.id` — Up's child category |
| `external_parent_category` | `tx.relationships.parentCategory.data?.id` |
| `is_categorizable` | `tx.attributes.isCategorizable` |
| `transaction_type` | `tx.attributes.transactionType` |
| `deep_link_url` | `tx.attributes.deepLinkURL` |
| `up_message` | `tx.attributes.message` |
| `up_note` | `tx.attributes.note?.text` |
| `performing_customer_name` | `tx.attributes.performingCustomer?.displayName` |
| `reviewed_at` | on insert only: now for `transaction_type` `Salary`, `Interest` or `Transfer`, else null; never written on update |
| `notes`, `reviewed_by_member_id`, `category_flagged_wrong_at`, `category_flagged_wrong_by_member_id` | never written — the household's own (a category change clears the flag through a trigger) |
| `category_id` | null — see below |

**Categories/tags.** Up's category is a fixed child-under-parent taxonomy;
`public.categories` is a per-household hierarchy that's currently empty. A synced
row keeps Up's own child and parent categories verbatim in `external_category`
and `external_parent_category` (the former is how the gift inbox recognises its
candidates) and leaves `category_id` null. Filling `category_id` is the
Up-category mirror (stage 3 below): seed Up's `GET /categories` into
`public.categories` per household (`source`-tagged) and map each transaction's
child + parent onto it, before spend reconciliation (which needs categories to
group spend). Up **tags** (custom
labels, max 6) have no column; the gift use case is served by the category
instead, so tags stay unmapped.

### Automatic transfers

A move Up makes on the member's behalf is not a transaction in Nest:
`isAutomaticTransfer` (`up-sync/map.ts`) flags it and `mapTransaction` skips
it, so neither the poll nor the webhook lands it. Up marks none of them as
automatic, so they are recognised by `transactionType` and, for a plain
`Transfer`, by description:

| `transactionType` | Description | What it is |
| --- | --- | --- |
| `Round Up` | any | A purchase's round-up into the Round Up saver |
| `Scheduled Transfer` | any (`Auto Transfer to …`) | A scheduled auto transfer |
| `Transfer` | `Cover from …` / `Cover to …`, `Undo Cover …` | A cover, or its undo |
| `Transfer` | `Forward from …` / `Forward to …` | An auto-forward of incoming money |
| `Transfer` | `Final interest payment from …` / `… to …` | A closed saver's interest swept out |
| `Transfer` | `Saved Up` | Save Up's sweep |

A transfer the member makes (`Transfer to …`, `Quick save transfer …`,
`Top Up to …`) or receives from someone else still lands. The
20261127000000 migration deleted the automatic transfers already landed.

**Covers.** A cover is never landed, but it says where the purchase's money came
from. The spending-side row (`Cover from <saver>`, positive, its
`transferAccount` the saver; or `Undo Cover from <saver>`, negative) is read by
`mapCover` (`up-sync/map.ts`) and recorded in `up_cover` through
`record_up_covers`; the saver's mirror (`Cover to …`) is ignored. Up gives no
link from a cover to the purchase it covers, so `resolve_up_covers` pairs them:
replaying the account's covers oldest first, a cover takes the newest expense on
the same account of the equal and opposite amount created at or before it that
no earlier cover holds, and an undo releases the newest cover of its amount from
its saver. The pairing sets the purchase's `covered_from_account_id` (the saver,
once it is synced). Replaying makes it idempotent and order-independent: the
poll records each account's covers once its rows have landed and re-pairs every
account it reads, and the webhook records a cover delivery and re-pairs an
account whenever it lands an expense, so a cover read before its purchase
resolves once the purchase lands. `delete_up_transactions` forgets a deleted
cover and re-pairs. Spend rules match a covered purchase's account condition on
the saver (see [reconciliation](#3-reconcile-actual-spend-vs-budget)). The
20261202020000 migration set `ledger_resync_pending` on every Up spending
account, so the next pass re-reads the backfill window and records the covers
already made.

**Pending vs settled.** Both are persisted. A `HELD` transaction lands as
`pending`; when it settles, the webhook or the next poll upserts it to
`settled`. `posted_at` is `createdAt` throughout, so a transaction is always
dated by when the payment was made. A hold Up drops without settling
(`TRANSACTION_DELETED`) is deleted by its webhook delivery, or by the gift rescan
in the gift category; one whose delivery never arrives stays `pending`. The UI
and reconciliation can then choose whether to count pending spend (an open
question — see reconciliation).

### Webhook registration

`registerWebhook` (`_shared/upWebhook.ts`) is idempotent and runs:

- in `up-connect`, once the token is stored — best effort, so a failure leaves
  the member connected;
- in `up-sync`, for each connected member whose token lists their accounts but
  who has no `up_webhook` row — best effort, never failing the run, which also
  registers members connected before registration existed.

It reads `GET /webhooks` and keeps a Nest webhook only when it is the stored one
at the member's exact URL; any other pointing at `up-webhook` is deleted, since
Up returns a secret only at creation and Nest has none for it. It creates one
only when Up's 10-per-user cap leaves room after those deletes, storing the
returned `secretKey` and id through `store_up_webhook`; a created webhook whose
store fails is deleted again. `up-disconnect` deletes the webhook at Up (best
effort) and clears the row and secret through `clear_up_webhook`, before
clearing the token.

### Stages (smallest-useful-first)

1. **Poll-only transaction sync (built).** Every category, a backfill from the
   member's history start on an account's first run and a derived per-account
   `since` after,
   `category_id` null, the `transfer` kind, `member_id` from the account owner.
   This populates the ledger.
2. **Webhook ingestion (built).** Per-member webhook registration on connect,
   disconnect, and sync; per-member secrets in Vault; fetch-map-upsert and
   delete per delivery. The poll is the backstop.
3. **Up-category mirror.** Seed `public.categories` from `GET /categories`, map
   `category_id` on sync. Prerequisite for spend reconciliation.

Risks for this section: **rate limits** on backfill (90-day windows,
`page[size]=100`, `429` retried after `Retry-After`); **webhook security** (HMAC per-member secret,
constant-time compare; reject unsigned/mismatched);
**idempotency** (the `(household_id, source, external_id)` upsert + overlap window make
re-delivery and re-poll safe; `TRANSACTION_DELETED` must delete); **backfill
volume** (first run is the outlier — windowed, resumable and time-limited); **member routing** correctness for
joint accounts (two deliveries, one row per household).

## 2. Ledger UI (accounts + transactions)

A read-only view over synced data — the first thing that makes ingestion visible.
Purely PostgREST + RLS (no new edge functions): the household already reads
`accounts` and `transactions` under RLS.

- **Accounts view (built)** — `/accounts` ("Accounts", in the Grow nav group
  after Net worth) lists every row of `accounts_with_balance` the member can see
  — joint, their own, and the household's super; a co-member's own accounts are
  hidden by RLS — grouped by type (Spending, Savings, Offset, Credit, Home loan,
  Other) with each group's summed balance. Type groups rather than owner groups,
  because RLS leaves a co-member's group holding only their super, while a
  per-type total (cash on hand, debt owed) is a figure worth reading; the owner
  is a per-row tag instead. Each account shows its Up icon and name, owner
  (member or "Joint"), source (Up, Redbark, openfeed or Manual), balance (red when
  negative, as a credit card or home loan is) and badges for "Deleted at
  source" and "Not in net worth". Mobile cards, desktop dense rows. Read-only:
  net-worth inclusion is set on Net worth. Labels and grouping live in
  `apps/pwa/src/lib/accounts.ts`, mirrored natively by `AccountsPresentation`
  (see [`native-screens.md`](native-screens.md#accounts)).
- **Transactions view (built)** — `/transactions` ("Transactions", in the
  Review nav group) in the native app and the PWA: a paginated list from
  `public.transactions` ordered by `posted_at` desc, filtered by account, date
  range, kind, status (pending vs settled) and Up category, each row showing the
  signed amount in the app's green/red money semantics, description, account,
  date, category, pending pill and member attribution tag, and expanding to the
  review form; mobile cards, desktop dense rows. See
  [Transactions list](#transactions-list-transactions) and
  [`native-screens.md`](native-screens.md#transactions).

## 3. Reconcile actual spend vs budget

Every spend transaction counts toward a **target**: a budget item, a member's
allowance, or Not budgeted. The Spending screen, native and PWA, shows each item's,
allowance's and group's actual beside its plan, and Not budgeted's total, from
the per-target reads below. The plan stays plan-only — nothing about a line or
the buffer moves with spend.

### Decisions

- **Where spend counts, first that applies.** A member's choice (or a confirmed
  suggestion) → the household's rules → an item's own details → an
  unconfirmed suggestion → the default. The default is the member's allowance for spend from an account they
  own, else the household's default item in force on the transaction's local
  posting day (`household_default_budget_line`, e.g. Discretionary spend), else
  Not budgeted. Real spending does not line up
  with Up categories — rent is a fixed-amount Pay Anyone to the landlord, other
  payments to the same payee are not, and a servo milk run is groceries — so a
  category is one rule condition among several rather than the mapping itself.
- **Rules.** Household-wide and ordered, first match winning. A rule sends its
  matches to an item, the member's own allowance, or Not budgeted, and ANDs its
  conditions: the description (the payee Up shows) contains or equals a
  pattern, case-insensitively; the Up category is one of a set; the account is
  one of a set, a purchase Up covered from a saver matching as though it came
  from the saver (`coalesce(covered_from_account_id, account_id)`, so a 2Up
  purchase covered from a member's saver matches a rule on that saver, while its
  default and visibility still follow the 2Up account); the amount equals a figure or falls in a range (positive cents,
  against the absolute amount, so a refund matches its purchase's rule); the Up
  message, Up note, or the household's note contains a pattern. Up exposes no
  counterparty BSB or account number, so a bank payment matches on payee name.
- **Items catch their own spending.** Every manual Needs, Wants, Discretionary
  and Temporary item (not derived from a breakdown or the gift tables) has an
  implicit rule from its details: the payee contains the item's name, ignoring
  case; the absolute amount is within 10% of the item's per-occurrence amount,
  both bounds inclusive; and, when the item has a funding account, the spend is
  on that account or covered from it, as a rule's account condition tests. So a Spotify item at $22.99 a month funded from Essentials
  catches Spotify charges of $20.70 to $25.28 from Essentials with no rule set
  up. Implicit rules sit after the household's rules, so an explicit rule wins
  where both match, and are never stored or versioned: they are read from the
  item as it is (`item_spend_rules`), applying within its lifespan, so renaming
  or re-pricing an item changes what it catches, back to its start. Where
  several items' rules match, the longest name wins (`Netflix Premium` over
  `Netflix`), then the amount closest to the spend, then the lowest item id.
  The reason reads "Matches the item's details" (`item_details`). An
  allowance-drawn item's rule is private as an explicit rule targeting it is.
- **Rules are versioned.** A change applies from a moment on: a new rule, an
  edit, a reorder, and a retirement each take effect from now, so a transaction
  resolves under the versions in force at its `posted_at` and earlier ones never
  move on their own. "Also apply to earlier transactions" backdates a create,
  edit or retirement to the start of a chosen local day, re-resolving
  everything posted since, after a preview of what would move.
- **Resolution is computed, not stored.** Only member choices and suggestions
  are stored (`transaction_allocation`); `spend_resolution` evaluates the rules
  and default live, as a pure function of the transaction and the rule
  versions. A transaction that settles, is re-priced, or gains a note is
  therefore checked again on the next read with no trigger or re-check pass,
  and a backdate needs no rewrite of stored results. At a household's scale
  (thousands of transactions, tens of rules) the per-read cost is small; the
  rule lookup is indexed on household and `valid_from`.
- **Allocations split.** A choice is a set of rows summing to the transaction's
  spend, so one transaction can later count toward several targets; every
  writer allocates whole transactions. A set follows its transaction when a
  held amount settles differently, and is discarded whole if it loses a row
  (a derived line the reconcile removes, or a removed member).
- **Items have a lifespan.** A budget item counts spend only on the local days
  `[starts_on, retired_on)`. A rule or unconfirmed suggestion targeting an item
  matches only transactions posted inside its lifespan, falling through to the
  next rule otherwise, so a rule created for an item that starts next month
  catches nothing before then and one targeting a retired item stops at its
  retirement. A member choice is refused for a transaction posted outside the
  item's lifespan (`spend_target_inactive`), while a choice already made keeps
  pointing at the item. The default in force on a day whose item is inactive
  counts as Not budgeted. To send earlier spending to a new item, backdate its
  start.
- **Retire, don't delete.** An item spending has ever counted toward (by member
  choice, rule, its own details, suggestion or default) cannot be deleted (`budget_line_has_spend`);
  it is retired from a day instead, so past rent stays on a retired Rent item
  rather than falling to the default. Retiring closes its rules' versions at
  that day. "Change from a date" retires the item and starts a replacement
  carrying copies of its live rules from the same day, splitting the history
  between the two. The default item is dated: retiring it names the item that
  takes over from the retirement day, and changing it from a date hands the
  default to the replacement.
- **Period: the pay cycle.** Actual spend is reconciled over the household's payday-to-payday
  period from its stored [pay cycles](budget-and-savings.md#pay-cycle)
  (`payCyclePeriod` in `@nest/plan`). A cycle
  with no payday steps from the household's earliest confirmed payday
  (`pay_anchor_date`) among its recurring salary and wage inflows, else from the calendar
  feed's `2020-07-01` epoch. Planning mode never moves the grid. The per-target reads take any local date range.
- **Days are local.** A transaction counts on its `posted_at` date in the
  household's `timezone`, so a purchase at 11pm counts that day.
- **Pending counts, marked as pending.** The per-target reads always include
  held transactions and report them apart from settled ones; there is no
  toggle.
- **What counts as spend.** Any row but a transfer, except uncategorised income.
  A refund nets off the target it resolves to. An uncategorised `expense` (a Pay
  Anyone or BPAY payment such as rent) counts. `kind = 'transfer'` never counts:
  every move between the owner's own accounts carries Up's `transferAccount` and
  lands as a transfer (Up's round-ups and covers are not
  [ingested at all](#automatic-transfers)), so
  funding a saver is not spend and the bill paid out of it is. Uncategorised
  income (pay, a transfer in from someone else) never counts.
- **Not budgeted is shown, not hidden.** It is a target with its own total, so
  sending spend nowhere never makes money silently disappear.
- **Privacy.** The reads cover the transactions the member can see — never a
  co-member's private spending account, never a gift claimed for them — so the
  two partners can see different actuals beside the same plan. A rule or choice
  sending spend to an allowance, or to a line drawn from one, is its member's
  alone; a co-member reads such a joint transaction as counting toward that
  member's allowance, with neither rule nor line named. Resolution reads every
  rule, so a joint transaction resolves the same for both.

### Implementation

- Schema: `spend_rule`, `spend_rule_version`, `transaction_allocation`, the
  `current_spend_rules` and `item_spend_rules` views, `budget_line.starts_on` / `retired_on`, and
  `household_default_budget_line` (see
  [`data-model.md`](data-model.md#spend-allocation)).
- Writes: `set_transaction_spend_target` / `clear_transaction_spend_target`
  (a member's whole-transaction choice), `create_spend_rule`,
  `update_spend_rule`, `delete_spend_rule` and `reorder_spend_rules` (each from
  now, the first three backdatable with `p_apply_from`),
  `set_household_default_budget_line(p_budget_line_id, p_from)`,
  `retire_budget_line(p_budget_line_id, p_retire_on, p_new_default_budget_line_id)`
  and `change_budget_line_from(p_budget_line_id, p_change_on, p_line_group,
  p_name, p_amount_cents, p_frequency, p_interval_count, p_details)`.
- Reads: `spend_resolution(p_start, p_end, p_transaction_ids)` — where each
  transaction counts and why (member choice, rule and version, the item's own
  details, suggestion, or default), for review and "why does this count here", over the internal
  `household_spend_resolution` (which the delete guard reads household-wide);
  `budget_lines_with_counted_spend()` — the caller's lines spending has counted
  toward, which can be retired but not deleted;
  `actual_spend_by_target(p_start, p_end)` — spend per target and status;
  `preview_spend_rule(...)` — what a proposed or backdated change would move,
  from what to what, changing nothing; `payee_spend(p_start, p_end)` — spend
  per payee (the description, trimmed, ignoring case) and per target and
  reason; `payee_spend_choices(p_payees)` — member choices per payee and target.
- **Setting up by payee.** Most spending is placed by who was paid, so the
  Payees screen (native and PWA) lists the past three months by payee, largest first, and
  sending a payee somewhere makes a "Payee is" rule backdated over those months.
  Review prompts on a payee no rule, item's details or member has placed before, offering the
  same rule from its posting day, and once members have sent a payee to one
  target three times with no rule catching it, offers to make that a rule. Both
  reads are SECURITY INVOKER, so a co-member's private targets read as their
  allowance and their allowance choices are not counted.
- The native Spending (`apps/ios/Nest/Screens/Spend`) and Allowance
  (`apps/ios/Nest/Screens/Budget`) screens read the per-target view. `ActualSpendViewModel` reads the household's stored
  `household_pay_cycle` and `inflows` (never the planning sandbox), asks the engine's
  `payCyclePeriod` entry for the period at the chosen offset, then reads `actual_spend_by_target` through `NestData.rpcRows` (cached
  first, keyed by its arguments) for that period and the month, quarter,
  financial year and year to date holding it (`BudgetSpendPeriods`).
  `BudgetSpendPresentation` compares each item and allowance over its cadence's
  period (`SpendWindow`) and the year to date against its accrual, sums each
  group's items, and totals Not budgeted. Rules are edited in `SpendRulesSheet`
  (`Screens/Spend`) over `current_spend_rules`, an item's implicit rule from
  `item_spend_rules` listed read-only above them, with each write through the rule
  RPCs and a backdate previewed through `preview_spend_rule`; transaction review
  and the Transactions list read `spend_resolution` for the shown transactions
  and write a choice through `set_transaction_spend_target` /
  `clear_transaction_spend_target`. See
  [`native-screens.md`](native-screens.md#budget-and-allowance).
- The PWA's Spending (`routes/SpendingSection.tsx`) and Allowance screens read
  the same per-target view:
  `useActualSpend` places the period from the stored pay cycles and inflows
  (`baselineInflows`, never the planning sandbox), or the calendar month from
  today alone, and reads
  `actual_spend_by_target` for each distinct period through React Query, keyed
  by its range; `lib/spend.ts` mirrors `SpendWindow`, `BudgetSpendPeriods` and
  `BudgetSpendPresentation`. Stepping back lists the lines in the plan during
  that period, prorated, each one that started or stopped within it saying
  so, and only those still live offering their rules. A budget-line write
  refetches the spend. Outside planning mode each item, the member's own
  allowance and Not budgeted (from the bar at the top) open `SpendRulesModal`,
  read and written by `useSpendRules` over the same views and RPCs as the
  native sheet, with `lib/spendRulePreview.ts` mirroring its 90-day preview
  over `spend_resolution`; the Rule order page (`/budget/rules/order`,
  `routes/RuleOrderSection.tsx`) reorders every visible rule through
  `reorder_spend_rules`. A rule write refetches the rules and the spend.
- The PWA's review screen and Transactions list read `spend_resolution` for the
  shown transactions (`hooks/useCountsToward.ts`, `lib/countsToward.ts`), each
  row saying "Counts toward <target>" and its form carrying the picker, which
  writes through `set_transaction_spend_target` /
  `clear_transaction_spend_target`. Payee prompts read `payee_spend_choices` and
  `current_spend_rules`, matching a rule's conditions client-side; a suggestion
  set aside with Not now is remembered in that browser. The Payees screen
  (`/transactions/payees`, `hooks/usePayeeSetup.ts`, `lib/payees.ts`) reads
  `payee_spend` and makes rules through `create_spend_rule`, linking to the Rule
  order screen. Every choice or rule refetches each spend read.

## 4. Actual PAYG tax paid vs estimate

Actual PAYG withheld comes from payslips ([`payslips.md`](payslips.md)): each
member's summed slip tax (`paygWithheldFromRows`) nets against the estimate's
liability as a refund or bill on the Tax and EOFY screens. Up cannot supply it —
it sees only the **net** pay credited; PAYG and super never touch the account.

What Up does supply is **salary-credit corroboration**, shown on the Payslips
screen: the credit that carried each slip, how its amount stands against the
slip's net and the plan's net, and each member's pay as it landed, with drift
from the pay cycle and from the previous pay. It is derived on read
(`corroborateNetPay` in `@nest/plan`), nothing is stored, and it never feeds the
tax figures.

### Which credits are salary

The candidates are the household's visible `income` transactions with a positive
amount, loaded from a day before the financial year to eight days past it. A
credit is tagged as a member's salary in three ways, in order:

1. **Matched to a payslip.** On the member's own account or a joint one (pay
   commonly lands in the joint pay account, attributed to nobody), within the
   slip's window — a day before to three days after `paid_on` (early processing,
   weekends, public holidays), or the week after `period_end` for a slip stating
   no payment date — and within 10% of the slip's net. Pairs are assigned closest
   amount first, then closest day, each credit and slip once.
2. **From the member's payer.** A credit whose description (case and whitespace
   ignored) also paid one of the member's matched credits, on their own or a joint
   account: the pays they entered no slip for. A payer whose credits matched both
   members' slips is nobody's.
3. **Up's `Salary` type.** A credit Up types as salary, on the member's own
   account. A joint salary credit matching no payer is unattributed, in a
   one-member household too (the account's other holder may have a household of
   their own), and the screen names its payer and asks for one of the payee's
   slips, which links every credit from it.

### What is measured

- **Slip vs credit.** `matched` within $1 of the slip's net (rounding), `differs`
  beyond it with the difference, `missing` where no credit qualifies. The plan's
  net is the slip's expected gross less its expected withholding; the credit's
  difference from it shows where the slip's variance has one.
- **Cadence drift.** The pay cycle is the most common period length across the
  member's slips, else the median gap between their credits (three or more). A
  gap more than three days off it is flagged.
- **Amount drift.** A credit more than 10% above or below the previous one is
  flagged.

The PWA hides all of it when the household has no credits (no Up connection).

## Cross-cutting risks

- **Rate limits (`429`).** Backfill is the outlier: it is read in 90-day windows,
  pages are `page[size]=100`, and a `429` is retried after `Retry-After`.
  Steady-state incremental polls are one page per account.
- **Webhook security.** HMAC-SHA256 over the raw body, per-member `secretKey`
  in Vault, constant-time compare; `verify_jwt = false` means the signature
  **is** the boundary — unsigned/mismatched is rejected.
- **Backfill of history.** An account's first run, or a resync, from its
  [history start](#history-start), across as many runs as it takes.
- **Idempotency.** `(household_id, source, external_id)` upsert + an overlap `since` window make
  re-delivery and re-poll safe; `HELD`→`SETTLED` is an in-place update;
  `TRANSACTION_DELETED` must delete the row.
- **Joint accounts.** A joint transaction fires two webhook deliveries and is seen
  by both tokens on poll; the upsert collapses to one row per household; `member_id` is null
  (mirrors the account). This is the same dedupe the account sync already proves.
- **`service_role` grants.** The poll and `up-categorise` write through
  SECURITY DEFINER RPCs and hold only `select` on `transactions`; a category
  mirror into `categories` would need its own deliberate grant or RPC, per the
  surgical grant policy ([`operations.md`](operations.md#service_role-grants)).
