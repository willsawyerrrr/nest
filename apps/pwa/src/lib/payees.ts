import {
  resolutionReason,
  ruleSuggestion,
  sameTarget,
  spendChoices,
  targetName,
  type PayeeHistory,
  type RuleSuggestion,
  type SpendChoiceSection,
  type SpendTargets,
} from './countsToward'
import { spendTarget, type SpendResolutionReason, type SpendTargetColumns } from './spend'

/** How many calendar months back the Payees screen looks. */
export const PAYEE_MONTHS = 3

/** One row of `payee_spend`: a payee's spend toward one target, for one reason. */
export type PayeeSpendRow = SpendTargetColumns & {
  payee: string
  description: string
  reason: SpendResolutionReason
  spent_cents: number
  transaction_count: number
}

/** One payee as the Payees screen lists it. */
export interface PayeeSetupRow {
  /** The payee's key: trimmed and lower-cased. */
  id: string
  /** The payee as most recently shown. */
  payee: string
  spentCents: number
  /** `3 payments · Counts toward Groceries · By default`. */
  detail: string
  suggestion: RuleSuggestion | null
}

/** The Payees screen's lists: payees still counting automatically, and those rules already place. */
export interface PayeeSetupPresentation {
  toSort: PayeeSetupRow[]
  sorted: PayeeSetupRow[]
  /** The targets a payee may be sent to: those live today. */
  choices: SpendChoiceSection[]
}

/** Local day `day` moved by `months` calendar months, clamped to the month's last day. */
export function addMonths(day: string, months: number): string {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number]
  const index = year * 12 + (month - 1) + months
  const [y, m] = [Math.floor(index / 12), (index % 12) + 1]
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(Math.min(date, last)).padStart(2, '0')}`
}

/**
 * The Payees screen's lists from `rows`, each largest first: a payee any of
 * whose spend still counts automatically is to sort, with any rule `history`
 * suggests on local day `today`; one a rule places is sorted.
 */
export function payeeSetup(
  rows: readonly PayeeSpendRow[],
  targets: SpendTargets,
  history: PayeeHistory,
  today: string,
): PayeeSetupPresentation {
  const byPayee = new Map<string, PayeeSpendRow[]>()
  for (const row of rows) {
    byPayee.set(row.payee, [...(byPayee.get(row.payee) ?? []), row])
  }
  const toSort: PayeeSetupRow[] = []
  const sorted: PayeeSetupRow[] = []
  for (const [key, parts] of byPayee) {
    const spent = parts.reduce((sum, part) => sum + part.spent_cents, 0)
    if (spent <= 0) {
      continue
    }
    const count = parts.reduce((sum, part) => sum + part.transaction_count, 0)
    const largest = parts.reduce((a, b) => (b.spent_cents > a.spent_cents ? b : a))
    const destinations = parts
      .flatMap((part) => spendTarget(part) ?? [])
      .filter((target, i, all) => all.findIndex((other) => sameTarget(other, target)) === i)
    const reasons = new Set(parts.map((part) => part.reason))
    const isAutomatic = reasons.has('default') || reasons.has('suggestion')
    const toward =
      destinations.length === 1
        ? targetName(targets, destinations[0]!)
        : `${destinations.length} places`
    const why = reasons.size === 1 ? resolutionReason(largest.reason) : 'Mixed'
    const row: PayeeSetupRow = {
      id: key,
      payee: largest.description,
      spentCents: spent,
      detail: `${count} ${count === 1 ? 'payment' : 'payments'} · Counts toward ${toward} · ${why}`,
      suggestion: isAutomatic ? ruleSuggestion(history, key, targets, today) : null,
    }
    if (!isAutomatic && reasons.has('rule')) {
      sorted.push(row)
    } else {
      toSort.push(row)
    }
  }
  const order = (a: PayeeSetupRow, b: PayeeSetupRow) =>
    b.spentCents - a.spentCents || a.payee.localeCompare(b.payee)
  return {
    toSort: toSort.sort(order),
    sorted: sorted.sort(order),
    choices: spendChoices(targets, today),
  }
}
