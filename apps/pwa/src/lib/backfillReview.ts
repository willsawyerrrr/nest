import { formatIsoDate } from './dates'

/** Which backfilled transactions to mark reviewed. */
export type BackfillScope = 'all' | 'until' | 'since'

export const BACKFILL_SCOPES: { value: BackfillScope; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'until', label: 'Up to' },
  { value: 'since', label: 'Since' },
]

/** The days a scope covers, both inclusive; null leaves that end open. */
export interface BackfillRange {
  from: string | null
  to: string | null
}

/** The backfilled transactions a range holds, and the days they were made. */
export interface BackfillOffer {
  transactions: number
  firstOn: string
  lastOn: string
}

/** The range a scope covers from or up to `day`. */
export function backfillRange(scope: BackfillScope, day: string | null): BackfillRange {
  return {
    from: scope === 'since' ? day : null,
    to: scope === 'until' ? day : null,
  }
}

function transactionCount(count: number): string {
  return `${count.toLocaleString('en-AU')} transaction${count === 1 ? '' : 's'}`
}

/** What the offer covers, e.g. `Syncing your Up history brought in 1,204 transactions …`. */
export function backfillSummary({ transactions, firstOn, lastOn }: BackfillOffer): string {
  const days =
    firstOn === lastOn
      ? `from ${formatIsoDate(firstOn)}`
      : `from ${formatIsoDate(firstOn)} to ${formatIsoDate(lastOn)}`
  return `Syncing your Up history brought in ${transactionCount(transactions)} to review, ${days}. You can mark them reviewed without checking each one.`
}

/** The confirming button, e.g. `Mark 412 reviewed`. */
export function backfillAction(count: number | null): string {
  return count === null ? 'Mark reviewed' : `Mark ${count.toLocaleString('en-AU')} reviewed`
}

/** What marking them did, e.g. `Marked 412 transactions reviewed.` */
export function backfillOutcome(marked: number): string {
  return `Marked ${transactionCount(marked)} reviewed.`
}
