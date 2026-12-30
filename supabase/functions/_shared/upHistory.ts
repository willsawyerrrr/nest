/**
 * How far back a member's Up history is synced: the choices offered when they
 * connect, and the start instant each resolves to.
 */

import { financialYearBounds, financialYearForDate, financialYearInTimeZone } from '@nest/tax'

/** The choices, by the stable code a client sends. */
export const HISTORY_RANGES = [
  'none',
  'this_month',
  'last_3_months',
  'this_financial_year',
  'last_financial_year',
  'all_time',
] as const

export type HistoryRange = typeof HISTORY_RANGES[number]

/** The range used when a client sends none. */
export const DEFAULT_HISTORY_RANGE: HistoryRange = 'last_financial_year'

/**
 * Australian Eastern Standard Time's offset from UTC. Australia observes no
 * daylight saving on 1 July, so a financial year starts at this offset in every
 * eastern state.
 */
const AEST_OFFSET_MS = 10 * 60 * 60 * 1000

/** The range `raw` names: the default when absent, null when it is not one. */
export function parseHistoryRange(raw: unknown): HistoryRange | null {
  if (raw === undefined || raw === null) return DEFAULT_HISTORY_RANGE
  return HISTORY_RANGES.find((range) => range === raw) ?? null
}

/** How far `timeZone`'s wall clock is ahead of UTC at `instant`, in milliseconds. */
function offsetAt(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(instant)
  const part = (type: string) => Number(parts.find((p) => p.type === type)!.value)
  return Date.UTC(
    part('year'),
    part('month') - 1,
    part('day'),
    part('hour'),
    part('minute'),
    part('second'),
  ) - instant
}

/** The instant the day `midnightUtc` names (as a UTC midnight) starts in `timeZone`. */
function startOfDay(midnightUtc: number, timeZone: string): Date {
  const guess = midnightUtc - offsetAt(midnightUtc, timeZone)
  return new Date(midnightUtc - offsetAt(guess, timeZone))
}

/**
 * The instant `range` reaches back to from `now`, on `timeZone`'s calendar:
 * `none` is `now` itself, `last_3_months` the same day three months ago (or that
 * month's last day), a financial year its 1 July, and `all_time` the Unix epoch.
 */
export function historyStart(range: HistoryRange, now: Date, timeZone: string): Date {
  const [year, month, day] = now.toLocaleDateString('en-CA', { timeZone }).split('-').map(Number)
  const financialYear = financialYearInTimeZone(now, timeZone)
  switch (range) {
    case 'none':
      return now
    case 'this_month':
      return startOfDay(Date.UTC(year, month - 1, 1), timeZone)
    case 'last_3_months': {
      const lastDay = new Date(Date.UTC(year, month - 3, 0)).getUTCDate()
      return startOfDay(Date.UTC(year, month - 4, Math.min(day, lastDay)), timeZone)
    }
    case 'this_financial_year':
      return startOfDay(financialYearBounds(financialYear).start.getTime(), timeZone)
    case 'last_financial_year':
      return startOfDay(financialYearBounds(financialYear - 1).start.getTime(), timeZone)
    case 'all_time':
      return new Date(0)
  }
}

/**
 * Where a member with no stored start is synced from: midnight AEST on 1 July
 * of the financial year before the one `now` falls in, the two financial years
 * tax and budget reconciliation read.
 */
export function defaultHistoryStart(now: Date = new Date()): Date {
  const { start } = financialYearBounds(financialYearForDate(now) - 1)
  return new Date(start.getTime() - AEST_OFFSET_MS)
}

/**
 * The earliest of members' stored starts (`members.up_history_start`), a null
 * one, or an empty list, standing for {@link defaultHistoryStart}.
 */
export function earliestHistoryStart(
  stored: readonly (string | null)[],
  now: Date = new Date(),
): Date {
  const fallback = defaultHistoryStart(now).getTime()
  if (stored.length === 0) return new Date(fallback)
  return new Date(Math.min(...stored.map((start) => start ? Date.parse(start) : fallback)))
}
