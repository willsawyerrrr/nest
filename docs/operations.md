# Operations

The concrete runbook for the deployed project: where it runs, what deploys it,
and the one-off setup each moving part needs. For the conceptual pipeline see
[`architecture.md`](architecture.md); for the RPC contracts and schema see
[`data-model.md`](data-model.md).

## Environments

- **Production app** — <https://nest.willsawyerrrr.dev>.
- **Supabase** — production project ref `dgfeittjtxjtgbretdkj`, Sydney region,
  Pro tier (no project pausing; daily backups).

## Deployment

Every deploy runs through the workflows below. The Supabase GitHub integration
is deliberately disconnected — with it connected, Supabase's own "deploy to
production" applied migrations on merge in parallel with
`deploy-migrations.yml`, a second writer against one migration history that
surfaced as a failing "Supabase Preview" check when the two disagreed. The
repo's workflows plus the six-hourly drift checks (migrations, functions, and
`pg_cron` jobs) are the whole of the
migration and function deploy path; nothing is applied from the Supabase
dashboard. Reconnecting the integration means turning "deploy to production"
off in its settings.

- **Migrations** auto-deploy on merge via
  `.github/workflows/deploy-migrations.yml`: a push to `main` touching
  `supabase/migrations/**` links the production project and runs
  `pnpm exec supabase db push --linked --include-all --yes`. SQL migrations
  under `supabase/migrations/` are authoritative for the schema. It
  authenticates with the same `SUPABASE_ACCESS_TOKEN` Environment variable and
  the same lockfile-pinned CLI as the function deploy below.
  - No database password is involved. `db push --linked` mints a temporary login
    role through the Management API, so the access token is the only credential
    the workflow holds.
  - `--include-all` applies a migration whose version sorts below the head of the
    remote history. Without it `db push` refuses the whole batch and skips those
    files on every later run, so a migration merged behind one with a higher
    version would never reach prod.
  - `--yes` answers the confirmation prompt, making the run deterministic rather
    than dependent on an unattended prompt timing out into its default.
  - `db push` reads the project from the linked-project file rather than a
    `--project-ref` flag, which is why `supabase link --project-ref
    dgfeittjtxjtgbretdkj` runs first.
  - Like the function deploy, it takes `workflow_dispatch`
    (`gh workflow run "Deploy migrations"`) and serialises runs through a
    `deploy-migrations` concurrency group that queues rather than cancels — two
    overlapping runs must never interleave against one migration history.
  - A migration's version — the 14 digits before the first underscore of its
    filename — is the primary key Supabase records it under in
    `supabase_migrations.schema_migrations`, so it must be unique across the
    directory. A version already recorded is skipped without an error, so a
    duplicate means one of the pair merges green and never applies; CI's `check`
    job asserts uniqueness (`pnpm check:migrations`).
  - The last step of the deploy re-reads the remote history and fails the run if
    anything in the directory is still unapplied, because `db push` exits 0
    having skipped a version already recorded. A green deploy therefore means
    every migration applied, not merely that the push returned.
