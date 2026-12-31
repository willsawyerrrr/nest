# Edge functions

Deno/TypeScript functions run by Supabase Edge Runtime. They live outside the
pnpm workspace and are formatted, linted, type-checked, and tested with the Deno
CLI, so `supabase/functions` is excluded from the root oxlint, prettier, and node
tsconfigs. `deno.json` here holds the import map, `deno fmt` options (matching the
repo's prettier style), and the task shortcuts.

## Development

Run every check from `supabase/functions` (CI runs the same as its `functions`
job):

```sh
deno fmt --check   # or `deno task fmt` to write
deno lint
deno task check    # type-checks the function entrypoints
deno task test     # runs the *_test.ts unit suites
```

Run the suite through `deno task test` rather than a bare `deno test`: the task
carries the one permission the suite needs, a named env allowlist the Anthropic
SDK requires because constructing a client reads its configuration from the
environment. The set is closed and spelled out — `ANTHROPIC_BASE_URL`,
`ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_WEBHOOK_SIGNING_KEY`, `ANTHROPIC_LOG`,
`ANTHROPIC_CUSTOM_HEADERS` — and the task adds `--no-prompt`, so a read outside it
fails the run rather than being granted at an interactive prompt.
`ANTHROPIC_API_KEY` is not among them: the key is always passed to the
constructor, so the SDK never reads it. Nothing else is granted, so the tests have
no net, file, or subprocess access. CI runs the same task, so local and CI
permissions are one definition and widening the list takes a deliberate change
here.

Every `index.ts` wraps its handler in `withTelemetry('<function>', …)` and logs
through `log` from `_shared/telemetry.ts`, never `console` directly: each line
still reaches the console (and Supabase's function logs) and, with
`OTEL_EXPORTER_OTLP_ENDPOINT` set, is exported to Grafana Cloud with the
request's span (see
[`docs/operations.md`](../../docs/operations.md#edge-function-telemetry)).
`log` reads no environment, so the tests need no extra permission.

Pure logic sits in server-free sibling modules so tests never import an
`index.ts` (which would start `Deno.serve`): `_shared/up.ts`'s `UpClient` takes an
injectable `fetch` for stubbing HTTP, `up-sync/map.ts` holds the ledger mappers,
`up-webhook/signature.ts` holds the HMAC verification and `up-webhook/handle.ts`
the delivery flow with its I/O injected, `_shared/upWebhook.ts` the idempotent
webhook registration, `up-connect/connect.ts`
/ `up-disconnect/disconnect.ts` hold the connect/disconnect flows with their I/O
injected so the validate-then-store ordering is tested against fakes, and
`push-key/key.ts` / `push-test/send.ts` do the same for the push flows, and
`_shared/webpush.ts` — the VAPID-sign + aes128gcm + POST + 404/410 send path
that `push-test` and `notify-eval` share — is exercised against a stubbed
`fetch`, so the real VAPID signature and aes128gcm framing are asserted without
a push service; `_shared/apns.ts` (the ES256 provider token and APNs POST) is
tested the same way, verifying the signature against the generated key's
public half. On the same
pattern, `_shared/money.ts` holds the cents/date conversion shared by both
document-reading functions, `payslip-extract/{fields,extract}.ts` and
`deduction-extract/{fields,extract,groups}.ts` (and `trade-extract/{fields,extract}.ts`) hold their own field shaping and
extraction flow, and each function's `model.ts` takes an injectable `fetch` the
same way `UpClient` does, so the Anthropic request is asserted against a stub.
`_shared/redbark.ts`'s `RedbarkClient` takes the same injectable `fetch`;
`redbark-connect/connect.ts`, `redbark-connect-complete/complete.ts`, and
`redbark-disconnect/disconnect.ts` hold their flows with I/O injected on the
same pattern as the Up connect/disconnect flows, and `redbark-sync/{map,sync}.ts`
hold the account mapper and sync orchestration the way `up-sync/{map,sync}.ts` do.
The `openfeed-*` functions are split the same way over `_shared/openfeed.ts`'s
`OpenfeedClient`, whose tests verify its signed assertions and DPoP proofs against
generated keys.

## Up Bank sync

The Up integration uses a per-member personal access token and near-real-time
webhooks, with a scheduled poll as a backstop.

- **`_shared/up.ts`** — typed Up API client (bearer auth) for pinging the API,
  listing accounts, transactions, and categories, setting a transaction's
  category, and listing, creating, and deleting webhooks. `_shared/upWebhook.ts`
  registers a member's webhook idempotently: it keeps the stored one if Up still
  has it at the member's URL, deletes any other Nest webhook (Up never discloses
  a secret again), and creates one only under Up's 10-per-user cap. `_shared/upFailure.ts` maps a failed Up call to a stable `code` with
  fixed copy, as `_shared/redbarkFailure.ts` does for Redbark.
- **`up-connect`** — JWT-verified. Resolves the caller's member from the JWT
  (never the body), validates the posted `{ token, history }` (the token with
  `UpClient.ping()`), and on success stores the token encrypted in Vault with the
  instant `history` reaches back to, via the service-role-only `store_up_token`
  RPC. The token is never returned to the client. It then registers the member's
  webhook at `up-webhook?m=<member_id>` (best effort), storing its id and secret through `store_up_webhook`.
- **`up-disconnect`** — JWT-verified. Resolves the caller's member from the JWT,
  deletes their webhook at Up (best effort) and clears it through
  `clear_up_webhook`, then clears their Vault token via the service-role-only
  `clear_up_token` RPC.
- **`leave-household`** — JWT-verified. Calls `leave_household` as the caller,
  which moves their member and everything they own into a new household of
  their own (`household_sole_member` and `not_a_member` answer `409` with fixed
  copy; any other failure a bare `leave_failed` `500`), then moves each stored
  file it lists to the new household's Storage prefix with the service role,
  three attempts each. A file that will not move is logged and counted in
  `unmoved_files`; the leave stands. The flow (`leave.ts`) takes its I/O
  injected and is unit-tested.
- **`up-webhook`** — receives each member's Up webhook deliveries. It reads the
  member from `m`, verifies the `X-Up-Authenticity-Signature` HMAC-SHA256 over
  the raw body with that member's Vault secret (an unknown member, a missing
  secret, or a bad signature are one bare `401`), answers `PING` with `200`,
  re-reads a created or settled transaction with the member's token and upserts
  it through `sync_up_transactions`, refreshes the account's balance and warns of
  a low one when the row is new, and deletes a deleted one through
  `delete_up_transactions`. A failure a redelivery could fix is a `500`, so Up
  retries (see [`../../docs/up-ledger-sync.md`](../../docs/up-ledger-sync.md)).
- **`up-sync`** — manual/scheduled poll that reads each member's token, fetches
  from Up, and upserts (deduping on `external_id`): every account's balance,
  a savings goal for every saver with a target (`sync_up_goals`; a failed
  `GET /savers` changes no goal and fails nothing else), every transaction since
  each account's latest synced one (first run: from the member's history start, in
  resumable 90-day windows), and a 365-day rescan of the gift category that refreshes a transaction recategorised in the Up app. Transactions land
  through the `sync_up_transactions` RPC, which never writes `notes`, and a
  `429` from Up is retried after its `Retry-After`. JWT-verified-capable and
  scoped by caller: a member's Refresh from the PWA carries their JWT and the run
  is scoped to that member's household (`resolveCaller` → household id); the
  hourly cron presents the service-role key with no user and syncs every
  connected member. The token is read server-side only, via the service-role
  Vault RPC. The caller-scoping decision is the pure `membersToSync` in
  `up-sync/sync.ts` (household-scoped vs all), unit-tested against fakes. Once
  per run it also refreshes `up_category` from Up's `GET /categories` through
  the `sync_up_categories` RPC, and it registers a webhook, best effort, for a
  connected member without one, and warns of any spending account left below a
  member's threshold (`warnOfLowBalances`).
