# openfeed ingestion

[openfeed](https://openfeed.au) shares a member's bank accounts with Nest under the
AU Consumer Data Right. Nest reads **accounts and balances only**, into the same
`accounts` / `account_balance` tables Up fills, so an openfeed account funds
budget items, takes pay and backs a savings goal like any other (see
[`cdr-pay-splitting-goals.md`](cdr-pay-splitting-goals.md)).

## Who pays, and limits

openfeed bills Nest's operator, never the member: one credit (10c) per connected member
when they connect and each month after, the first ten free. Until openfeed verifies Nest
with an ABN, at most five members can be connected.

## Connecting

Every OAuth step runs in edge functions (`_shared/openfeed.ts`); clients only open the
URLs they are given and pass back the parameters they return with.

1. `openfeed-connect` takes `{ platform: 'web' | 'native' }`, pushes the authorization
   request to openfeed and returns the sign-in `url`. It records the attempt's `state` and
   PKCE verifier against the signed-in member for thirty minutes.
2. openfeed returns the member to `/settings/connections` (web) or `/openfeed/return`
   (native), a public page that hands the answer to the app on the
   `dev.willsawyerrrr.nest` scheme.
3. `openfeed-connect-complete` takes those parameters. It checks `iss`, spends the attempt
   (single use, the caller's own), and exchanges the code:
   - the token carries a grant → connected;
   - it carries none (a first-time member) → `consent_required` with openfeed's consent
     page, the refresh token held in Vault. The member comes back with `grantId`, the
     token is refreshed, and the grant it carries must be the one returned.
4. The client calls `openfeed-sync`.

A connected member runs the same flow to change what they share: the request names their
grant with `grant_management_action=replace`, and must come back with the same one.

Requests use PAR, PKCE S256, `private_key_jwt` and DPoP, both signed PS256, with
`resource=https://api.openfeed.au`. A `use_dpop_nonce` answer is retried once. The ID
token is not used. Scopes are `openid offline_access openfeed-au:data:banking:read`, plus
`openfeed-au:grant:self:revoke` where openfeed has assigned it to Nest: the request asks
with it and falls back to without on `invalid_scope`.

Failures reach clients as a stable `code` with fixed copy (`_shared/openfeedFailure.ts`):
`bank_connections_unavailable`, `connection_expired`, `connection_failed`,
`openfeed_unavailable`. openfeed's own status and code are logged, never tokens or account
ids.

## The connection

`openfeed_connection` holds one row per member, covering every bank they share. Accounts
always belong to that member, never joint, and are named by bank (`ANZ Everyday`).
openfeed passes on no nickname, and its name is often only the bank's product name, so
accounts that would share a name each end with the last digits of their number
(`CommBank Everyday Offset 1234`). A member can rename their own on the Accounts screen:
`accounts.source_name` keeps the bank's name, and a sync leaves a renamed account's `name`
alone. Clearing the name restores the bank's. `accounts.institution_name` holds the bank
each comes from, which the Accounts screen shows as its source. The
refresh token is in Vault as `openfeed_token:<member_id>`, reachable only through
`service_role` RPCs (see [`data-model.md`](data-model.md#rpcs)).

| Status            | Meaning                                                    | Shown as           |
| ----------------- | ---------------------------------------------------------- | ------------------ |
| `active`          | syncing                                                    | Connected          |
| `paused`          | openfeed refuses Nest's account (out of credit); retried hourly | Updates paused |
| `needs_reconnect` | the member's consent or token is gone                      | Needs reconnecting |

## Syncing

`openfeed-sync` runs hourly (`openfeed-sync-hourly`, at ten past) for every connection and
on demand for the caller's own.

- **Overlap.** openfeed may rotate the refresh token on each use, so a sync first claims
  the connection for up to five minutes (`claim_openfeed_connection`); another sync skips
  it meanwhile. A rotated token is stored before anything is read, and every later write
  names the claim, so a sync that lost it writes nothing.
- **Accounts.** The whole list is read before anything is saved. A failed or partial list
  saves nothing and removes nothing, and an empty one removes nothing. Closed accounts are
  left out.
- **Balances** are read one at a time. One that fails, is withheld
  (`balance_unavailable`) or is not in AUD leaves the last known balance in place and is
  counted in `balances_unavailable`; it is never written as zero.
- **Retries.** Reads are retried up to three times on no response, `429`, `5xx` or an
  empty `403`, backing off and honouring `Retry-After`. A lasting `429` ends the balance
  reads until the next sync. A token refresh is never repeated.

| openfeed answers                | Outcome                                                         |
| ------------------------------- | --------------------------------------------------------------- |
| `403 disclosure_grant_required` | stop at once, `needs_reconnect`, delete the token and the data  |
| `400 invalid_grant` on refresh  | `needs_reconnect`, delete the token, keep the data              |
| `402 credit_exhausted`          | `paused`, keep the data, log an error for the operator          |
| anything else                   | leave the connection as it is and try again next hour           |

## When sharing ends

openfeed treats collecting or displaying data after a consent is revoked as a breach of the
CDR. So on revocation, and when a member disconnects in Nest, Nest deletes the token, every
openfeed balance, and every account the plan does not use. An account the plan does use (a
budget item, goal, pay account or super profile) stays by name with no balance, marked
deleted at source, so the member can choose a replacement. Reconnecting the same account
restores it.

`openfeed-disconnect` clears Nest's side first, then asks openfeed to revoke the grant. It
answers `revoked: false` when openfeed cannot, and the clients then point the member to
<https://app.openfeed.au> to end the consent there.

## Setup

See [`operations.md`](operations.md#openfeed-setup).
