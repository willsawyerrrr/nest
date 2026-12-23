/**
 * Pay-split routing: which account funds each budget line, and the fortnightly
 * amount to send to each. A Savings/Investments line routes through its goal's
 * linked account; every other line routes through its own destination. Summed
 * per account, the totals are the fixed-dollar pay splits the household mirrors
 * into Up by hand — the plan is the source of truth, Up holds the real splits.
 *
 * A member's spending allowance routes as one line through its own account, and
 * the lines drawn from it route with it rather than through a destination of
 * their own: the allowance is what is sent to the account, so a drawn line is
 * covered by it and never added on top.
 */

import { isDrawnFromAllowance, summariseAllowances, type MemberAllowance } from './allowance.ts'
import { amountsOf, type PeriodAmounts } from './amounts.ts'
import type { BudgetGroup, BudgetLine, Money } from './index.ts'

/** A budget line with its optional routing: a funding goal, or a direct destination account. */
export interface AssignableLine extends BudgetLine {
  /** The line's id, a stable key for its entry in an account's breakdown. */
  readonly id: string
  /** The line's name, shown in an account's breakdown. */
  readonly name: string
  /** Goal a Savings/Investments line funds; the goal's linked account supplies the route. */
  readonly goalId?: string | null
  /** Account a non-Savings/Investments line is funded from. */
  readonly destinationAccountId?: string | null
}

/** One budget line behind an account's split: its identity and its share of the total in each period. */
export interface AssignmentLine extends PeriodAmounts {
  readonly id: string
  readonly name: string
}

/** A member's allowance with its display name and the account that funds it. */
export interface AssignableAllowance extends MemberAllowance {
  /** The allowance's name in an account's breakdown, e.g. `Ada's allowance`. */
  readonly name: string
  /** Account the allowance is funded from; null leaves it unrouted. */
  readonly destinationAccountId?: string | null
}

/** A goal and the account (a synced Up saver) it draws its balance from, if any. */
export interface RoutableGoal {
  readonly id: string
  readonly linkedAccountId?: string | null
}

/** Per-account totals, plus the total of lines that resolve to no account. */
export interface AccountAssignments {
  /** Each account's fortnightly total. */
  readonly byAccount: Readonly<Record<string, Money>>
  /** Each account's total in every period, keyed as `byAccount`. */
  readonly amountsByAccount: Readonly<Record<string, PeriodAmounts>>
  /**
   * The budget lines behind each account's total, keyed by account id and in
   * input order. Each account's lines sum to its total in every period.
   */
  readonly linesByAccount: Readonly<Record<string, readonly AssignmentLine[]>>
  readonly unassignedFortnightlyCents: Money
  /** What is routed nowhere, in every period. */
  readonly unassigned: PeriodAmounts
}

/** The two groups whose destination is derived from their goal, not set directly. */
const GOAL_ROUTED_GROUPS: ReadonlySet<BudgetGroup> = new Set<BudgetGroup>([
  'savings',
  'investments',
])

/**
 * Resolves the account that funds a line: a Savings/Investments line routes
 * through its goal's `linkedAccountId`; every other line uses its own
 * `destinationAccountId`. Returns null when the route is unset — a
 * Savings/Investments line with no goal or an unlinked goal, or another line
 * with no destination.
 */
export function resolveDestinationAccountId(
  line: AssignableLine,
  goals: readonly RoutableGoal[],
): string | null {
  if (GOAL_ROUTED_GROUPS.has(line.group)) {
    const goal = goals.find((candidate) => candidate.id === line.goalId)
    return goal?.linkedAccountId ?? null
  }
  return line.destinationAccountId ?? null
}

function assignmentLine(
  id: string,
  name: string,
  { weeklyCents, fortnightlyCents, monthlyCents }: PeriodAmounts,
): AssignmentLine {
  return { id, name, weeklyCents, fortnightlyCents, monthlyCents }
}

