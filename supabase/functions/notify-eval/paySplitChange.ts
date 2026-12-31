/**
 * The pay-split change alert: a budget item that starts, stops or changes from
 * a date alters the splits the household has to set with its bank, so it is told
 * once its next pay is the first the change applies to.
 */

import {
  nextPay,
  type PayCycle,
  type PayCycleInflow,
  payCyclePeriod,
  resolveDestinationAccountId,
} from '@nest/plan'
import { goalsVisibleTo, type OwnedGoal } from '../_shared/goalVisibility.ts'
import { type Firing, formatCents } from '../_shared/notify.ts'
import {
  accountLabel,
  type AccountRow,
  type GoalRow,
  paySplitOn,
  type PaySplitRows,
} from '../pay-split/run.ts'

/** The most accounts the alert names. */
const NAMED_ACCOUNTS = 3

/** The `pay_split` columns this reads: the split the household has set with its bank. */
export interface ConfirmedSplitRow {
  account_id: string
  confirmed_fortnightly_cents: number
  confirmed_cadence: string
  confirmed_cents: number | null
}

/** Everything the alert reads for one household. */
export interface PaySplitChangeRows
  extends Omit<PaySplitRows, 'today' | 'payCycles' | 'inflows' | 'goals' | 'accounts'> {
  goals: readonly (GoalRow & OwnedGoal)[]
  accounts: readonly (AccountRow & { owner_member_id: string | null })[]
  paySplits: readonly ConfirmedSplitRow[]
}

/** The ISO date the day before `iso`. */
function dayBefore(iso: string): string {
  return new Date(Date.parse(iso) - 86_400_000).toISOString().slice(0, 10)
}

/** `15 January` from an ISO date. */
function dayAndMonth(iso: string): string {
  return new Date(iso).toLocaleDateString('en-AU', {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  })
}

/** `$350`, keeping any odd cents. */
function dollars(cents: number): string {
  return formatCents(cents).replace(/\.00$/, '')
}

/**
 * The alert for each member, naming only the accounts they see: the splits for
 * the next pay that differ from the last pay's because an item's dates fall
 * between the two. With no payday confirmed, the two are today and yesterday.
 *
 * Only a household that uses pay splits, having chosen its pay account or
 * confirmed a split, is told, and an account already confirmed at its new amount
 * is left out. The dedupe key counts the dated changes, so a further one for the
 * same pay is told and a repriced or confirmed item is not.
 */
export function paySplitChangeFirings(
  rows: PaySplitChangeRows,
  payCycles: readonly PayCycle[],
  inflows: readonly PayCycleInflow[],
  today: string,
): Firing[] {
  if (rows.payAccountId === null && rows.paySplits.length === 0) return []
  const { day, cadence, payday } = nextPay(payCycles, inflows, today)
  const previous = payday === null
    ? dayBefore(today)
    : payCyclePeriod(payCycles, inflows, payday, -1).periodStart
  const isBetween = (date: string | null | undefined) =>
    date != null && date > previous && date <= day
  const dated = rows.budgetLines.filter((line) =>
    line.managed_by == null && line.allowance_member_id === null &&
    (isBetween(line.starts_on) || isBetween(line.retired_on))
  )
  if (dated.length === 0) return []
  const confirmed = new Map(rows.paySplits.map((split) => [split.account_id, split]))

  return rows.members.flatMap((member): Firing[] => {
    const goals = goalsVisibleTo(rows.goals, member.id)
    const accounts = rows.accounts.filter((account) =>
      account.type !== 'savings' || account.owner_member_id === null ||
      account.owner_member_id === member.id
    )
    const centsOn = (on: string) =>
      new Map(
        paySplitOn({ ...rows, goals, accounts }, on, cadence).splits
          .map((split) => [split.accountId, split.cycleCents]),
      )
    const before = centsOn(previous)
    const after = centsOn(day)
    const moved = accounts.filter(({ id }) => (before.get(id) ?? 0) !== (after.get(id) ?? 0))
    const changes = moved.flatMap(({ id, name }) => {
      const to = after.get(id) ?? 0
      const split = confirmed.get(id)
      const set = split?.confirmed_cadence === cadence
        ? split.confirmed_cents ?? split.confirmed_fortnightly_cents
        : null
      const from = set ?? before.get(id) ?? 0
      return from === to ? [] : [`${accountLabel(name)} ${dollars(from)} → ${dollars(to)}`]
    }).sort()
    if (changes.length === 0) return []

    const movedIds = new Set(moved.map((account) => account.id))
    const routes = goals.map((goal) => ({ id: goal.id, linkedAccountId: goal.linked_account_id }))
    const count = dated.filter((line) => {
      const accountId = resolveDestinationAccountId({
        id: line.id,
        name: line.name,
        group: line.line_group,
        amountCents: line.amount_cents,
        frequency: line.frequency,
        goalId: line.goal_id,
        destinationAccountId: line.destination_account_id,
      }, routes)
      return accountId !== null && movedIds.has(accountId)
    }).length
    const more = changes.length - NAMED_ACCOUNTS
    const named = changes.slice(0, NAMED_ACCOUNTS).join(', ') +
      (more > 0 ? ` and ${more} more` : '')
    return [{
      trigger: 'pay_split_change',
      dedupeKey: `${day}:${count}`,
      visibleToMemberId: member.id,
      payload: {
        title: 'Your pay splits need updating',
        body: `${
          payday === null ? 'From your next pay' : `For your pay on ${dayAndMonth(payday)}`
        }: ${named}.`,
        url: '/splits',
      },
    }]
  })
}
