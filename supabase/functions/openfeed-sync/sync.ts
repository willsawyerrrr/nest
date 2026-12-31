/**
 * The openfeed sync flow, with its I/O injected so the orchestration is
 * unit-tested without a network or database. `index.ts` wires the real RPCs and
 * openfeed client.
 *
 * Each member's sync claims their connection, refreshes its token (storing a
 * rotated one before anything else), lists the accounts they share, reads each
 * balance on its own and saves the lot in one transaction. Members sync side by
 * side and one member's failure costs only that member. A member's balances are
 * read one at a time, so nothing is in flight when openfeed says their consent
 * is gone.
 */

import {
  type OpenfeedAccount,
  type OpenfeedBalance,
  OpenfeedError,
  type OpenfeedTokens,
} from '../_shared/openfeed.ts'
import { log } from '../_shared/telemetry.ts'
import { type AccountRow, mapAccount } from './map.ts'

export interface Claim {
  leaseId: string
  refreshToken: string | null
  grantId: string | null
  memberName: string
}

/** Why a sync landed nothing, as `end_openfeed_sync` takes it. */
export type FailedOutcome = 'failed' | 'paused' | 'token_refused' | 'revoked'

export interface SyncDeps {
  /** The members in scope whose connection is not awaiting reconnection. */
  listMembers: () => Promise<string[]>
  /** Leases a member's connection; `null` when another sync holds it. */
  claim: (memberId: string) => Promise<Claim | null>
  refresh: (refreshToken: string) => Promise<OpenfeedTokens>
  /** Stores a rotated refresh token; false when the lease is lost. */
  rotateToken: (memberId: string, leaseId: string, refreshToken: string) => Promise<boolean>
  listAccounts: (accessToken: string) => Promise<OpenfeedAccount[]>
  getBalance: (accessToken: string, accountId: string) => Promise<OpenfeedBalance>
  /** Lands a complete read and ends the sync; false when the lease is lost. */
  save: (
    memberId: string,
    leaseId: string,
    accounts: AccountRow[],
    institutionNames: string[],
  ) => Promise<boolean>
  /** Ends a sync that landed nothing. */
  end: (memberId: string, leaseId: string, outcome: FailedOutcome) => Promise<void>
  now?: () => number
}

export interface SyncResult {
  /** Connections synced. */
  connections: number
  /** Accounts landed. */
  accounts: number
}

/** How long a member's balances are read for before the rest are left for the next sync. */
const BALANCE_BUDGET_MS = 90_000

/** Syncs every member in scope. */
export async function runSync(deps: SyncDeps): Promise<SyncResult> {
  const members = await deps.listMembers()
  const counts = await Promise.all(
    members.map((memberId) =>
      syncMember(memberId, deps).catch((error) => {
        log.error(`openfeed sync failed for member ${memberId}:`, error)
        return null
      })
    ),
  )
  const synced = counts.filter((count) => count !== null)
  return { connections: synced.length, accounts: synced.reduce((sum, count) => sum + count, 0) }
}

/** Syncs one member, returning how many accounts landed, or `null` when none could. */
async function syncMember(memberId: string, deps: SyncDeps): Promise<number | null> {
  const claim = await deps.claim(memberId)
  if (!claim) return null
  try {
    if (!claim.refreshToken) {
      log.error(`openfeed has no stored token for member ${memberId}`)
      await deps.end(memberId, claim.leaseId, 'token_refused')
      return null
    }
    const tokens = await deps.refresh(claim.refreshToken)
    if (tokens.refreshToken && tokens.refreshToken !== claim.refreshToken) {
      if (!await deps.rotateToken(memberId, claim.leaseId, tokens.refreshToken)) return null
    }
    if (tokens.grantId && claim.grantId && tokens.grantId !== claim.grantId) {
      log.error(`openfeed returned another grant for member ${memberId}`)
      await deps.end(memberId, claim.leaseId, 'token_refused')
      return null
    }

    const accounts = (await deps.listAccounts(tokens.accessToken))
      .filter((account) => account.status !== 'CLOSED')
    const balances = await readBalances(tokens.accessToken, accounts, deps)
    const rows = accounts.map((account) =>
      mapAccount(account, balances.get(account.accountId) ?? null, claim.memberName)
    )
    const institutions = [...new Set(accounts.map((account) => account.providerName))].sort()
    const saved = await deps.save(memberId, claim.leaseId, rows, institutions)
    return saved ? rows.length : null
  } catch (error) {
    const outcome = failedOutcome(error)
    const message = `openfeed sync ended as ${outcome} for member ${memberId}:`
    if (outcome === 'revoked') log.info(message, error)
    else log.error(message, error)
    await deps.end(memberId, claim.leaseId, outcome)
    return null
  }
}

/** How a failure leaves the connection: only a definite answer from openfeed changes it. */
export function failedOutcome(error: unknown): FailedOutcome {
  if (!(error instanceof OpenfeedError)) return 'failed'
  if (error.revoked) return 'revoked'
  if (error.outOfCredit) return 'paused'
  return error.tokenRefused ? 'token_refused' : 'failed'
}

/**
 * Reads each account's balance, leaving out any that fails. A revoked consent
 * or exhausted credit is thrown, as it ends the whole sync. A rate limit that
 * outlasts its retries, or `BALANCE_BUDGET_MS` passing, leaves the rest unread.
 */
async function readBalances(
  accessToken: string,
  accounts: OpenfeedAccount[],
  deps: SyncDeps,
): Promise<Map<string, OpenfeedBalance>> {
  const now = deps.now ?? Date.now
  const deadline = now() + BALANCE_BUDGET_MS
  const balances = new Map<string, OpenfeedBalance>()
  for (const { accountId } of accounts) {
    if (now() >= deadline) {
      log.warn('openfeed balances took too long; the rest wait for the next sync')
      break
    }
    try {
      balances.set(accountId, await deps.getBalance(accessToken, accountId))
    } catch (error) {
      if (!(error instanceof OpenfeedError) || error.revoked || error.outOfCredit) throw error
      if (error.code !== 'balance_unavailable') log.warn('openfeed balance not read:', error)
      if (error.status === 429) break
    }
  }
  return balances
}