function totalOf(lines: readonly PeriodAmounts[]): PeriodAmounts {
  return {
    weeklyCents: lines.reduce((total, line) => total + line.weeklyCents, 0),
    fortnightlyCents: lines.reduce((total, line) => total + line.fortnightlyCents, 0),
    monthlyCents: lines.reduce((total, line) => total + line.monthlyCents, 0),
  }
}

function mapValues<In, Out>(
  record: Readonly<Record<string, In>>,
  map: (value: In) => Out,
): Record<string, Out> {
  return Object.fromEntries(Object.entries(record).map(([key, value]) => [key, map(value)]))
}

/**
 * Groups lines by their resolved funding account, summing each group's
 * amounts and keeping the contributing lines behind it. Lines that
 * resolve to no account fall into `unassigned`. Routing is
 * date-independent, so no `now` is needed.
 *
 * Each of `allowances` contributes one line, `allowance:<memberId>`, for its
 * amount to its own account; lines drawn from an allowance contribute nothing themselves.
 */
export function assignmentsByAccount(
  lines: readonly AssignableLine[],
  goals: readonly RoutableGoal[],
  allowances: readonly AssignableAllowance[] = [],
): AccountAssignments {
  const linesByAccount: Record<string, AssignmentLine[]> = {}
  const unassignedLines: AssignmentLine[] = []
  const assign = (line: AssignmentLine, accountId: string | null): void => {
    const routed = accountId === null ? unassignedLines : (linesByAccount[accountId] ??= [])
    routed.push(line)
  }
  for (const line of lines) {
    if (!isDrawnFromAllowance(line, allowances)) {
      assign(
        assignmentLine(
          line.id,
          line.name,
          amountsOf(line.amountCents, line.frequency, line.interval),
        ),
        resolveDestinationAccountId(line, goals),
      )
    }
  }
  for (const summary of summariseAllowances(lines, allowances)) {
    const allowance = allowances.find((candidate) => candidate.memberId === summary.memberId)!
    assign(
      assignmentLine(`allowance:${summary.memberId}`, allowance.name, summary.allowance),
      allowance.destinationAccountId ?? null,
    )
  }
  const amountsByAccount = mapValues(linesByAccount, totalOf)
  const unassigned = totalOf(unassignedLines)
  return {
    byAccount: mapValues(amountsByAccount, (amounts) => amounts.fortnightlyCents),
    amountsByAccount,
    linesByAccount,
    unassignedFortnightlyCents: unassigned.fortnightlyCents,
    unassigned,
  }
}

/**
 * Whether a recommended split differs from what is currently configured for the
 * account, so the Splits tab should prompt a re-confirm. A null configured
 * amount means the split has never been confirmed and always needs updating.
 * Source-agnostic: the configured amount may come from an app-side confirmation
 * or, in future, from the bank's API.
 */
export function paySplitNeedsUpdate(
  recommendedCents: Money,
  configuredCents: Money | null,
): boolean {
  return configuredCents === null || configuredCents !== recommendedCents
}

/**
 * Whether a routed account belongs in the recommended pay splits (a transfer
 * destination the household mirrors into Up) rather than the "stays" section
 * (the pay account itself, where pay lands with no transfer needed). Once the
 * household has designated a pay account, every other routed account — the other
 * spending accounts and the savers — is a split destination; until then, only
 * savers are, and spending accounts are shown as staying put.
 */
export function isRecommendedSplitAccount(
  account: { readonly isPayAccount: boolean; readonly isSaver: boolean },
  hasPayAccount: boolean,
): boolean {
  return hasPayAccount ? !account.isPayAccount : account.isSaver
}

/**
 * Rounds an amount up to the next multiple of `stepCents`, never below it — the
 * figure a person types into Up, where cents-exact splits add no value and a
 * recommended split should never fund a line short. An exact multiple is left
 * unchanged; a non-positive step returns the amount unchanged.
 */
export function roundCentsUpToStep(amountCents: Money, stepCents: Money): Money {
  if (stepCents <= 0) {
    return amountCents
  }
  return Math.ceil(amountCents / stepCents) * stepCents
}