- **Migration drift** is caught by `.github/workflows/check-migration-drift.yml`,
  which fails when prod's applied migrations do not match
  `supabase/migrations/`. It runs on two triggers, covering different failures:
  - Every six hours (`cron: '17 */6 * * *'`, off the top of the hour where
    GitHub's scheduler is busiest) plus `workflow_dispatch`. The schedule is what
    catches a migration no deploy trigger ever fired for — one merged by a commit
    that touched nothing under `supabase/migrations/**`, or left behind by a
    deploy that failed unnoticed. Six hours bounds how long such a gap can hide
    at four runs a day rather than an hourly schedule's twenty-four.
  - As the deploy workflow's final step, which catches a partial or silently
    skipped application at the moment it happens.
  - Both invoke `pnpm check:migration-drift`
    (`scripts/check-migration-drift.js`), which reads
    `supabase migration list --linked --output-format json`. That command reports
    the local directory and the remote history table side by side and emits a
    structured document, so the versions come out of a JSON field rather than its
    human table — which is what it prints by default outside an agent session.
    The read is genuinely read-only: it opens no transaction and does not create
    a `supabase_migrations` schema where one is absent. Like `db push --linked`
    it mints a temporary login role through the Management API, so
    `SUPABASE_ACCESS_TOKEN` is the only credential and no database password is
    involved.
  - **A migration in the directory that prod has not applied fails the run.** The
    failure names each file, dates it by when it landed on `main`, and points at
    `gh workflow run "Deploy migrations"`.
  - **A version applied to prod with no file in the directory warns.** It means
    the schema cannot be rebuilt from the repo, which is worth knowing, but it has
    no automated remedy — someone has to decide between committing the migration
    that produced it and clearing the row with
    `supabase migration repair --status reverted <version>`. Failing on it would
    leave the schedule permanently red and train everyone to ignore the signal
    that does have a fix.
  - The scheduled run passes `--grace-minutes=30`, so a migration that landed on
    `main` within the last half hour is reported as an in-flight deploy rather
    than as drift — that is the window in which a deploy is legitimately still
    queued or running. Ages come from
    `git log -1 --format=%cI --diff-filter=A -- <file>`, which is why both
    workflows check out with `fetch-depth: 0`; a file with no commit behind it
    gets no grace. The post-deploy step passes no grace window at all: the push
    has just returned, so anything unapplied there is unapplied for good.
- **Generated-types drift** is a separate, PR-time gate: the `rls` CI job stands
  up Postgres, applies every migration, and runs
  `node scripts/gen-db-types.js --check` (`pnpm check:types`), failing when
  `apps/pwa/src/lib/database.types.ts` differs from what
  `supabase gen types typescript` produces from that schema. Unlike the drift
  check above it needs no credential — it introspects a local database, not prod
  — so it lives in `ci.yml` on the required-check path. Regenerate with
  `pnpm db:types` against an up-to-date local stack (`pnpm dev --reset` first if
  the local schema is behind) and commit the result.
- **Edge functions** auto-deploy on merge via
  `.github/workflows/deploy-functions.yml`: a push to `main` touching
  `supabase/functions/**` or `supabase/config.toml` runs
  `pnpm exec supabase functions deploy --project-ref dgfeittjtxjtgbretdkj`,
  deploying every function and honouring each one's `verify_jwt` from
  `config.toml` (`up-webhook`, `eofy-share`, `eofy-share-file`, and
  `calendar-ics` are pinned `false` — each carries its own bearer or signature
  check; the rest default to `true`). It
  authenticates with the `SUPABASE_ACCESS_TOKEN` Environment variable.
  - The CLI comes from the `supabase` devDependency in the root
    `package.json`, installed by `pnpm install --frozen-lockfile`, so
    `pnpm-lock.yaml` is the single source of truth for the deploying version.
    `supabase/config.toml` tracks the schema that version understands, and a CLI
    resolved any other way (`supabase/setup-cli` without an explicit `version`,
    a globally installed binary) can be older than the config's keys and rejects
    the whole file with `failed to parse config: … has invalid keys`, failing the
    deploy before a single function ships. Bumping the devDependency is what
    moves CI.
  - The workflow also takes `workflow_dispatch`, so a deploy of `main` as it
    stands can be run on demand from the Actions tab or with
    `gh workflow run "Deploy functions"` — the way to redeploy after a failed
    deploy, an access-token rotation, or a fix to the workflow itself, none of
    which touch the paths the push trigger watches. Its `deploy-functions`
    concurrency group serialises manual and push runs, queueing rather than
    cancelling.
  - The CLI bundles each function inside a container, so a Docker daemon that
    cannot start one fails the whole deploy before anything ships, reporting
    `failed to bundle function: exit 125`. The deploy step retries up to three
    times with a 15s and then 30s backoff. It matches on that message rather than
    the process status, because the CLI exits 1 whatever went wrong: 125 to 127
    are Docker's codes for never having run the bundler, whereas a bundler that
    ran and rejected the source reports `exit 1`. Anything but those three codes
    therefore fails on the first attempt, so a real code error is diagnosed at
    once rather than buried under two more attempts. Every attempt's output stays
    on the log.
  - The last step of the deploy re-reads the project's functions with
    `pnpm check:function-drift --prune`. `--prune` first deletes every function
    the project still serves that the repo no longer defines, so a function whose
    directory was removed in the push stops serving prod rather than lingering as
    an orphan (a delete that fails warns and is retried next run; a broken
    checkout cannot present every function as an orphan because the check exits
    first when it finds no function directory at all). Then the assertion: the
    run fails if any function in `supabase/functions/` is missing, not serving, or
    older than its sources. A green deploy therefore means every function reached
    prod and nothing else is serving, not merely that the CLI returned — the step
    can ship some functions and fail on a later one.
- **Function drift** is caught by `.github/workflows/check-function-drift.yml`,
  which fails when prod's deployed functions do not match
  `supabase/functions/`. Like the migration drift check it runs on two triggers:
  - Every six hours (`cron: '47 */6 * * *'`, the same cadence as the migration
    check and offset half an hour from it so the pair do not queue for a runner at
    the same minute) plus `workflow_dispatch`. The schedule is what catches a
    deploy no trigger ever fired for, one that failed unnoticed, or a function
    deleted from the project by hand.
  - As the deploy workflow's final step, which catches a partial deploy at the
    moment it happens.
  - Both invoke `pnpm check:function-drift`
    (`scripts/check-function-drift.js`), which reads
    `supabase functions list --output-format json` against
    `--project-ref dgfeittjtxjtgbretdkj` — a structured document on the pinned
    CLI, so status and `updated_at` come out of JSON fields rather than its human
    table. Naming the project on the command line is what lets both callers skip
    `link`, so `SUPABASE_ACCESS_TOKEN` is the only credential either holds.
  - **A function missing from prod, one whose status is not `ACTIVE`, and one
    whose deployed copy predates its sources each fail the run.** The failure
    names each function, dates both sides, and points at
    `gh workflow run "Deploy functions"`.
  - **A function deployed to prod with no directory in `supabase/functions/` is
    deleted by the deploy workflow (`--prune`) and warned about by the six-hourly
    schedule.** Removing a function's directory is what retires it, so the deploy
    step that runs on that push clears the endpoint; the schedule only reports it,
    since deleting a live endpoint from a red cron run nobody dispatched is the
    wrong default. The schedule's warning normally means a push that should have
    pruned the function failed.
  - A function is dated by its **bundle inputs** — `index.ts` plus every file
    reachable from it through a relative, non-type-only specifier, which pulls in
    the `_shared/` modules it uses — not by its whole directory. `functions
    deploy` uploads a content-addressed bundle and the platform keeps the version
    it already holds when the bundle is byte-identical, leaving `updated_at`
    where it was, so only a change the bundle can see is evidence of a missed
    deploy. Every function directory also holds `*_test.ts` files nothing imports,
    and `supabase/functions/` holds a `README.md` and a `deno.json` whose `tasks`
    and `fmt` sections no bundle reads; dating a function by its directory would
    report every test-only commit as drift forever, since no redeploy could clear
    it. The set is deliberately narrower than the bundle rather than wider — a
    file it omits costs a staleness it could have caught, a file it wrongly
    includes costs a failure nothing can clear. `deno.json`'s `imports` map is one
    such omission: a dependency bump alone changes bundles the check cannot date.
  - The scheduled run passes `--grace-minutes=30`, so a function whose sources
    changed on `main` within the last half hour is reported as an in-flight deploy
    rather than as drift — the window covers a missing brand-new function as well
    as an edited one that is behind. Dates come from
    `git log -1 --format=%cI -- <bundle inputs>`, which is why both workflows
    check out with `fetch-depth: 0`; a function with no commit behind it gets no
    grace. The post-deploy step passes no grace window at all: the deploy has just
    returned, so anything behind there is behind for good.
- **Cron drift** is caught by `.github/workflows/check-cron-drift.yml`, which
  fails when a `pg_cron` job a migration schedules (`up-sync-hourly`,
  `notify-eval-daily`, `exchange-rate-sync`) is not registered and active in prod. Unlike the two
  checks above, it runs on no post-deploy trigger — `cron.schedule` is called
  from inside a migration's one-time `do $$ ... end $$` block, guarded so a
  missing Vault secret (`up_sync_cron_url`/`up_sync_cron_key`,
  `notify_cron_url`/`notify_cron_key`) makes it no-op rather than fail, which
  keeps the migration applying cleanly on plain Postgres (CI, local) and on a
  fresh prod before ops has created its secrets. Nothing in the deploy path
  re-attempts that call, and a migration already applied is never re-applied,
  so a job that no-op'd because its secret was missing at apply time stays
  silently unscheduled forever — this is exactly how `notify-eval-daily` went
  unscheduled in prod from the migration meant to create it until this check's
  absence let the gap run unnoticed.
  - Every six hours (`cron: '17 1,7,13,19 * * *'`, the same cadence as the other
    two drift checks, offset a further half hour from both) plus
    `workflow_dispatch`.
  - Invokes `pnpm check:cron-drift` (`scripts/check-cron-drift.js`), which scans
    every file in `supabase/migrations/` for a `cron.schedule('<jobname>', ...)`
    call to build the expected job set, then reads
    `supabase db query --linked 'select jobname, active from cron.job'` — the
    same Management-API path `migration list --linked` uses, so
    `SUPABASE_ACCESS_TOKEN` is the only credential.
  - **A job missing from `cron.job`, or present but not active, fails the run,**
    naming the job, the migration file that holds its current definition, and that
    a deploy will not fix it — the fix is creating the Vault secret(s) the
    migration's guard names and replaying its schedule block in the dashboard's
    SQL editor.
- **Mac app** installs with `brew install --cask willsawyerrrr/tap/nest`. A merge
  to `main` touching `apps/ios/**` runs `.github/workflows/release.yml`, which
  calls the platform repo's reusable `release.yml`: it tags the next version
  (a `feat` subject bumps the minor), builds `apps/ios/scripts/package-mac-app.sh`
  (the `NestMac` scheme in Release, signed with the Developer ID Application
  identity, notarised, stapled, zipped as `Nest.zip`), publishes the GitHub
  release, and bumps `version` / `sha256` in the tap's `Casks/nest.rb`. It needs
  the `DEVELOPER_ID_P12`, `DEVELOPER_ID_P12_PASSWORD`, `NOTARY_KEY`,
  `NOTARY_KEY_ID`, `NOTARY_ISSUER_ID` and `TAP_DEPLOY_KEY` variables and
  `SUPABASE_URL` / `SUPABASE_ANON_KEY` from the [1Password Environments](#1password-environments); the notarisation key
  also fetches the Developer ID provisioning profiles the app and its share
  extension are signed with. The script fails without a signing identity,
  profiles, or notarisation rather than shipping an unsigned build. Run it
  manually with `gh workflow run "Release macOS"`.
- **iOS app** deploys to TestFlight on merge to `main` touching `apps/ios/**`
  via `.github/workflows/deploy-ios.yml`, which calls the platform repo's
  reusable `ios-testflight.yml`. It needs the `ASC_KEY_ID`, `ASC_ISSUER_ID` and
  `ASC_KEY_P8` variables (an App Store Connect API key with the Admin role,
  which cloud signing requires) and `SUPABASE_URL` / `SUPABASE_ANON_KEY` from
  the [1Password Environments](#1password-environments). Run it
  manually with `gh workflow run "Deploy iOS"`.
  - Once the build has finished processing, the `tag` job moves the `testflight`
    git tag to its commit (`main` runs only, and only forwards, so re-running an
    older run leaves it). The `changelog` function reads the tag to know which
    changes a TestFlight update holds; to correct it by hand, run
    `gh api -X PATCH repos/willsawyerrrr/nest/git/refs/tags/testflight -f sha=<commit> -F force=true`.
  - The build embeds the share extension (`dev.willsawyerrrr.nest.share-extension`,
    App Group `group.dev.willsawyerrrr.nest`); the export's automatic signing
    registers both with the same API key. The notification content extension's
    App ID (`dev.willsawyerrrr.nest.notification-content`) has the same App Group
    assigned in the developer portal, which automatic signing cannot do.
  - The archive is unsigned and only `xcodebuild -exportArchive` signs, using
    the team's one cloud-managed Apple Distribution certificate. Archiving under
    automatic signing needs an Apple Development certificate, which each
    ephemeral runner mints anew until the team reaches Apple's certificate limit
    and the run fails with `Choose a certificate to revoke`.
  - If that error appears, revoke the surplus Apple Development certificates in
    the Apple Developer portal (Certificates, Identifiers & Profiles).
- **Frontend** — Vercel deploys the PWA on merge to `main`; each PR gets a
  preview deployment (see [Hosting](#hosting)). Live prod may briefly trail
  `main` until the next merge triggers a deploy.

## `service_role` grants

`service_role` has NO blanket table access. Its grants are `select` on `members`
and `select`/`insert`/`update` on `accounts` (migration
`20260719050000_service_role_ledger_grants.sql`), plus the same three on
`account_balance` (`20260802000000_split_account_balance.sql`). The Up functions
read `members` and `accounts` under those grants, and `transactions` under a
`select` grant (`20261105000000_new_gift_candidate_notification.sql`); every
write goes through a SECURITY DEFINER RPC — the token reads, `upsert_accounts`,
`sync_up_transactions`, `delete_up_transactions`, `sync_up_categories`,
`set_up_transaction_category`, `store_up_webhook`, `clear_up_webhook`, and
`reconcile_source_accounts` — which runs as its owner, so neither `transactions`
nor `up_category` carries a `service_role` write grant (`up_webhook` holds only
`select`, `20261120230000_up_webhook.sql`, and `up_category` only `select`, for
the transaction-review prompt's category name,
`20261121000000_transaction_review_notification.sql`) and the sync can delete a stale
`accounts` row through `reconcile_source_accounts` despite holding no `delete`
on the table itself. `exchange-rate-sync` likewise writes `exchange_rate` and
reprices `budget_line` only through the SECURITY DEFINER `apply_exchange_rates`.
Any future server-side code
touching other public tables must add its own grants deliberately — the
stance is surgical, per-feature.

`upsert_accounts` and `reconcile_source_accounts`
(`20260919020000_upsert_accounts.sql`,
`20260919030000_reconcile_source_accounts.sql`) read `source` (`up`,
`redbark` or `openfeed`) as a parameter rather than hardcoding one, so `up-sync` and
`redbark-sync` share both RPCs rather than each having its own;
`reconcile_joint_up_accounts` stays Up-specific. `redbark-connect-complete`,
`redbark-disconnect`, and
`redbark-sync` also hold a direct `select`/`insert`/`update`/`delete` grant on
`redbark_connection` (`20260919010000_redbark_connection.sql`) — unlike
`accounts`, this table's every write already goes through one of those three
edge functions, so there is no RPC indirection needed to keep `service_role`
off a wider table grant. The openfeed functions hold `select` on
`openfeed_connection` and write only through SECURITY DEFINER RPCs
(`20270108010000_openfeed_connection.sql`).

Two more read paths add their own `select` grants the same way. `eofy-share` /
`eofy-share-file` read the EOFY source tables (`members`, `inflows`,
`tax_profile`, `super_contribution`, `super_profile`, `help_debt`, `deduction`,
`deduction_receipt`, `payslip`) with a service-role client — an anonymous share
token holder has no `auth.uid()` for those tables' RLS to match
(`20260831000000_share_grant.sql`). `eofy-share` also reads `savings_goal`,
`accounts`, and `account_balance` — reusing the `service_role` `select` grants
`notify-eval` and the ledger already added — to feed a goal's projected savings
interest into the shared tax estimate the same way the household's own tab does,
and `trade` (`select`, `20261001000000_trade.sql`) to feed the shared estimate's
net capital gain.
`notify-eval`, the daily notification
evaluator, reads the plan tables it reconciles the buffer and goal ETAs from:
`budget_line` and `savings_goal` have a `service_role`
`select` (as does `member_allowance`, which the buffer reads for members'
spending allowances, `20261004000000_member_allowance.sql`), joining the EOFY set
(`members`, `inflows`, `tax_profile`, `super_contribution`, `help_debt`, `deduction`) and `account_balance` it already
had (`20260905000000_notification_triggers.sql`). It reads `budget_line`
straight — the `reconcile_derived_lines` triggers keep the breakdown- and
gift-derived lines canonical (annual, whole cents), so the loader needs none of
the breakdown tables or the gift tables beyond `gift_purchase` (`select`, for the
unassigned-purchase trigger, `20261020000000_unassigned_gift_purchase_notification.sql`)
and `pay_split` (`select`, for the pay-split trigger,
`20270105000000_pay_split_change_notification.sql`),
and `20260917000000` revokes the short-lived grants
that `20260915000000` had added while it re-derived those amounts. It also holds
`select` on `notification_preference` and `select`/`insert`/`delete` on `notification_log`; every
write to a preference is a member's own. `up-sync` and `up-webhook` send the
transaction-review prompt and the low-balance warning through the same delivery loop under those grants and
the push tables', plus `up_customer_handles` and `payee_categories` (invoker-rights
functions granted to `service_role` alone, reading `transactions`, `accounts`
and `gift_purchase` under their existing `select`).

`calendar-ics`, the anonymous iCalendar feed, reads the tables whose dated rows
become events with a service-role client (a subscribing calendar client has no
`auth.uid()`): `inflows`, `savings_goal`, and `budget_line` are already
granted (the EOFY-share and notification-evaluator paths); `households` gains a
`service_role` `select` for the calendar's display name
(`20260906020000_calendar_feed.sql`). It also holds `select` on `calendar_feed`
itself, to resolve a feed token by `token_hash`, and reads `members` to leave a
goal on a member's individual saver out of a feed a co-member may subscribe to; every write to that table goes
through `create_calendar_feed_token` / `revoke_calendar_feed_token`
(SECURITY DEFINER).

`intent-summary`, the iOS Siri "what's my Nest buffer" query, is JWT-verified and
holds no secret of its own. It resolves the caller's household from their JWT,
then reconciles the fortnightly buffer on a service-role client through the
shared `_shared/householdBuffer.ts` loader `notify-eval` also uses (the buffer
reads across the whole household, past the per-account balance-privacy boundary),
so it reads the same plan tables that path does.

`goal-progress`, `budget-line` and `pay-split`, the other iOS Siri queries, are the same
shape: JWT-verified, no secret, household resolved from the caller's JWT, then a
service-role read across the whole household. `goal-progress` reads
`savings_goal` plus `accounts` / `account_balance` for a linked saver's balance,
leaving out the goals on a co-member's individual savers (`_shared/goalVisibility.ts`), as
`pay-split` does;
`budget-line` reads `budget_line` and matches one line by the name in the request
body, leaving out the lines drawn from a co-member's allowance (private to that member). `pay-split` reads `budget_line`, `savings_goal`, `member_allowance`, `members`,
`accounts`, `inflows`, `household_pay_cycle` and `households.pay_account_id`. Every table already carries a
`service_role` `select` grant, so no migration is needed.

## Storage buckets

Both buckets are created by migration, not by hand in the dashboard, so a fresh
environment provisions them with the deploy:

| Bucket     | Migration                          | Holds                      |
| ---------- | ---------------------------------- | -------------------------- |
| `receipts` | `20260803000000_tax_deduction.sql` | deduction receipt files and trade documents |
| `payslips` | `20260811000000_payslip.sql`       | attached payslip documents |

Each is **private** (`public = false`) with a single `for all to authenticated`
policy on `storage.objects` gating the object key's first path segment
(`<household_id>`) on household membership. Operational notes:

- The `insert into storage.buckets … on conflict (id) do nothing` and the
  `drop policy if exists` before each `create policy` make both blocks
  idempotent, so a replay of the migration is safe.
- Each block is guarded on `to_regnamespace('storage')`, so it is a no-op wherever
  the `storage` schema is absent. Real Supabase has it; the `rls` CI job gets it
  from the shim in `supabase/tests/rls/setup_auth.sql`.
- Objects are **not** covered by a table backup of `public`. Removing an
  attachment from the app deletes the object and its row together, but a row that
  goes away by cascade (its deduction, payslip, or member removed) leaves the
  object behind — there is no server-side reaper. Orphans are cheap and invisible;
  clearing them is a manual bucket sweep.
- Objects count against the project's storage quota, not the database's.

## 1Password Environments

Workflows and local commands read secrets from [1Password Environments](https://developer.1password.com/docs/environments/); no GitHub secret or variable other than the two below holds one. IDs are not secrets.

| Environment       | ID                           | Holds                                                                                                                                                                                                  |
| ----------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Apple Development | `b5zkkwxuutlttwbrv5xhgojye4` | `DEVELOPMENT_TEAM`, `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8`, `DEVELOPER_ID_P12`, `DEVELOPER_ID_P12_PASSWORD`, `NOTARY_KEY`, `NOTARY_KEY_ID`, `NOTARY_ISSUER_ID`                                  |
| Shared   | `3i642eynjpsx2uctyqlexobgge` | `SUPABASE_ACCESS_TOKEN`, `SUPABASE_PAT`, `GITHUB_TOKEN`, `LINEAR_API_KEY`, `VAPI_API_KEY`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `RECRAFT_API_KEY`, `RESEND_API_KEY`, `DIGITALOCEAN_TOKEN`, `HF_TOKEN`, `TAILSCALE_AUTHKEY`, `TAP_DEPLOY_KEY` |
| Nest              | `we4tm6dkfoffx42g243qr7ju6m` | `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `REDBARK_API_KEY`, `OPENFEED_CLIENT_ID`, `OPENFEED_APP_ID`, `OPENFEED_APP_PRIVATE_KEY`, `OPENFEED_DPOP_PRIVATE_KEY`                                                                                                                                      |

- **CI** loads them with `willsawyerrrr/platform/.github/actions/load-op-environment`, which exports every variable to later steps. It uses the repository secret `OP_SERVICE_ACCOUNT_TOKEN` (a service account scoped to all three Environments) and the repository variable `OP_ENVIRONMENT_IDS` (`b5zkkwxuutlttwbrv5xhgojye4 3i642eynjpsx2uctyqlexobgge we4tm6dkfoffx42g243qr7ju6m`; the last Environment wins on a duplicate name). The reusable `ios-testflight.yml` and `release.yml` workflows load them the same way.
- **Local** commands read the Environments' mounted `.env` files (`~/willsawyerrrr.dev/.env` for Shared, `.env.apple` for Apple Development, `nest/.env` for Nest), loaded in that order with `~/willsawyerrrr.dev/platform/main/scripts/load-env ~/willsawyerrrr.dev/.env ~/willsawyerrrr.dev/.env.apple ~/willsawyerrrr.dev/nest/.env -- <command>`; the last file wins on a duplicate name.

## Vault secrets

Vault holds every secret that must never reach a client:

| Secret                   | Purpose                                                    |
| ------------------------ | ---------------------------------------------------------- |
| `up_token:<member_id>`   | a member's Up personal access token                        |
| `up_webhook_secret:<member_id>` | a member's Up webhook HMAC secret, captured at registration |
| `openfeed_token:<member_id>` | a member's openfeed refresh token                      |
| `openfeed_pending_token:<member_id>` | that token while the member is at openfeed's consent page |
| `up_sync_cron_url`       | the hourly cron's `up-sync` invocation URL, from which `openfeed-sync`'s is derived |
| `up_sync_cron_key`       | the service-role key both crons POST with                  |
| `redbark_sync_cron_url`  | the hourly cron's `redbark-sync` invocation URL             |
| `redbark_sync_cron_key`  | the service-role key that cron POSTs with                  |
| `notify_cron_url`        | the daily cron's `notify-eval` invocation URL              |
| `notify_cron_key`        | the service-role key that cron POSTs with                  |
| `anthropic_api_key`      | the `payslip-extract`/`deduction-extract`/`trade-extract` functions' Anthropic key (see below) |
| `GITHUB_CHANGELOG_TOKEN` | the `changelog` function's GitHub PAT (see below)          |
| `vapid_public_key`       | the Web Push VAPID public key, base64url (see below)       |
| `vapid_private_key`      | the Web Push VAPID private key, base64url                  |
| `vapid_subject`          | the `mailto:` contact URI the VAPID JWT carries            |
| `apns_key_id`            | the APNs auth key's 10-character key id (see below)        |
| `apns_team_id`           | the Apple Developer team id (`8558CXPT9G`)                 |
| `apns_bundle_id`         | the app's bundle id, `dev.willsawyerrrr.nest`              |
| `apns_private_key`       | the APNs auth key's `.p8` contents (PEM)                   |
| `resend_api_key`         | the `share-create` function's Resend API key (see below)   |
| `REDBARK_API_KEY`        | the platform-wide Redbark API key (see below)              |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | the Grafana Cloud OTLP gateway edge function telemetry goes to (see below) |
| `OTEL_EXPORTER_OTLP_HEADERS`  | that gateway's `Authorization` header                 |

Up tokens and webhook secrets are written/read/cleared only by the
service-role-only SECURITY DEFINER RPCs (see [`data-model.md`](data-model.md#rpcs)); the VAPID set is read
by the equally service-role-only `vapid_keys()`, the APNs set by `apns_keys()`, and the Anthropic key by
`anthropic_api_key()`.

Deleting a member, directly or with their household, deletes their
`up_token:<member_id>`, `up_webhook_secret:<member_id>` and openfeed tokens through the
`members_clear_vault_secrets` trigger. Their webhook stays registered at Up,
which SQL cannot reach; its deliveries get `401` from `up-webhook` (no secret
for the member) and are otherwise harmless.

## Web Push VAPID keypair setup

`push-key` and `push-test` sign every push with a VAPID keypair (RFC 8292) held
in Vault. Nothing in the app writes it — the operator sets and rotates it by
hand, so there is no store RPC to abuse.

1. Generate a P-256 keypair in the base64url form both secrets expect:

   ```sh
   deno run https://raw.githubusercontent.com/negrel/webpush/master/cmd/generate-vapid-keys.ts
   ```

   That script prints JWKs; for the raw base64url encoding the secrets hold, use
   the Node tool instead:

   ```sh
   npx web-push generate-vapid-keys
   ```

   The public key is a base64url uncompressed P-256 point (65 bytes, so it starts
   `B`); the private key is a base64url 32-byte scalar. `push-test` rejects
   anything else before attempting a push, naming the offending secret.

2. Set the three secrets in prod:

   ```sql
   select vault.create_secret('<public-key>', 'vapid_public_key');
   select vault.create_secret('<private-key>', 'vapid_private_key');
   select vault.create_secret('mailto:you@example.com', 'vapid_subject');
   ```

   The subject must be a `mailto:` or `https:` URI — RFC 8292 requires it, and a
   push service admin uses it to reach whoever runs the application server. A
   value that is neither is refused rather than sent, because a push service
   answers a bad `sub` claim with an opaque 400.

3. Verify the chain end to end: opt a device in from the Notifications settings page and send a
   test push. `push-test` answers `{ devices, sent, pruned, failed }`.

To rotate, `select vault.update_secret(id, '<new-key>', name, null)` for both
keys. `push-key` serves the public key rather than the PWA baking it in at build
time, so a rotation needs no rebuild — but every existing subscription was minted
against the old key and stops working, so each device must re-subscribe.

**iOS caveat.** Safari delivers Web Push only to a PWA **installed to the home
screen**, on **iOS 16.4+**. In a browser tab there is no push manager to
subscribe with. Permission is also effectively one-shot per install: once denied,
it is restored only by removing and re-adding the app.

## APNs auth key setup

`push-test` and `notify-eval` deliver to the native iOS app over APNs, signing a
provider token with an APNs auth key held in Vault. Without it the native app's
devices are skipped (Web Push is unaffected); `notify-eval` answers `503` only
when neither the VAPID keys nor these secrets are set. Nothing in the app writes
the key — the operator creates and rotates it by hand.

1. In the Apple Developer portal, under **Certificates, Identifiers & Profiles →
   Keys**, create a key with **Apple Push Notifications service (APNs)** enabled
   (one key covers sandbox and production, and every app on the team). Download
   the `.p8` — Apple offers it once — and note the 10-character **Key ID**.

2. The app's Push Notifications capability is enabled on its App ID by
   automatic signing the first time a build carrying the `aps-environment`
   entitlement is exported (the TestFlight deploy does this); confirm it under
   **Identifiers → `dev.willsawyerrrr.nest`**.

3. Set the four secrets in prod:

   ```sql
   select vault.create_secret('<key-id>', 'apns_key_id');
   select vault.create_secret('8558CXPT9G', 'apns_team_id');
   select vault.create_secret('dev.willsawyerrrr.nest', 'apns_bundle_id');
   select vault.create_secret('<contents of AuthKey_<key-id>.p8>', 'apns_private_key');
   ```

   The private key is the whole PEM, `-----BEGIN PRIVATE KEY-----` lines
   included. A malformed key is reported as push being unconfigured rather than
   as a delivery failure.

4. Verify end to end: sign in to a TestFlight build, allow notifications, and run
   **Send test notification** on the Notifications settings page. `push-test`
   answers `{ devices, sent, pruned, failed }`, counting the app's device with the
   member's Web Push ones, plus `failures: [{ channel, reason }]` for an
   unreachable device. Failed APNs attempts also log an `apns_failure` or
   `apns_error` line to the function's logs (status, reason, environment).

To rotate, create a new key, then `select vault.update_secret(id, '<new-value>',
name, null)` for `apns_key_id` and `apns_private_key`, and revoke the old key in
the portal. Tokens are unaffected.

A build signed for development (a Debug run from Xcode) registers a **sandbox**
token and is reached through `api.sandbox.push.apple.com`; TestFlight and App
Store builds register **production** tokens. The row records which, so both can be
registered at once.

## up-sync hourly cron (prod only)

Migration `20261229000000_cron_request_timeout.sql` schedules `up-sync-hourly`
(`0 * * * *`) via `pg_cron` + `pg_net`, reading the invocation URL and key from
Vault at run time. It is guarded on both extensions, so it is a clean no-op in CI
and local Postgres and only schedules on Supabase. The same migration defines
every job that calls an edge function, each waiting up to 150 seconds
(`timeout_milliseconds`; `pg_net` gives up after 5 by default), the longest an
edge function may take to respond, so `net._http_response` holds what each run
answered. To bring it up in prod:

1. The function auto-deploys via CD.
2. Set the two Vault secrets (the migration reads them at run time; rotating the
   key is a Vault change, not a re-migration):

   ```sql
   select vault.create_secret('https://dgfeittjtxjtgbretdkj.supabase.co/functions/v1/up-sync', 'up_sync_cron_url');
   select vault.create_secret('<service-role-key>', 'up_sync_cron_key');
   ```

3. Replay the migration's SQL in the dashboard's SQL editor once the secrets
   exist so the job schedules — the deploy already recorded that version in the
   migration history, so it will not be applied a second time on its own. It
   updates a job already registered under its name, so it is safe to re-run; a
   job whose secrets are absent is left as it is. Verify with:

   ```sql
   select * from cron.job where jobname = 'up-sync-hourly';
   ```

## redbark-sync hourly cron (prod only)

Migration `20261229000000_cron_request_timeout.sql` schedules
`redbark-sync-hourly` (`0 * * * *`) on the same `pg_cron` + `pg_net` pattern and
the same skip-if-absent guard as the up-sync cron. Bring it up the same way:

1. The function auto-deploys via CD.
2. Set the two Vault secrets (the migration reads them at run time; rotating
   the key is a Vault change, not a re-migration):

   ```sql
   select vault.create_secret('https://dgfeittjtxjtgbretdkj.supabase.co/functions/v1/redbark-sync', 'redbark_sync_cron_url');
   select vault.create_secret('<service-role-key>', 'redbark_sync_cron_key');
   ```

3. Replay the migration's SQL in the dashboard's SQL editor once the secrets
   exist so the job schedules (it is safe to re-run). Verify with:

   ```sql
   select * from cron.job where jobname = 'redbark-sync-hourly';
   ```

This is independent of `REDBARK_API_KEY` (below): the cron secrets authorise
*invoking* the function, while `REDBARK_API_KEY` is what the function itself
uses to call Redbark once invoked.

## openfeed-sync hourly cron (prod only)

Migration `20270108020000_openfeed_sync_schedule.sql` schedules `openfeed-sync-hourly`
(`10 * * * *`). It reuses `up_sync_cron_url` and `up_sync_cron_key`, so it needs no Vault
secrets of its own and schedules itself when the migration deploys. With no member
connected, each run does nothing. Verify with:

```sql
select * from cron.job where jobname = 'openfeed-sync-hourly';
```

## exchange-rate-sync cron (prod only)

Migration `20261229000000_cron_request_timeout.sql` schedules
`exchange-rate-sync` (`25 */6 * * *`, every six hours, catching each working
day's ECB rates within hours of publication) on the same `pg_cron` + `pg_net`
pattern and skip-if-absent guard as the up-sync cron. It needs no secrets of its
own: it POSTs with `up_sync_cron_key` to the URL derived from `up_sync_cron_url`
(its `/up-sync` suffix swapped for `/exchange-rate-sync`), so it schedules once
the up-sync secrets exist. Where they were created after the migration applied,
replay it in the dashboard's SQL editor. Verify with:

```sql
select * from cron.job where jobname = 'exchange-rate-sync';
```

The run reports `{ date, currencies, repriced }`; a Frankfurter or RPC failure
answers `502` with `code: 'rates_unavailable'`, leaving the last rates and
figures in place until the next run.

## notify-eval daily cron (prod only)

Migration `20261229000000_cron_request_timeout.sql` schedules
`notify-eval-daily` (`0 21 * * *` UTC ≈ 07:00 AEST) on the same `pg_cron` +
`pg_net` pattern and the same skip-if-absent guard as the up-sync cron. Bring it
up the same way:

1. The function auto-deploys via CD.
2. Set the two Vault secrets:

   ```sql
   select vault.create_secret('https://dgfeittjtxjtgbretdkj.supabase.co/functions/v1/notify-eval', 'notify_cron_url');
   select vault.create_secret('<service-role-key>', 'notify_cron_key');
   ```

3. Replay the migration's SQL in the dashboard once the secrets exist so the job
   schedules (it is safe to re-run). Verify with:

   ```sql
   select * from cron.job where jobname = 'notify-eval-daily';
   ```

The run reports `{ households, firings, notified, sent, pruned, skipped, failed }`
so a `net.http_post` response row (or a manual `curl` with the service-role
bearer) says what a day's evaluation did. Push delivery still needs the VAPID
keypair set (below), the APNs auth key set ([below](#apns-auth-key-setup)), or both;
a channel left unset is skipped, and with neither set `notify-eval` answers `503`
and sends nothing.

## `anthropic_api_key` setup

The `payslip-extract`, `deduction-extract`, and `trade-extract` functions each read
an uploaded document with Claude Haiku 4.5, pinned to `claude-haiku-4-5-20251001`.
The key is one household-wide credential shared by all three functions (not per member), so
it is a single Vault secret named `anthropic_api_key`. There is no store RPC —
no client ever supplies this key — so the operator writes it by hand once, from
the SQL editor or `psql`:

```sql
select vault.create_secret(
  'sk-ant-…',
  'anthropic_api_key',
  'Anthropic API key for payslip extraction'
);
```

Rotating it is a Vault update, not a re-migration or a redeploy:

```sql
select vault.update_secret(
  (select id from vault.secrets where name = 'anthropic_api_key'),
  'sk-ant-…'
);
```

The only read path is `public.anthropic_api_key()`
(`20260812000000_anthropic_api_key.sql`) — SECURITY DEFINER, `revoke execute from
public`, granted to `service_role` alone — mirroring `up_token_for_member`. Each
function calls it with its own service-role client; the key never reaches a
client.

Until the secret is set, extraction returns `503` with `{ configured: false }` and
the UI falls back to manual entry with an honest "not configured" note, so the
payslip and deduction-receipt features both work without it.

**Three switched-off states, three fixes.** Extraction answers `503` for each
failure only an operator can clear, and carries its own flag in each so the fix is
never guessed at. All three read to the member as one plain "reading is off" note —
nothing is wrong with their file, no retry is offered, and the figures are typed by
hand meanwhile — but the operator's work differs:

| Flag on the `503` | What happened | The fix |
| --- | --- | --- |
| `configured: false` | No `anthropic_api_key` secret exists | Set it, per the `vault.create_secret` above |
| `outOfCredit: true` | The key's account has no credit left | Top it up at [Plans & Billing](https://console.anthropic.com/settings/billing) |
| `keyRejected: true` | The API refuses the key that is set | Rotate it, per the `vault.update_secret` above |

**When the account runs out of credit.** The API answers `400
invalid_request_error` with "Your credit balance is too low to access the Anthropic
API. Please go to Plans & Billing to upgrade or purchase credits.", which the
function reads as `outOfCredit`. Topping the account up is the whole fix: nothing
needs redeploying or rotating, and the next read succeeds.

A monthly spend limit reached reads instead as a plain rate limit (`429`, "try
again shortly"), because the API reports it identically to a request-rate limit and
the two cannot be told apart. So if reading keeps failing that way with no traffic
to explain it, check the organisation's spend limit alongside its balance.

**When the key itself is refused.** A key that is wrong, revoked, or pasted with a
stray character comes back as `401 authentication_error`; a key the API accepts but
will not let call Messages — the wrong kind of key, or one whose workspace
permissions were narrowed — comes back as `403 permission_error`. The function
reads both as `keyRejected`, because the operator does the same thing either way:
rotate `anthropic_api_key` with `vault.update_secret` (above) to a key from the
right workspace with access to the Messages API. Nothing needs redeploying, and
`anthropic_api_key()` is read per request, so the next read picks the new key up.

The two upstream statuses are not distinguished in the response, because nothing
downstream would act differently on them and the member's note is not a diagnostic
channel. The function logs are: each carries the upstream status and `error.type`
verbatim, so a `401` (a bad key) and a `403` (a key without permission) are told
apart there, alongside this section.

The `payslip-extract`, `deduction-extract`, and `trade-extract` functions log every
Anthropic API failure with `log.error` and answer with their own fixed copy only; nothing the
API said reaches the client.

Every other upstream failure stays a `502`/`429`/`504`, deliberately. Only the
API's own verdict on the key matches `keyRejected` — the status **and** that
status's own `error.type` from the response body together — so a `401` from a proxy
in front of the API, which carries no Anthropic error body, still reads as the
generic upstream failure it is. A `403` over billing is claimed by `outOfCredit`
first, since an account to top up is not a key to rotate.

**Cost.** Haiku 4.5 is $1 per million input tokens and $5 per million output. One
payslip is a page or two: a few thousand input tokens (the page image plus its
extracted text, the system prompt, and the tool schema — which asks for the slip's
totals and each printed earnings and tax line) and a few hundred output tokens —
well under a cent per slip. At a fortnightly slip for each of two members
(~104 a year) the whole feature costs cents a year, which is why the cheapest
capable model is the right one here.

## `GITHUB_CHANGELOG_TOKEN` setup

The `changelog` function reads the private repo's changelog through a
fine-grained GitHub PAT scoped to the `nest` repo with **Contents: Read** and
**Pull requests: Read**. That covers commits, tags and pull requests, not Actions
runs. Set it in both places:

- **Prod:** `supabase secrets set GITHUB_CHANGELOG_TOKEN=<pat> --project-ref dgfeittjtxjtgbretdkj`.
- **Local dev:** add `GITHUB_CHANGELOG_TOKEN=<pat>` to `supabase/functions/.env`.

Until the secret is set the function returns `{ configured: false, available: [],
implemented: [], inProgress: [] }` (a `200`) and the tab shows a "not configured
yet" note, so it degrades gracefully.

The client posts its build's `VITE_COMMIT_SHA` as the request body's `sha`. The
function locates that commit in the raw newest-first commit list and splits
there: that commit and older become `implemented` (so a stale/cached PWA never
advertises changes its build does not contain), while the commits newer than it
become `available` — the merged-and-deployed changes the build is missing, which
the tab surfaces with a **Reload to update** button. Both halves run through the
feat/fix/perf parse. The split runs on the raw list because the deploy commit is
often a filtered-out `chore`/`docs`/`refactor`. If the SHA is empty or not found,
`available` is empty and the full list is `implemented` (fail-open, never a blank
page and never a false update prompt); in-progress open PRs are unaffected.

**Reload to update** runs `applyLatestVersion`
(`apps/pwa/src/serviceWorkerUpdate.ts`). The service worker is registered with
`registerType: 'autoUpdate'` and `injectRegister: false`, so the generated
`sw.js` omits `skipWaiting`/`clientsClaim`: a new worker precaches the new build
and then waits indefinitely. The button's fast path exploits that — it looks the
registration up and, when `registration.waiting` exists, posts the `SKIP_WAITING`
message `sw.js` listens for, waits (up to a couple of seconds) for that worker's
`statechange` to reach `activated` — `controllerchange` is a secondary signal
because installed iOS PWAs do not reliably fire it — and reloads onto the
precache the device already holds, downloading nothing.

Any other outcome, including the activation timeout, takes the fallback: clear
the Cache Storage, unregister every service worker, then hard-reload so the next
load fetches the current bundle over the network. That path is deliberately
aggressive and is the default, because iOS evicts service workers and caches out
from under installed PWAs and WebKit has a history of serving stale precached
assets after a deploy; it always lands on the new build, where the fast path only
does so when a waiting worker proves the new build is already local.

## `resend_api_key` and `PWA_APP_URL` setup (EOFY sharing)

`share-create` mints a household's EOFY share link and, when Resend is
configured, emails it to the tax agent the household names. Nothing in the app
writes the key — the operator sets it by hand, same pattern as
`anthropic_api_key`:

```sql
select vault.create_secret('re_...', 'resend_api_key', 'Resend API key for EOFY share emails');
```

Rotating it is a Vault update, not a re-migration or a redeploy:

```sql
select vault.update_secret(
  (select id from vault.secrets where name = 'resend_api_key'),
  're_...'
);
```

The only read path is `public.resend_api_key()`
(`20260831000000_share_grant.sql`) — SECURITY DEFINER, `revoke execute from
public`, granted to `service_role` alone — mirroring `vapid_keys()` and
`anthropic_api_key()`. Until the secret is set, `share-create` still mints the
grant and returns its token (`emailSent: false`), so the feature ships and
degrades to the PWA's Copy Link fallback until the operator sets the secret.

Two plain environment variables (not Vault, since neither is a secret) round
out the setup, set the same way as `GITHUB_CHANGELOG_TOKEN` above:

- **`PWA_APP_URL`** — the PWA's base URL (`https://nest.willsawyerrrr.dev` in
  prod), which `share-create` prefixes onto the token to build the link the
  email carries (`{PWA_APP_URL}/share/eofy/{token}`). Unset, it builds a
  link with an empty origin, which is why prod must set it before the emailed
  link is usable — the PWA's own **Copy Link** button on the EOFY tab builds
  the same path from `window.location.origin` instead, so it works either way.
  `openfeed-connect` builds the address openfeed returns members to from it.
- **`RESEND_FROM_ADDRESS`** — the sending identity, e.g. `Nest
  <share@notifications.nest.willsawyerrrr.dev>`. Defaults to Resend's shared
  `onboarding@resend.dev` test address, which only delivers to the Resend
  account's own verified email — a real domain must be verified with Resend
  and set here before emailing an arbitrary tax agent's address will work.

Set both in prod with `supabase secrets set PWA_APP_URL=... RESEND_FROM_ADDRESS=... --project-ref dgfeittjtxjtgbretdkj`
and locally in `supabase/functions/.env`.

## Edge function telemetry

Every edge function's handler runs inside `withTelemetry`
(`supabase/functions/_shared/telemetry.ts`), which records a server span per
request, continuing an incoming `traceparent` (the PWA's and the MCP server's
calls), and exports it with the request's `log` lines to Grafana Cloud over
OTLP/HTTP protobuf, flushed after the response through `EdgeRuntime.waitUntil`.
Each log line carries its request's trace and span IDs and is also written to
the console, so Supabase's own function logs keep every line. Every request
also exports one `request completed` record (platform `docs/telemetry.md`):
`INFO`, `WARN` for a 4xx status, `ERROR` for a 5xx or thrown error, with
`http.request.method`, `http.route` (`/<function>`),
`http.response.status_code` and `duration_ms`; it goes to Grafana only, not
the console. The resource is
`service.namespace=nest`, `service.name=edge-functions`, and
`deployment.environment` `production` for the hosted project, else
`development`. Hosted Supabase gives no way to configure Deno's built-in
OpenTelemetry, so the OpenTelemetry JS SDK does it in-process.

Two plain edge function secrets configure it; with
`OTEL_EXPORTER_OTLP_ENDPOINT` unset nothing is exported and the functions only
log to the console:

- **Prod:** `supabase secrets set OTEL_EXPORTER_OTLP_ENDPOINT=https://otlp-gateway-prod-<region>.grafana.net/otlp 'OTEL_EXPORTER_OTLP_HEADERS=Authorization=Basic%20<base64 instanceId:token>' --project-ref dgfeittjtxjtgbretdkj`.
  The headers value is `key=value` pairs, comma-separated and percent-encoded.
- **Local dev:** add both to `supabase/functions/.env` to export from
  `supabase functions serve`.

Each isolate writes one console line naming the endpoint's host it exports to
(`Telemetry exporting to <host>`), or, on the hosted project, a warning that
telemetry is disabled. A failed export or flush writes one `console.warn` with
the error message (`Telemetry export failed: …`, `Telemetry flush failed: …`),
so query Supabase's function logs for `Telemetry` when Grafana shows nothing.
Spans come from the module's own `TracerProvider`, not the global one, and log
flushes run one after another (`SerialFlushLogRecordProcessor`), so a record
emitted during another request's flush still leaves with its own.

View the data in Grafana: traces in Explore → Tempo
(`{resource.service.namespace="nest" && resource.service.name="edge-functions"}`,
one span per request named after its function), and logs in Explore → Loki
(`{service_namespace="nest", service_name="edge-functions"}`, or
`|= "request completed"` for the per-request lines), each linking to its trace.

## Grafana dashboards and alerts

`grafana/main.tf` calls platform's `grafana-service` module (platform
`docs/terraform.md`) once per `service.name` in namespace `nest`, each a
dashboard `nest / <name>` in the `Services` folder: `mcp-server` and
`edge-functions` as `server` (with production error-ratio and p95-latency alert
rules), and `ios`, `macos`, `ios-share`, `macos-share` and
`ios-notification-content` as `native`. The PWA's Faro app lives in platform's
own root. Latency alerts judge each edge function separately, against 1 s unless
`local.edge_function_latency` sets its own limit; give a function that is
normally slower, or runs too rarely to reach 20 calls in 10 minutes, an entry
there. State is in HCP Terraform workspace `nest-grafana`; CI's `grafana` job
plans on pull requests and applies on merge, so never apply locally. A new
`service.name` gets its entry in `local.services`.

Plan locally from the repo root:

```sh
~/willsawyerrrr.dev/platform/main/scripts/load-env ~/willsawyerrrr.dev/.env -- terraform -chdir=grafana init
~/willsawyerrrr.dev/platform/main/scripts/load-env ~/willsawyerrrr.dev/.env -- terraform -chdir=grafana plan
```

## `REDBARK_API_KEY` setup

`redbark-connect`, `redbark-connect-complete`, `redbark-disconnect`, and
`redbark-sync` share one platform-wide Redbark API key — a single Redbark
subscription covers every bank connection the household makes, unlike Up's
per-member personal access token. It is a plain edge function secret, not
Vault, set the same way as `GITHUB_CHANGELOG_TOKEN` above:

- **Prod:** `~/willsawyerrrr.dev/platform/main/scripts/load-env ~/willsawyerrrr.dev/.env ~/willsawyerrrr.dev/.env.apple ~/willsawyerrrr.dev/nest/.env -- sh -c 'supabase secrets set REDBARK_API_KEY="$REDBARK_API_KEY" --project-ref dgfeittjtxjtgbretdkj'`.
- **Local dev:** add `REDBARK_API_KEY=<key>` to `supabase/functions/.env`.

Obtaining the key is on the household to action, not automated: signing up for
a Redbark subscription costs money and needs a live signup (see
[`redbark-ingestion.md`](redbark-ingestion.md) for pricing). Until the secret
is set, every Redbark function returns a `500` ("Redbark is not configured")
rather than attempting a call with no key.

The key's Redbark plan must be Developer or Professional: on a plan without API
access, `redbark-connect` returns `503` with code `bank_connections_unavailable`,
and the function logs carry Redbark's `plan_upgrade_required`. Upgrade at
<https://app.redbark.com/settings/billing>.

## openfeed setup

The openfeed functions read four edge function secrets, held in the Nest 1Password
Environment. Until all four are set, connecting answers `503`
`bank_connections_unavailable`.

| Secret                      | Holds                                                       |
| --------------------------- | ----------------------------------------------------------- |
| `OPENFEED_CLIENT_ID`        | Nest's OAuth client id (not secret)                         |
| `OPENFEED_APP_ID`           | Nest's openfeed app id, for the consent page (not secret)   |
| `OPENFEED_APP_PRIVATE_KEY`  | the PKCS8 PEM key whose public half openfeed holds for Nest |
| `OPENFEED_DPOP_PRIVATE_KEY` | the PKCS8 PEM key tokens are bound to                       |

- **Prod:** with the [privacy policy](https://nest.willsawyerrrr.dev/privacy) live and
  `PWA_APP_URL` set, run:

  ```sh
  ~/willsawyerrrr.dev/platform/main/scripts/load-env ~/willsawyerrrr.dev/.env ~/willsawyerrrr.dev/.env.apple ~/willsawyerrrr.dev/nest/.env -- sh -c 'supabase secrets set OPENFEED_CLIENT_ID="$OPENFEED_CLIENT_ID" OPENFEED_APP_ID="$OPENFEED_APP_ID" OPENFEED_APP_PRIVATE_KEY="$OPENFEED_APP_PRIVATE_KEY" OPENFEED_DPOP_PRIVATE_KEY="$OPENFEED_DPOP_PRIVATE_KEY" --project-ref dgfeittjtxjtgbretdkj'
  ```

- **Local dev:** the same four in `supabase/functions/.env`.
- **Native builds** must include the `openfeed` ledger source before their member
  connects: an older build cannot decode an openfeed account and fails to load accounts.
- **Keys.** Replacing `OPENFEED_DPOP_PRIVATE_KEY` invalidates every stored refresh token, so
  each member has to reconnect. `OPENFEED_APP_PRIVATE_KEY` changes together with the public
  key registered at openfeed.
- **Credit.** Out of credit, syncs pause every connection, and log
  `credit_exhausted`; topping up at openfeed resumes them within the hour.
- **Revoking.** Disconnecting ends the consent at openfeed only while openfeed has
  assigned Nest the `openfeed-au:grant:self:revoke` scope. Without it, members end it from
  their openfeed dashboard. Once assigned, a member's next connection picks it up.

## Auth

Supabase Google OAuth (consent screen published). The site URL and redirect
allow-list cover `nest.willsawyerrrr.dev`, `nest.vercel.app`,
`nest-*-willsawyerrrr.vercel.app` previews, and `localhost:5173`. Supabase's
OAuth server is also on (dynamic registration, consent at `/oauth/consent`) so
the remote MCP server can authenticate agents; see [`mcp.md`](mcp.md#remote-server).

## Privacy policy

`apps/pwa/src/routes/PrivacySection.tsx` serves the public privacy policy at
<https://nest.willsawyerrrr.dev/privacy>, linked from sign-in and household
settings in the PWA and native apps. Requests go to
`privacy@willsawyerrrr.dev`, and the policy commits to answering access,
correction, deletion and complaint requests within 30 days.

Update the policy and its effective date in the same change as anything that
alters what Nest collects, who receives it, who can see it or what gets
deleted, such as a new third-party service or bank data source.

## Backend domain

Supabase serves the project at the custom domain `https://api.nest.willsawyerrrr.dev`
(a paid add-on). The PWA, iOS and Mac apps use it as their Supabase URL. Its DNS records are
in Vercel: a CNAME to `dgfeittjtxjtgbretdkj.supabase.co` and the
`_acme-challenge.api.nest` TXT record. Check it with
`pnpm exec supabase domains get --project-ref dgfeittjtxjtgbretdkj`.

- `https://dgfeittjtxjtgbretdkj.supabase.co` serves the same project, and
  installed app builds, calendar subscriptions and Up webhooks may use it.
- Supabase Auth's issuer stays `https://dgfeittjtxjtgbretdkj.supabase.co/auth/v1`
  on both domains. The MCP server must name its authorization server by that
  issuer, so its `SUPABASE_URL` is the `supabase.co` URL, with the custom domain
  as `SUPABASE_ALTERNATE_URL`. The cron URLs in Vault use the `supabase.co` URL too.
- Vercel DNS's `*` wildcard does not cover `nest` or anything under it, because a
  record below a name stops the wildcard matching there. The explicit `nest` and
  `*.nest` ALIAS records to `cname.vercel-dns-017.com` serve the PWA and the MCP
  server; removing them takes both offline.
- The Google OAuth client must allow `/auth/v1/callback` on both domains.
- The PWA fixes its session storage key, because `supabase-js` derives the
  default from the URL's hostname.

## Hosting

The remote MCP server is a second Vercel project, `nest-mcp`, Root Directory
`packages/mcp`, functions in `syd1` next to the Supabase database, custom
domain `mcp.nest.willsawyerrrr.dev`, env `SUPABASE_URL`,
`SUPABASE_ALTERNATE_URL`, and `SUPABASE_ANON_KEY` (see [`mcp.md`](mcp.md#remote-server)). The PWA project
below is unaffected.

Vercel project `nest` on the Pro plan, Root Directory `apps/pwa` (Vite preset),
region `syd1` next to the Supabase database.
Prod deploys via the GitHub integration on merge to `main`; each PR gets a
preview deployment. Custom domain `nest.willsawyerrrr.dev`.
`apps/pwa/vercel.json` supplies the SPA fallback rewrite. Env vars:
`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`. The build stamps the deploy's
commit into the app: `apps/pwa/vite.config.ts` reads Vercel's
`VERCEL_GIT_COMMIT_SHA` (falling back to the local `git rev-parse HEAD`) and
exposes it via `define` as `import.meta.env.VITE_COMMIT_SHA`. The changelog uses
it as a cutoff — see below.

Optional `VITE_FARO_URL` turns on Grafana Faro (Frontend Observability): the
collector URL of the `nest-pwa` app, whose allowed CORS origins must list the
PWA's domains (`nest.willsawyerrrr.dev` and the preview domain). Unset, the PWA
sends nothing. `apps/pwa/src/lib/faro.ts` reports errors, Web Vitals, sessions,
navigation and fetch traces, versioned by `VITE_COMMIT_SHA` and tagged with
`VERCEL_ENV` (`VITE_DEPLOYMENT_ENVIRONMENT`). Console output is never captured,
the EOFY share token and auth tokens or codes in URLs are redacted before
sending, and `traceparent` is sent only to `<VITE_SUPABASE_URL>/functions/v1/`,
whose CORS allows it, so a PWA request and its edge function share one trace.

Production builds upload the PWA's source maps to Faro so Frontend
Observability shows stack traces against the original source
(`apps/pwa/sourcemaps.ts`, `@grafana/faro-rollup-plugin`). It runs only when
`VERCEL_ENV` is `production` and both `GRAFANA_SOURCEMAP_TOKEN` (a grafana.com
access policy token with `sourcemaps:read`, `sourcemaps:write` and
`sourcemaps:delete` on the stack) and `FARO_APP_ID` (the `nest-pwa` app's ID,
under Frontend Observability → the app → Settings → Source Maps) are set, both
Production-only Vercel env vars; otherwise the build emits no maps. The stack
ID (`1964423`) and the `au-southeast-1` source map API are fixed in the module.
Vite emits hidden maps (no `sourceMappingURL`), the plugin prefixes each chunk
with a bundle ID global that the Web SDK sends as `app.bundleId` and uploads
the maps under that ID, and every `.map` is then deleted from `dist`, so none
is deployed. A failed upload is logged and never
fails the deploy; a successful one logs `[Faro] Uploaded sourcemaps: ...`.
Uploaded bundles are listed under the app's Settings → Source Maps.
