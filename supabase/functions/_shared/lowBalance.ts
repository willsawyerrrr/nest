/**
 * The `account_balance_low` trigger: a warning that a transaction has left an
 * Up spending account below a member's threshold.
 *
 * `up-webhook` checks the account a transaction landed on, against the balance
 * Up reports at that moment; `up-sync` checks every spending account after its
 * poll, catching what the webhook missed. An individual account notifies its
 * owner and a joint account every member, each against their own threshold.
 *
 * The dedupe key is the account id, and a balance back at the threshold clears
 * it, so a member is told once per fall rather than once per transaction.
 */

import {
  deliverFirings,
  type DeliveryDeps,
  type DeliverySummary,
  type Firing,
  formatCents,
} from './notify.ts'

/** The threshold of a member who has not set one. */
export const DEFAULT_LOW_BALANCE_CENTS = 100_00

/** A spending account and its balance; null `owner_member_id` is a joint account. */
export interface SpendingAccount {
  id: string
  name: string
  owner_member_id: string | null
  balance_cents: number
}

/** A member and their threshold; null is {@link DEFAULT_LOW_BALANCE_CENTS}. */
export interface MemberThreshold {
  member_id: string
  threshold_cents: number | null
}

/** A `(member, account)` pair whose balance is at or above the member's threshold. */
export interface Recovery {
  memberId: string
  accountId: string
}

/** Splits every `(account, member who sees it)` pair into warnings and recoveries. */
export function evaluateLowBalances(
  accounts: readonly SpendingAccount[],
  members: readonly MemberThreshold[],
): { firings: Firing[]; recovered: Recovery[] } {
  const firings: Firing[] = []
  const recovered: Recovery[] = []
  for (const account of accounts) {
    for (const member of members) {
      if (account.owner_member_id !== null && account.owner_member_id !== member.member_id) {
        continue
      }
      const threshold = member.threshold_cents ?? DEFAULT_LOW_BALANCE_CENTS
      if (account.balance_cents >= threshold) {
        recovered.push({ memberId: member.member_id, accountId: account.id })
        continue
      }
      firings.push({
        trigger: 'account_balance_low',
        dedupeKey: account.id,
        visibleToMemberId: member.member_id,
        payload: {
          title: `${account.name} is running low`,
          body: `${formatCents(account.balance_cents)} left, below your ${
            formatCents(threshold)
          } alert.`,
          url: '/accounts',
        },
      })
    }
  }
  return { firings, recovered }
}

export interface LowBalanceDeps {
  /** The household's open Up spending accounts to check. */
  loadAccounts: (householdId: string) => Promise<SpendingAccount[]>
  /** Every member of the household with their threshold. */
  loadMembers: (householdId: string) => Promise<MemberThreshold[]>
  /** Deletes the log rows of recovered balances, so the next fall notifies. */
  clearLog: (recovered: readonly Recovery[]) => Promise<void>
  /** The delivery loop's I/O, bound only once there is a warning to send. */
  delivery: () => Promise<DeliveryDeps>
}

/** Checks a household's spending accounts, warning of low ones and re-arming recovered ones. */
export async function notifyLowBalances(
  deps: LowBalanceDeps,
  householdId: string,
  now: Date,
): Promise<DeliverySummary | null> {
  const accounts = await deps.loadAccounts(householdId)
  if (accounts.length === 0) return null
  const { firings, recovered } = evaluateLowBalances(accounts, await deps.loadMembers(householdId))
  if (recovered.length > 0) await deps.clearLog(recovered)
  if (firings.length === 0) return null
  return deliverFirings(await deps.delivery(), householdId, firings, now)
}