- **`up-categorise`** — JWT-verified. Takes `{ transaction_id, category_id }`
  (a Nest transaction id; an Up child category id, or null to clear it), reads
  the transaction through the caller's own RLS-scoped client, refuses a non-Up
  row, one Up marks uncategorisable, and an unknown or parent category, then
  `PATCH`es the category to Up with the caller's own Vault token and records it
  on the local row through the service-role-only `set_up_transaction_category`
  RPC, so the Gifts inbox reflects it straight away. Failures are a stable
  `code` with fixed copy: `invalid_request`, `transaction_not_found`,
  `not_up_transaction`, `not_categorisable`, `unknown_category`,
  `parent_category`, `save_failed` (Up took the category, the local write did
  not; no sync corrects it, so the caller retries), `server_error`, and from `_shared/upFailure.ts` `up_not_connected` (no
  token: connect Up in Connections), `up_auth_failed`, `up_rate_limited`
  (retryable), `up_transaction_not_found`, `up_rejected`, and `up_unavailable`.
  The flow is `up-categorise/categorise.ts`, unit-tested against fakes.

### Secrets

Never exposed to clients; held server-side only.

- **Up personal access token** — one per member, stored encrypted in Supabase
  Vault under the name `up_token:<member_id>`. It is written by `store_up_token`
  and read only by `up_token_for_member` — SECURITY DEFINER RPCs granted to
  `service_role` alone, so no client can read it. Members see a boolean status
  (`members.up_connected_at`), never the token. `up-sync` reads it with a
  service-role client.
- **Webhook secret** — one per member, returned by Up only when their webhook is
  registered and stored in Vault under `up_webhook_secret:<member_id>` by
  `store_up_webhook`, read only by `up_webhook_secret_for_member`, and cleared
  by `clear_up_webhook` (all service-role-only). It verifies that member's
  delivery signatures.
- **Service-role key** (`SUPABASE_SERVICE_ROLE_KEY`) and **`SUPABASE_URL`** —
  injected by the runtime; used by `up-sync` to bypass RLS for trusted writes.

Set local secrets in `supabase/functions/.env` (git-ignored) and deployed
secrets with `supabase secrets set`.

### Deploy & serve

All functions auto-deploy to prod on merge to `main`: the
`.github/workflows/deploy-functions.yml` workflow runs
`supabase functions deploy --project-ref dgfeittjtxjtgbretdkj` whenever a push to
`main` touches `supabase/functions/**` or `supabase/config.toml`. The deploy
authenticates with the `SUPABASE_ACCESS_TOKEN` GitHub Actions secret; if that
Supabase access token is rotated, update the secret or the deploy fails.

