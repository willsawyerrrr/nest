/**
 * The Budget screen's figures: each line's amounts in every period, each group's
 * subtotal, and each allowance reconciled against the lines
 * drawn from it. The PWA and the native app both read them from here.
 */

import {
  isDrawnFromAllowance,
  summariseAllowances,
  type AllowanceSummary,
  type MemberAllowance,
} from './allowance.ts'
import { addAmounts, amountsOf, ZERO_AMOUNTS, type Amounts } from './amounts.ts'
import type { BudgetGroup, BudgetLine } from './index.ts'
import { isBudgetLineActive } from './lifespan.ts'

/** The budget groups in display order. */
const GROUPS: readonly BudgetGroup[] = [
  'needs',
  'wants',
  'discretionary',
  'temporary',
  'savings',
  'investments',
]

/** The Budget screen's figures for a set of lines and allowances. */
export interface BudgetOverview {
  /** Each input line's amounts, in input order, whether or not it is active. */
  readonly lines: readonly Amounts[]
  /** Each group's fortnightly subtotal: the fortnightly figure of {@link groupAmounts}. */
  readonly groups: Readonly<Record<BudgetGroup, number>>
  /**
   * Each group's subtotal in every period. A line drawn from an allowance counts
   * inside the allowance, which joins Discretionary in full, so the subtotals
   * agree with the Summary.
   */
  readonly groupAmounts: Readonly<Record<BudgetGroup, Amounts>>
  readonly allowances: readonly AllowanceSummary[]
}

/**
 * Reconciles `lines` and `allowances` into the Budget screen's figures. Every
 * line has its amounts; with `today` (the household's local day), only the lines
 * active that day count toward the group subtotals and allowances, so an item
 * not yet started or already retired is listed but not totalled.
 */
export function budgetOverview(
  lines: readonly BudgetLine[],
  allowances: readonly MemberAllowance[],
  today?: string,
): BudgetOverview {
  const amounts = lines.map((line) => amountsOf(line.amountCents, line.frequency, line.interval))
  const counts = (line: BudgetLine) => today === undefined || isBudgetLineActive(line, today)
  const summaries = summariseAllowances(lines.filter(counts), allowances)
  const groupAmounts = Object.fromEntries(GROUPS.map((group) => [group, ZERO_AMOUNTS])) as Record<
    BudgetGroup,
    Amounts
  >
  lines.forEach((line, index) => {
    if (counts(line) && !isDrawnFromAllowance(line, allowances)) {
      groupAmounts[line.group] = addAmounts(groupAmounts[line.group], amounts[index]!)
    }
  })
  groupAmounts.discretionary = summaries.reduce(
    (total, summary) => addAmounts(total, summary.allowance),
    groupAmounts.discretionary,
  )
  const groups = Object.fromEntries(
    GROUPS.map((group) => [group, groupAmounts[group].fortnightlyCents]),
  ) as Record<BudgetGroup, number>
  return { lines: amounts, groups, groupAmounts, allowances: summaries }
}
