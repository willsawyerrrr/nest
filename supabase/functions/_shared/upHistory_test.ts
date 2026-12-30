import { assertEquals } from '@std/assert'
import {
  defaultHistoryStart,
  earliestHistoryStart,
  HISTORY_RANGES,
  historyStart,
  parseHistoryRange,
} from './upHistory.ts'

const SYDNEY = 'Australia/Sydney'

Deno.test('parseHistoryRange defaults an absent code and refuses an unknown one', () => {
  assertEquals(HISTORY_RANGES.map(parseHistoryRange), [...HISTORY_RANGES])
  assertEquals(parseHistoryRange(undefined), 'last_financial_year')
  assertEquals(parseHistoryRange(null), 'last_financial_year')
  assertEquals(parseHistoryRange('forever'), null)
  assertEquals(parseHistoryRange(3), null)
})

Deno.test('historyStart resolves each range on the household calendar', () => {
  // 31 Dec 2026, 10:30 in Sydney (UTC+11).
  const now = new Date('2026-12-30T23:30:00Z')
  const starts = HISTORY_RANGES.map((range) => historyStart(range, now, SYDNEY).toISOString())
  assertEquals(starts, [
    '2026-12-30T23:30:00.000Z',
    '2026-11-30T13:00:00.000Z',
    // 30 September has no 31st and precedes daylight saving (UTC+10).
    '2026-09-29T14:00:00.000Z',
    '2026-06-30T14:00:00.000Z',
    '2025-06-30T14:00:00.000Z',
    '1970-01-01T00:00:00.000Z',
  ])
})

Deno.test("historyStart reads the month and year off the household's local day", () => {
  // Already 1 July in Sydney, still 30 June in Perth.
  const now = new Date('2026-06-30T15:00:00Z')
  assertEquals(historyStart('this_month', now, SYDNEY).toISOString(), '2026-06-30T14:00:00.000Z')
  assertEquals(
    historyStart('this_financial_year', now, SYDNEY).toISOString(),
    '2026-06-30T14:00:00.000Z',
  )
  assertEquals(
    historyStart('this_month', now, 'Australia/Perth').toISOString(),
    '2026-05-31T16:00:00.000Z',
  )
  assertEquals(
    historyStart('this_financial_year', now, 'Australia/Perth').toISOString(),
    '2025-06-30T16:00:00.000Z',
  )
})

Deno.test('historyStart crosses a year end and lands on a real midnight', () => {
  const now = new Date('2027-01-15T01:00:00Z')
  assertEquals(historyStart('last_3_months', now, SYDNEY).toISOString(), '2026-10-14T13:00:00.000Z')
})

Deno.test('defaultHistoryStart is midnight AEST on 1 July of the prior financial year', () => {
  // 20 Nov 2026 is in FY2027, so the prior year, FY2026, began 1 Jul 2025.
  assertEquals(
    defaultHistoryStart(new Date('2026-11-20T00:00:00Z')).toISOString(),
    '2025-06-30T14:00:00.000Z',
  )
  // 30 Jun 2026 is still FY2026, so the prior year began 1 Jul 2024.
  assertEquals(
    defaultHistoryStart(new Date('2026-06-30T00:00:00Z')).toISOString(),
    '2024-06-30T14:00:00.000Z',
  )
})

Deno.test('earliestHistoryStart takes the earliest, an unset start being the default', () => {
  const now = new Date('2026-11-20T00:00:00Z')
  const early = '2020-01-01T00:00:00+00:00'
  const late = '2026-11-01T00:00:00+00:00'
  assertEquals(earliestHistoryStart([late, early], now).toISOString(), '2020-01-01T00:00:00.000Z')
  assertEquals(earliestHistoryStart([late, null], now), defaultHistoryStart(now))
  assertEquals(earliestHistoryStart([late], now).toISOString(), '2026-11-01T00:00:00.000Z')
  assertEquals(earliestHistoryStart([], now), defaultHistoryStart(now))
})