Bundling happens in a container, so the deploy step retries a failure that reports
`failed to bundle function: exit 125` — Docker could not start the bundler — while
failing at once on anything the CLI says about the sources. Its last step then runs
`pnpm check:function-drift`, which fails the run if any function here is missing
from prod, not serving, or older than the sources its bundle carries;
`.github/workflows/check-function-drift.yml` runs the same check every six hours.
See [`../../docs/operations.md`](../../docs/operations.md#deployment) for what each
side compares and why a function is dated by its bundle inputs rather than its
directory.

The per-function JWT posture lives in `config.toml`, so the "deploy all" is safe:
`up-connect`, `up-disconnect`, `leave-household`, `up-sync`, `up-categorise`, `changelog`, `push-key`, `push-test`,
`payslip-extract`, `deduction-extract`, `trade-extract`, `share-create`, `intent-summary`,
`goal-progress`, `pay-split`, `notify-eval`, `exchange-rate-sync`, `redbark-connect`, `redbark-connect-complete`,
`redbark-disconnect`, `redbark-sync`, `openfeed-connect`, `openfeed-connect-complete`,
`openfeed-disconnect`, and `openfeed-sync` are JWT-verified (the default, so they
carry no `config.toml` entry) — the caller is resolved from their JWT, so a
member can only touch their own token, their own devices, files in their own household,
their own household's share, and their own household's buffer and goals;
`up-sync`, `redbark-sync` and `openfeed-sync` calls from the apps carry the member's JWT
while their hourly crons present the service-role key, and `notify-eval` and
`exchange-rate-sync` are cron-only — the gateway verifies the
bearer and the handler admits nothing but a `service_role` one. `up-webhook`,
`eofy-share`, `eofy-share-file`, and `calendar-ics` are the `config.toml` entries
setting `verify_jwt = false`: Up calls the first unauthenticated (its HMAC
signature check is the security boundary), a tax agent opening a shared EOFY link
carries no Supabase session at all (their `share_grant` bearer token, resolved by
`_shared/shareGrant.ts`, is theirs), and a calendar app subscribed to the `.ics`
feed carries only its `calendar_feed` token (resolved by
`_shared/calendarFeed.ts`).

Serve locally against the running stack, or deploy a single function by hand:

```sh
supabase functions serve up-connect
supabase functions serve up-disconnect
supabase functions serve up-webhook
supabase functions serve up-sync
supabase functions serve up-categorise
supabase functions serve payslip-extract
supabase functions serve deduction-extract
supabase functions serve trade-extract
supabase functions serve eofy-share
supabase functions serve eofy-share-file
supabase functions serve share-create
supabase functions serve calendar-ics
supabase functions serve changelog
supabase functions serve push-key
supabase functions serve push-test
supabase functions serve notify-eval
supabase functions serve intent-summary
supabase functions serve goal-progress
supabase functions serve pay-split
supabase functions serve redbark-connect
supabase functions serve redbark-connect-complete
supabase functions serve redbark-disconnect
supabase functions serve redbark-sync
supabase functions serve openfeed-connect
supabase functions serve openfeed-connect-complete
supabase functions serve openfeed-disconnect
supabase functions serve openfeed-sync
supabase functions serve exchange-rate-sync

supabase functions deploy up-connect --project-ref dgfeittjtxjtgbretdkj
```

Webhooks register themselves: `up-connect` and `up-sync` register each
member's at the deployed `up-webhook` URL, so there is no manual step.

### Hourly sync schedule (prod)

`up-sync` is scheduled hourly by `20260719040000_up_sync_schedule.sql` using
`pg_cron` + `pg_net`. The migration is guarded on both extensions being
available, so it is a clean no-op on plain Postgres (CI, local) and only
schedules on Supabase. The scheduled command reads the invocation URL and key
from Vault at run time, so nothing secret is baked into the migration. To
activate it in prod, deploy `up-sync` and set two Vault secrets, then re-run the
migration:

- `up_sync_cron_url` — `https://<project-ref>.supabase.co/functions/v1/up-sync`
- `up_sync_cron_key` — the project service-role key

```sql
select vault.create_secret('https://<project-ref>.supabase.co/functions/v1/up-sync', 'up_sync_cron_url');
select vault.create_secret('<service-role-key>', 'up_sync_cron_key');
```

The job (`up-sync-hourly`) is idempotent across re-runs (it unschedules any prior
job first) and is skipped when the secrets are absent. Verify with
`select * from cron.job where jobname = 'up-sync-hourly';`.

### Daily notification schedule (prod)

`notify-eval` is scheduled once a day (`0 21 * * *` UTC ≈ 07:00 AEST) by
`20260905000000_notification_triggers.sql`, on the same `pg_cron` + `pg_net`
pattern and the same skip-if-absent guard. Activate it in prod by deploying
`notify-eval` and setting two Vault secrets, then re-running the migration:

- `notify_cron_url` — `https://<project-ref>.supabase.co/functions/v1/notify-eval`
- `notify_cron_key` — the project service-role key

```sql
select vault.create_secret('https://<project-ref>.supabase.co/functions/v1/notify-eval', 'notify_cron_url');
select vault.create_secret('<service-role-key>', 'notify_cron_key');
```

The job (`notify-eval-daily`) unschedules any prior job first and is skipped
when the secrets are absent. Verify with
`select * from cron.job where jobname = 'notify-eval-daily';`.

### Exchange rate schedule (prod)

`exchange-rate-sync` runs every six hours (`25 */6 * * *`), scheduled by
`20261215010000_budget_line_foreign_price.sql` on the same pattern and guard. It
reuses the up-sync secrets: the `up_sync_cron_key` bearer, and `up_sync_cron_url`
with its `/up-sync` suffix swapped for `/exchange-rate-sync`. Verify with
`select * from cron.job where jobname = 'exchange-rate-sync';`.

## Redbark bank sync

The Redbark integration syncs bank **accounts and balances only** — no
transactions, no brokerage/holdings — via a hosted Fiskil (AU CDR) consent
redirect rather than a pasteable token. There is no near-real-time webhook;
a scheduled poll is the only sync path.

- **`_shared/redbark.ts`** — typed Redbark API client (bearer key +
  `Redbark-Version` header) for pinging the API, listing a connection's
  accounts, reading a balance, and driving the Link Session / connection
  lifecycle.
- **`redbark-connect`** — JWT-verified. Resolves the caller's member from the
  JWT, starts a Redbark Link Session (`RedbarkClient.createLinkSession`), and
  returns `{ linkSessionId, url }` for the frontend to redirect the browser to.
  Unlike `up-connect` there is no credential to validate first: the
  platform-wide API key is already trusted server-side infrastructure.
- **`redbark-connect-complete`** — JWT-verified. Resolves the caller's member
  and household, resolves the named Link Session
  (`RedbarkClient.getLinkSession`), and on a `completed` session reads the
  resulting connection's institution (`RedbarkClient.getConnection`) and
  upserts a `redbark_connection` row keyed to the caller. A `pending` session
  is reported as `{ connected: false, status: 'pending' }` (a normal, expected
  state while Fiskil's consent flow is still open, not an error).
- **`redbark-disconnect`** — JWT-verified. Checks the named connection's
  `redbark_connection` row belongs to the caller (404 if it does not exist,
  403 if it belongs to a co-member), revokes it with Redbark
  (`RedbarkClient.deleteConnection`, treating Redbark's `connection_not_found`
  as already-gone rather than an error), and deletes the local row.
- **`redbark-sync`** — manual/scheduled poll that, per `redbark_connection`,
  lists its accounts, filters to `category = 'banking'` (brokerage has no home
  in the schema), reads each surviving account's balance, and upserts
  (deduping on `external_id`) via the `upsert_accounts` RPC — the same one
  `up-sync` uses. JWT-verified-capable and scoped by caller on the same
  `isServiceRoleToken` distinction `up-sync` uses (reused from
  `up-sync/auth.ts`): a member's Refresh from the PWA carries their JWT and
  the run is scoped to their household's connections; the hourly cron presents
  the service-role key and syncs every household. Per member, once every one
  of their connections has been read this run, `reconcile_source_accounts`
  reconciles that member's Redbark accounts against the union of ids present
  across all of their connections. Every `redbark_connection` belongs to
  exactly one member (Redbark exposes no ownership field), so there is no
  joint reconcile pass the way Up has one.

### Secrets

Never exposed to clients; held server-side only.

- **Redbark API key** (`REDBARK_API_KEY`) — one platform-wide key covering
  every bank connection the household makes, unlike Up's per-member token. A
  plain edge function secret, not Vault; every Redbark function reads it from
  the environment. Absent, each function returns a `500`
  ("Redbark is not configured").
- **Service-role key** (`SUPABASE_SERVICE_ROLE_KEY`) and **`SUPABASE_URL`** —
  injected by the runtime; used by `redbark-sync` to bypass RLS for trusted
  writes.

Set local secrets in `supabase/functions/.env` (git-ignored) and deployed
secrets with `supabase secrets set`.

### Hourly sync schedule (prod)

`redbark-sync` is scheduled hourly by `20260919040000_redbark_sync_schedule.sql`
using `pg_cron` + `pg_net`, on the same guard-and-skip pattern as `up-sync`'s
schedule. To activate it in prod, deploy `redbark-sync` and set two Vault
secrets, then re-run the migration:

- `redbark_sync_cron_url` — `https://<project-ref>.supabase.co/functions/v1/redbark-sync`
- `redbark_sync_cron_key` — the project service-role key

```sql
select vault.create_secret('https://<project-ref>.supabase.co/functions/v1/redbark-sync', 'redbark_sync_cron_url');
select vault.create_secret('<service-role-key>', 'redbark_sync_cron_key');
```

The job (`redbark-sync-hourly`) is idempotent across re-runs (it unschedules
any prior job first) and is skipped when the secrets are absent. Verify with
`select * from cron.job where jobname = 'redbark-sync-hourly';`.

## openfeed bank sync

The openfeed integration syncs bank **accounts and balances only**. The flow, statuses and
failure handling are in [`docs/openfeed-ingestion.md`](../../docs/openfeed-ingestion.md);
secrets and the cron are in [`docs/operations.md`](../../docs/operations.md#openfeed-setup).

- **`_shared/openfeed.ts`** — the OAuth and API client.
- **`_shared/openfeedFailure.ts`** — a failed call's stable `code` and fixed copy.
- **`openfeed-connect`** — starts a connection, or a change to one, and returns the URL to
  open.
- **`openfeed-connect-complete`** — takes what openfeed returned the member with, and
  connects them or answers with the consent page to open.
- **`openfeed-disconnect`** — deletes the member's connection and openfeed data, then
  revokes the grant where openfeed allows it.
- **`openfeed-sync`** — reads each connection's accounts and balances: the caller's own, or
  every one for the hourly cron.

## Payslip extraction

`payslip-extract` reads the figures off an uploaded payslip so the member can
confirm them. **It never writes a payslip figure anywhere**: it returns the fields
it read, the manual entry form pre-fills from them, and the member's own save is
what persists. A wrong tax figure saved silently is worse than no extraction at
all, so there is no write path in the function — no table, no RPC, no Storage
write — which also means a failure at any step can leave nothing half-written.

- **Request** — `POST { "path": "<household_id>/…" }`, the object path of a file
  the client has *already* uploaded to the private `payslips` bucket (the file is
  the auditable record whether or not extraction succeeds, so it is uploaded
  first). JWT-verified: the caller is resolved to their own member and household
  from the JWT, and the path's first segment must be that household — defence in
  depth on top of Storage RLS, because the path comes from the client. The object
  is then downloaded with the service role.
- **Model** — Claude Haiku 4.5, pinned to its dated snapshot
  (`claude-haiku-4-5-20251001`) alongside the other pinned dependencies. Structure
  is forced with a tool schema rather than parsed out of prose, and every field in
  it is nullable, so a slip without super — or a figure the model cannot find —
  comes back null rather than invented. PDFs go as a `document` block, photos and
  scans as an `image` block (JPEG, PNG, GIF, WebP); any other type is never sent.
- **Money** — the model reports each amount as the **literal text printed on the
  slip** (`"4,120.50"`, `"$1,234"`); `money.ts` converts it to integer cents with
  integer arithmetic on the digit strings. The model is never asked to multiply by
  100, and `parseFloat(text) * 100` is never used (it loses a cent on amounts like
  `8.29`). Text that is not unambiguously an amount yields null, never a number.
- **Response** — `{ model, fields, text, missing, unreadable }`: `fields` holds
  the column-shaped values (ISO dates, `*_cents` integers, null where
  unavailable), `text` the literal strings that were read so the form can show
  what the model saw, `missing` the fields the slip did not show, and `unreadable`
  the fields whose text could not be converted safely. A partial extraction is a
  success — the member fills the gaps.
- **Failures** — `400` bad path or empty file, `403` a path outside the caller's
  household, `404` no such object, `415` with `{ code: 'unsupported_type' }` for a file type the model cannot read (the file stays attached and the form says it cannot be read automatically), `413` a file
  past the size cap (5 MiB for an image, 20 MiB for a PDF, both sized so base64
  stays inside the Messages API's per-image and 32 MB request limits), `422` the
  model reporting the document is not a payslip — or declining to read it at all,
  which is a content problem rather than a server one — `429` an upstream rate limit,
  `502` an API error or unusable model output, `504` a timeout, and `503` with
  `{ configured: false }` when the API key is unset — an honest "the feature is
  off, enter it by hand" rather than a 500 that looks like a bug.

## Receipt extraction

`deduction-extract` reads the fields off an uploaded deduction receipt so the
member can confirm them, on the same shape as `payslip-extract`: JWT-verified,
takes an already-uploaded object path, checks the path's household prefix,
downloads with the service role, and forces a tool schema over Claude Haiku 4.5.
It **never writes a deduction anywhere** — same reasoning as payslip extraction —
and shares its money/date conversion (`_shared/money.ts`) and its Vault-held API
key (`anthropic_api_key`).

- **Request** — `POST { "path": "<household_id>/<deduction_id>/…", "category",
  "financialYear", "memberId"? }`, the object
  path of a file the client has *already* uploaded to the private `receipts`
  bucket (Storage has no foreign key, so the upload can happen before the
  deduction row exists — see [`../../CLAUDE.md`](../../CLAUDE.md)'s Tax
  deductions section).
- **Fields** — a receipt states less than a payslip does, so the schema asks for
  three: `description` (the merchant/business name, or — absent one — what was
  purchased), `deduction_date` (the date of purchase, converted to ISO by the
  model as `payslip-extract` converts its dates), and `amount` (the printed TOTAL,
  never a subtotal or a single line item, reported as literal text and converted
  to cents in `_shared/money.ts`, never by the model).
- **Group** — given a `memberId`, and unless the category is `donation`,
  `groups.ts` loads that member's `standard` groups for the year, filtered by the
  caller's own household since the service role bypasses RLS. Each group's name and
  its latest payments' descriptions and dates (up to eight distinct descriptions)
  are **sent to Anthropic with the receipt**, as delimited data under short labels,
  and the tool gains a nullable `group` limited to those labels. The label maps back
  to an id in TypeScript and is returned as `fields.group_id`, which is absent when
  no group clearly fits. A failed lookup is logged and the receipt read without a
  suggestion; with no groups the prompt and tool say nothing about them.
- **Response** — `{ model, fields, text, missing, unreadable }`, the same shape as
  `payslip-extract`'s: `fields.description` is the read text directly (no
  conversion applies to it), `fields.deduction_date` and `fields.amount_cents`
  are the converted values, `text` carries the literal date/amount strings read,
  and `missing`/`unreadable` say which fields the receipt did not show versus
  which were read but could not be converted safely.
- **Failures** — the same taxonomy as `payslip-extract`: `400`/`403`/`404`/`415`/
  `413` on the request or file (`415` carries `code: 'unsupported_type'`), `422` when the model reports the document is not
  a receipt (`notReceipt: true`) or declines to read it, `429` a rate limit,
  `502` an API error or unusable output, `504` a timeout, and `503` with
  `{ configured: false }` / `{ outOfCredit: true }` / `{ keyRejected: true }` for
  the three operator-fixable "reading is off" cases.

## Trade extraction

`trade-extract` reads the share and ETF trades off an uploaded broker contract
note, trade confirmation, or statement so the member can confirm them, on the
same shape as `deduction-extract`: JWT-verified, takes an already-uploaded object
path in the private `receipts` bucket, checks the path's household prefix,
downloads with the service role, and forces a tool schema over Claude Haiku 4.5.
It **never writes a trade anywhere**; it shares `_shared/money.ts` and the Vault
key (`anthropic_api_key`). It is deployed with every other function on merge
(`deploy-functions.yml`) and needs no `config.toml` entry, no vendored package
beyond `@nest/tax` (already vendored), and no new secret.

- **Request** — `POST { "path": "<household_id>/<document_id>/…", "financialYear": 2027 }`.
  Both are required; a yearless date resolves within that financial year's
  1 July – 30 June window.
- **Fields** — the schema asks for a list of trades, each with `ticker`, `side`,
  `trade_date`, `units`, `price_per_unit`, and `brokerage_fee`, all nullable text
  as printed. At most 100 trades are read from one document; an answer cut off
  mid-list is rejected as unreadable rather than read as a shorter statement.
- **Response** — `{ model, trades }`, where each trade is
  `{ fields, text, missing, unreadable }`: `fields` holds the converted values
  (`ticker` upper-case, `side` `buy`/`sell`, `traded_on` ISO date, `units` as a
  number of at most six decimal places, `price_per_unit_microdollars` — the exact
  price in millionths of a dollar, so `33.083072` is `33083072` — and `fee_cents`,
  the brokerage including GST), and `missing`/`unreadable` say which fields the
  document did not show versus which were read but could not be converted safely
  (a price finer than six decimal places is unreadable, never rounded).
- **Failures** — every failure is `{ code, error }`: a stable `code` and fixed copy
  of ours. Nothing the model or the Anthropic API said reaches the client; the
  upstream error is logged with `console.error`. Codes: `path_required`,
  `financial_year_required` (`400`), `wrong_household` (`403`), `household_not_found`,
  `file_not_found` (`404`), `file_empty` (`400`), `unsupported_type` (`415`),
  `file_too_large` (`413`), `not_trade_document`, `no_trades`, `refused` (`422`),
  `rate_limited` (`429`), `unreadable`, `unavailable` (`502`; only `unavailable`
  invites a retry), `timeout` (`504`), and `not_configured`, `out_of_credit`,
  `key_rejected` (`503`, the three operator-fixable "reading is off" cases).

### Secret

- **`anthropic_api_key`** — one household-wide Anthropic API key, held in Vault
  and readable only by the SECURITY DEFINER `anthropic_api_key()` function
  granted to `service_role` alone (`20260812000000_anthropic_api_key.sql`), which
  each extraction function calls with its own service-role client. It is never
  returned to a client. The operator sets it by hand; see
  [`docs/operations.md`](../../docs/operations.md).

## EOFY sharing

A household shares its EOFY summary with a tax agent via a scoped, time-limited,
read-only bearer token (`share_grant` — see
[`../migrations/20260831000000_share_grant.sql`](../migrations/20260831000000_share_grant.sql)),
never a Supabase account or Google OAuth. Three functions:

- **`share-create`** — JWT-verified, called from the EOFY tab. Runs
  `create_share_grant` as the caller (their own JWT-scoped client, so
  `auth.uid()` resolves and the RPC's own household lookup applies), which
  mints a 64-hex-char token and replaces any grant the household already had.
  When `resend_api_key` is set, emails the link
  (`{PWA_APP_URL}/share/eofy/{token}`) to the recipient via the Resend API. The
  grant is minted either way — an email failure never leaves the household
  without a link — and the response's `{ token, expiresAt, emailSent }` lets
  the PWA show/copy the link as a fallback whatever `emailSent` says. Pure flow
  logic (the resolve-then-mint-then-email ordering) lives in `create.ts`,
  DI-tested against fakes.
- **`eofy-share`** — `verify_jwt = false`. Takes `POST { token }`, resolves it
  against `share_grant` (`_shared/shareGrant.ts`), and — on a service-role
  client, since the caller has no `auth.uid()` for the household's own RLS to
  match — returns the same raw rows `EofySection.tsx` loads for the
  household's own EOFY tab (inflows, tax profiles, super contributions and
  profiles, HELP debts, deductions and their groups, and payslips), scoped by hand to the
  grant's household and, where the corresponding hook is FY-scoped, its
  financial year. It also returns each `savings_goal`'s rate, manual balance and
  saver link (never its name, target or date) and a minimal per-account
  balance set (`{ id, owner_member_id, balance_cents }`, rebuilt from `accounts`
  and `account_balance`) so the shared view feeds a goal's projected savings
  interest into the tax estimate the same way the household's own tab does.
  `deductionReceipts` is pre-filtered to the deductions already in scope. Data
  shaping lives in `data.ts`, DI-tested against fakes.
- **`eofy-share-file`** — `verify_jwt = false`. Takes
  `POST { token, bucket, path }` (`bucket` is `'receipts'` or `'payslips'`) and
  signs a 5-minute Storage URL for one deduction receipt or payslip document —
  shorter than the household's own hour-long signed URLs, since this is a
  lower-trust anonymous bearer. This is the feature's main new security
  surface: an anonymous bearer's token grants no blanket Storage access, only
  a signed URL for a file the scope check proves belongs to the resolved
  grant's household and financial year (the path's household-prefix check,
  then a database lookup of the receipt/payslip row itself) — the whole of the
  boundary, not a convenience on top of Storage RLS, which never matches an
  `auth.uid()`-less caller anyway. Logic lives in `file.ts`, DI-tested against
  fakes covering a path from another household, one from an out-of-scope
  financial year, and one with no matching row. A file that is not a PDF or a
  JPEG/PNG/GIF/WebP image is signed with Storage's `download` option
  (`_shared/fileType.ts`), so HTML or SVG is saved rather than rendered.

Both anonymous functions report the identical generic 401 whether a token is
malformed, matches nothing, or has expired — `_shared/shareGrant.ts` never
distinguishes "expired" from "never existed" in the response.

### Secret

- **`resend_api_key`** — the Resend API key `share-create` emails with, held
  in Vault and readable only by the SECURITY DEFINER `resend_api_key()`
  function granted to `service_role` alone
  (`20260831000000_share_grant.sql`), mirroring `anthropic_api_key()`. It is
  never returned to a client. Two plain environment variables,
  `PWA_APP_URL` and `RESEND_FROM_ADDRESS`, round out the setup — see
  [`docs/operations.md`](../../docs/operations.md#resend_api_key-and-pwa_app_url-setup-eofy-sharing).

## Calendar feed

The household's money dates are served as a subscribable iCalendar (`.ics`) feed
so members see them in whatever calendar app they already use. The reader is a
calendar server with no Supabase session, so the token in the URL is the whole
credential — the same shape EOFY sharing uses, without the expiry.

- **`calendar-ics`** — `verify_jwt = false`. Answers a `GET` (or `HEAD`) with the
  feed token as a trailing path segment (`…/calendar-ics/<token>[.ics]`) or
  `?token=`, hashes it, and looks `calendar_feed` up by `token_hash`
  (`_shared/calendarFeed.ts`). A missing, malformed, or unknown token all get an
  identical bare `404`. On a match it reads the household's `inflows`,
  `savings_goal`, and Temporary `budget_line` rows (a goal on a member's individual saver
  only in a one-member household) on a service-role client (the
  subscriber has no `auth.uid()` for the household's own RLS to match) and
  renders them as all-day events over a rolling −1…+12-month window, each with a
  deterministic `UID` so a re-fetch updates an event in place. `runCalendarIcs`
  owns the flow and `events.ts` the ICS rendering, both DI-tested against fakes.
  See [`../../docs/calendar-feed.md`](../../docs/calendar-feed.md).

## Changelog ("What's new")

The in-app changelog reads recent user-facing changes from GitHub at runtime.
Because `willsawyerrrr/nest` is private, the GitHub token stays server-side and
the function proxies the API.

- **`changelog`** — JWT-verified, so only signed-in users can call it. Fetches
  merged-commit subjects on `main` and open PR titles (in progress) from the
  GitHub REST API, keeps only user-facing Conventional Commit types (feat / fix /
  perf) while excluding `ci`-scoped entries (CI/plumbing, not user-facing), and
  returns the shaped lists. It takes an optional `sha` in the request body — the
  client's build commit — and splits the raw newest-first commit list at that
  commit (prefix-matched, fail-open): that commit and older are `implemented` (so
  a stale/cached PWA never shows entries newer than its build), the commits newer
  than it are `available` (the deployed changes the running build is missing, so
  the tab can offer a reload to the latest version); open PRs are unaffected.
  A native app also sends its `channel` (`testflight` or `homebrew`; anything else
  is ignored), since its builds are published some time after a merge, or not at
  all. `available` then stops at the channel's newest published build: the
  `testflight` git tag, or the `v<version>` tag of the `version` in the tap's
  `Casks/nest.rb`. The published and running builds' histories are each read from
  their own ref, so an unpublished commit is in neither list. An unknown published
  build offers nothing; an unknown or missing `sha` offers nothing and lists the
  published history as `implemented`. The
  parsing, split, and filtering are the pure `parseChangelogSubject` /
  `splitCommitsAtSha` / `runChangelog` in `changelog/changelog.ts` (HTTP
  injected), unit-tested against a stubbed `fetch`. A GitHub failure surfaces as a
  `502`.

### Secret

- **`GITHUB_CHANGELOG_TOKEN`** — a fine-grained GitHub PAT scoped to the `nest`
  repo with **Contents: Read** and **Pull requests: Read**. When it is unset the
  function returns `{ configured: false, available: [], implemented: [],
  inProgress: [] }` so the UI shows a "not configured yet" note instead of an
  error. Set it locally in
  `supabase/functions/.env` and in prod with
  `supabase secrets set GITHUB_CHANGELOG_TOKEN=<pat>`.

## Web Push and APNs

Alerts reach the installed PWA over Web Push — payload encryption per
[RFC 8291](https://www.rfc-editor.org/rfc/rfc8291) (aes128gcm) and application
server auth per [RFC 8292](https://www.rfc-editor.org/rfc/rfc8292) (a VAPID JWT,
ES256) — and the native iOS app over APNs (`_shared/apns.ts`: an ES256 provider
token signed with the `.p8` key from `apns_keys()`, then an HTTP/2 POST of
`{ aps: { alert: { title, body }, sound }, url }` to `api.push.apple.com` or
`api.sandbox.push.apple.com` per the device's `environment`, with the bundle id as
`apns-topic`; `410` and `400 BadDeviceToken` prune the `apns_device` row, anything
else is transient). Either channel may be unconfigured and is then skipped.
`push-key` and `push-test` are JWT-verified and resolve the caller from their
JWT, so a member reaches only their own devices; `notify-eval` is the daily cron
that decides when to notify.

- **`push-key`** — returns `{ publicKey }`, the VAPID public key the client passes
  to `pushManager.subscribe({ applicationServerKey })`. Served rather than baked
  into the build so rotating the keypair is a Vault change with no rebuild. When
  the secrets are unset it answers `503 { error }`, never a null key a caller
  might subscribe with unchecked.
- **`push-test`** — POST. Loads the caller's own `push_subscription` and
  `apns_device` rows and sends a test notification to each, answering
  `{ devices, sent, pruned, failed }` (plus `failures: [{ channel, reason }]`
  naming why a device was unreachable, e.g. an APNs `reason`, when known). Every device is attempted independently, so
  one failing endpoint neither aborts the others nor loses the summary. A `404` or
  `410 Gone` means the device unsubscribed, so that row is deleted; every other
  failure leaves the row alone for the next attempt. The payload is
  `{ title, body, url }`, with `url` (`/household`) the target for the service
  worker's `notificationclick` and the native app's notification tap. Devices
  of a channel with no credentials count as `failed`; `503` is answered only when
  no device's channel is configured.

- **`notify-eval`** — the once-daily evaluator that decides _when_ to notify.
  A `pg_cron` schedule (`20260905000000_notification_triggers.sql`) POSTs it
  with the service-role key; the default JWT posture verifies that key and the
  handler rejects anything but a `service_role` bearer, so only the cron starts
  a run. With a service-role client it reads every household's plan, checks
  its conditions against today's data with the pure `@nest/plan` / `@nest/tax`
  engines —

  - **buffer_negative** — the fortnightly buffer (`summarise().afterSaving`) is
    below zero, whatever the pay cycle; the shortfall is stated for the household's
    pay cycle. Dedupe key: the financial year containing the household's local
    day, re-notified after 14 days.
  - **goal_eta_slipped** — a dated savings goal's `projectGoal()` completion is
    past its `target_date` (or unreachable); one Up manages only once a budget line
    funds it, and never a Maybuy. A goal on a member's individual saver reaches that member alone.
    Dedupe key: `<goal_id>:<target_date>`.
  - **pay_split_change** — a `budget_line` starting or stopping after the last pay
    and by the next one changes an account's rounded pay split, and the account's
    `pay_split` row does not already hold the new amount. Only for a household
    with a pay account or a confirmed split; each member's firing names only the
    accounts they see (`notify-eval/paySplitChange.ts`). Dedupe key:
    `<next payday>:<dated changes>`.
  - **temporary_item_expiring** — a Temporary `budget_line` active today has
    its last active day (the day before `retired_on`) within 14 days of the
    household's local day. Dedupe key: the line id.
  - **fy_boundary** — the household's local day is within 14 days of 30 June.
    Dedupe key: the financial year containing it.
  - **gift_purchase_unassigned** — a `gift_purchase` created in the last 7 days
    with neither `gift_budget_id` nor `gift_discretionary_budget_id`. Dedupe
    key: the purchase id.
  - **gift_candidate_new** — a `transactions` row (`external_category =
    'gifts-and-charity'`) that entered the category in the last 7 days
    (`external_category_since`) and was posted within the last 365, that
    no `gift_purchase.transaction_id` links and no `gift_transaction_dismissal`
    sets aside. Dedupe key: the transaction id. Restricted to the member who
    can see the transaction's account (`accounts.owner_member_id`; a joint
    account notifies both).
  - **transaction_review** — the backstop for the prompt `up-sync` and
    `up-webhook` send as each Up transaction lands: a categorisable, unreviewed
    row first seen in the last 2 days, dated by Up within 48 hours of that first
    sight. Dedupe key: the transaction id. Restricted to an individual
    account's owner, or a joint account's purchaser (`_shared/transactionReview.ts`).

  — and for each member with a device, the trigger left on
  (`notification_preference`; absent ⇒ on, except `transaction_review`, which is
  opt-in), not restricted away by the firing's own member
  scope, and with no matching `notification_log` row in the dedupe window,
  sends `{ title, body, url }` to each of its devices via
  `_shared/webpush.ts` and `_shared/apns.ts` and appends a `notification_log`
  row. A row is written only once a device took the push, so a run where every
  endpoint failed transiently is retried the next day. Dead endpoints and tokens
  are pruned from their own tables. A member with only native devices is notified
  like any other. The decision logic is the
  pure, DI-tested `notify-eval/eval.ts`; its `buffer_negative` figure is the
  shared household buffer (see [Household buffer](#household-buffer)). The
  delivery loop is `_shared/notify.ts` and its service-role wiring
  `_shared/notifyClient.ts`, which `up-sync` and `up-webhook` call
  (`promptReviewOfInserted`) with the rows `sync_up_transactions` reports newly
  inserted, best effort, so a failure costs the ingestion nothing.

`@nest/plan` and `@nest/tax` reach the edge runtime through
`_shared/vendor/`. The Supabase CLI bundles each function inside a container
that sees only `supabase/functions/`, so an import that reaches `../../packages`
fails the deploy. `scripts/vendor-edge-packages.js` (`pnpm vendor:edge`) copies
`packages/{plan,tax}/src` verbatim into `_shared/vendor/`, `deno.json` maps the
two specifiers there, and CI's `pnpm check:vendor-edge` fails when the copy has
drifted from the packages, which stay the single source of truth. `deno fmt`
and `deno lint` skip the vendored tree; `deno check` still type-checks it.

The crypto is `@negrel/webpush` (WebCrypto only, no npm shims), pinned in
`deno.json` and `deno.lock` like every other dependency. `_shared/webpush.ts` is
the send path both `push-test` and `notify-eval` call: `createPushSender` binds
one application server to the Vault keypair and returns a per-device sender, and
the module supplies the two pieces the library leaves to the caller — converting
the stored base64url keypair into the JWK pair WebCrypto imports, and classifying
a failure as a dead endpoint or a transient one.

Deciding **per-member, per-timezone** when the daily run fires is a follow-up;
the schedule is one fixed UTC hour (≈ morning AEST) for every household.

### Secrets

The VAPID keypair lives in Vault, read only by the service-role-only
`vapid_keys()` RPC — one call returning all three, because a send needs all three
at once. There is no store RPC: the operator sets and rotates them by hand.

- **`vapid_public_key`** — base64url uncompressed P-256 point (65 bytes).
- **`vapid_private_key`** — base64url 32-byte P-256 scalar.
- **`vapid_subject`** — a `mailto:` (or `https:`) contact URI for the push
  service's admins; RFC 8292 requires it, and a malformed one is refused before
  any push is attempted.

Generation, the exact `vault.create_secret` calls, rotation, and the iOS
install/version requirements are in
[`docs/operations.md`](../../docs/operations.md#web-push-vapid-keypair-setup).

## Exchange rates

A manual budget line priced in another currency converts to AUD at the latest
rate in `exchange_rate` (see
[`../../docs/budget-and-savings.md`](../../docs/budget-and-savings.md#foreign-prices)).

- **`exchange-rate-sync`** — POST, cron-only (a `service_role` bearer; anything
  else gets `403`). Fetches the European Central Bank's daily reference rates
  from Frankfurter (`api.frankfurter.dev/v1/latest?base=AUD`, no key) and passes
  them to the `apply_exchange_rates` RPC, which stores them and reprices every
  live foreign line, answering `{ date, currencies, repriced }`. A fetch, parse
  or RPC failure answers `502` with `code: 'rates_unavailable'`. `rates.ts`
  (`fetchRates` / `parseRates`, the response validated before anything is
  written) is unit-tested against a stubbed `fetch`.

## Household buffer

The PWA Summary's on-screen "fortnightly after saving" figure — the row shaping,
the tax estimate, and `summariseHouseholdFromRows`'s whole-year + active-now
double reconciliation — is the `@nest/household` package, imported here as the
vendored copy under `_shared/vendor/household/` and by the PWA directly, so there
is one implementation. The tax and plan math itself stays in `@nest/tax` /
`@nest/plan`. `_shared/householdBuffer.ts` is the remaining edge-only glue:
`loadBudgetSummaryBundle` (scoped to the financial year containing the household's
local day) and `readHouseholdTable`, the service-role row load both consumers wire in, `loadPayCycles` (the household's
pay cycle history, empty and so fortnightly when it cannot be read), plus `toSaverRows` for the `accounts` / `account_balance`
split. The breakdown- and gift-derived budget lines are read straight from
`budget_line`: the `reconcile_derived_lines` triggers keep their annual
`amount_cents` canonical, so unlike the PWA (which re-derives them) the buffer
trusts the row and reads none of the breakdown or gift tables. `notify-eval`'s
`buffer_negative` trigger and `intent-summary` both call it, so the Siri figure
and the app's Summary never disagree; `_shared/householdBuffer_parity_test.ts`
runs the package's golden fixtures through the vendored copy to hold the two in
step.

- **`intent-summary`** — POST, no body, `Bearer` Supabase access token.
  JWT-verified: `_shared/caller.ts` resolves the caller's member, then one
  `members` read gives their household. The rows load on a service-role client
  (the buffer reads across the whole household, past the per-account
  balance-privacy boundary) and the response is
  `{ fortnightlyAfterSavingCents, cadence, afterSavingCents }` — the exact on-screen
  Summary buffer, per fortnight and over the household's pay cycle, `cadence`.
  The pure flow is `intent-summary/run.ts` (`runIntentSummary`), DI-tested
  against fakes. Serves the iOS App Intent behind "what's my Nest buffer".
- **`goal-progress`** — POST, no body, `Bearer` Supabase access token.
  JWT-verified, the same caller → household resolution as `intent-summary`. Loads
  `savings_goal` plus the household's synced Up savers on a service-role client,
  resolves each goal's saved amount (a linked saver's synced balance where it
  links one, else `current_balance_cents`), leaves out the goals on a co-member's
  individual savers (`_shared/goalVisibility.ts`), and answers
  `{ goals: { name, savedCents, targetCents }[], totalSavedCents, totalTargetCents }`
  with `goals` ordered dated-first. The pure shaping and flow are
  `goal-progress/run.ts` (`shapeGoalProgress` / `runGoalProgress`), DI-tested.
  Serves the iOS App Intent behind "how are my Nest savings goals".
- **`pay-split`** — POST, no body, `Bearer` Supabase access token. JWT-verified,
  the same caller → household resolution as `intent-summary`. Loads
  `budget_line`, `savings_goal`, `member_allowance`, `members`, `accounts`,
  `inflows`, the pay cycle and the household's `pay_account_id` on a service-role client and derives the
  Splits tab's recommendation for the next pay with the vendored `@nest/plan` routing, answering
  `{ cadence, hasPayAccount, splits, totalCents, totalCycleCents, stays,
  unassignedFortnightlyCents, unassignedCycleCents }` (each entry `{ accountId, name,
  fortnightlyCents, cycleCents }`, both rounded up to $5, by name). The `cycle` figures
  are for the household's pay cycle, `cadence`. The pure shaping and flow are `pay-split/run.ts` (`shapePaySplit` /
  `runPaySplit`), DI-tested. Serves the iOS App Intent behind "how does my pay
  split in Nest".
