import { describe, expect, it } from 'vitest'
import {
  nextPay,
  PAY_CYCLE_EPOCH,
  payCycleAnchor,
  payCycleOffer,
  payCyclePeriod,
  type PayCadenceInflow,
  type PayCycle,
} from './payCycle.ts'

const START = '1970-01-01'
const cycle = (
  cadence: PayCycle['cadence'],
  payday_anchor: string | null = null,
  valid_from = START,
): PayCycle => ({ cadence, payday_anchor, valid_from })

const DAY_MS = 86_400_000
const addDays = (iso: string, days: number) =>
  new Date(Date.parse(iso) + days * DAY_MS).toISOString().slice(0, 10)

const dates = ({ periodStart, periodEnd }: { periodStart: string; periodEnd: string }) => [
  periodStart,
  periodEnd,
]
const at = (cycles: readonly PayCycle[], today: string, offset = 0) =>
  dates(payCyclePeriod(cycles, [], today, offset))

describe('payCycleAnchor', () => {
  const inflow = (overrides: Partial<Parameters<typeof payCycleAnchor>[0][number]>) => ({
    type: 'salary',
    paid_on: null,
    pay_anchor_date: null,
    ...overrides,
  })

  it('takes the earliest confirmed payday among recurring salary and wage inflows', () => {
    expect(
      payCycleAnchor([
        inflow({ pay_anchor_date: '2026-07-16' }),
        inflow({ type: 'wage', pay_anchor_date: '2026-07-09' }),
        inflow({ type: 'other', pay_anchor_date: '2026-01-01' }),
        inflow({ paid_on: '2026-01-02', pay_anchor_date: '2026-01-02' }),
      ]),
    ).toBe('2026-07-09')
  })

  it('falls back to the epoch with no confirmed payday', () => {
    expect(payCycleAnchor([inflow({})])).toBe(PAY_CYCLE_EPOCH)
  })

  it('reads a field left out as null', () => {
    expect(payCycleAnchor([{ type: 'salary', pay_anchor_date: '2026-07-16' }])).toBe('2026-07-16')
    expect(payCycleAnchor([{ type: 'salary' }])).toBe(PAY_CYCLE_EPOCH)
  })
})

describe('payCyclePeriod', () => {
  const PAYDAY = '2026-07-09'

  it.each([
    // No confirmed payday: before the epoch, on it, over a daylight-saving change, a new year and a leap day.
    [null, '2020-06-17', '2020-06-30', '2019-06-05', '2020-06-03', '2020-07-01', '2020-07-15'],
    [null, '2020-07-01', '2020-07-14', '2019-06-19', '2020-06-17', '2020-07-15', '2020-07-29'],
    [null, '2026-09-30', '2026-10-13', '2025-09-17', '2026-09-16', '2026-10-14', '2026-10-28'],
    [null, '2026-12-23', '2027-01-05', '2025-12-10', '2026-12-09', '2027-01-06', '2027-01-20'],
    [null, '2028-02-16', '2028-02-29', '2027-02-03', '2028-02-02', '2028-03-01', '2028-03-15'],
    // A payday on 9 July 2026: well before it, just before it, on it and after it.
    [PAYDAY, '2025-11-27', '2025-12-10', '2024-11-14', '2025-11-13', '2025-12-11', '2025-12-25'],
    [PAYDAY, '2026-06-25', '2026-07-08', '2025-06-12', '2026-06-11', '2026-07-09', '2026-07-23'],
    [PAYDAY, '2026-07-09', '2026-07-22', '2025-06-26', '2026-06-25', '2026-07-23', '2026-08-06'],
    [PAYDAY, '2026-12-24', '2027-01-06', '2025-12-11', '2026-12-10', '2027-01-07', '2027-01-21'],
    [PAYDAY, '2028-02-17', '2028-03-01', '2027-02-04', '2028-02-03', '2028-03-02', '2028-03-16'],
  ])(
    'with payday %s, holds every day of the fortnight %s to %s and steps to those around it',
    (payday, periodStart, periodEnd, back27, back1, forward1, forward2) => {
      const inflows =
        payday === null ? [] : [{ type: 'salary', paid_on: null, pay_anchor_date: payday }]
      const starts = [
        [-27, back27],
        [-1, back1],
        [0, periodStart],
        [1, forward1],
        [2, forward2],
      ] as const
      expect(addDays(periodStart, 13)).toBe(periodEnd)
      for (const cycles of [[], [cycle('fortnightly')]]) {
        for (let day = 0; day < 14; day += 1) {
          for (const [offset, start] of starts) {
            const expected = { periodStart: start, periodEnd: addDays(start, 13) }
            expect(payCyclePeriod(cycles, inflows, addDays(periodStart, day), offset)).toEqual({
              ...expected,
              cadence: 'fortnightly',
              turn: expected,
            })
          }
        }
      }
    },
  )

  it('steps a fortnightly cycle from its own payday, both ways', () => {
    const fortnightly = [cycle('fortnightly', '2026-11-12')]
    expect(at(fortnightly, '2026-11-12')).toEqual(['2026-11-12', '2026-11-25'])
    expect(at(fortnightly, '2026-11-25')).toEqual(['2026-11-12', '2026-11-25'])
    expect(at(fortnightly, '2026-11-26')).toEqual(['2026-11-26', '2026-12-09'])
    expect(at(fortnightly, '2026-11-11')).toEqual(['2026-10-29', '2026-11-11'])
    expect(at(fortnightly, '2026-11-20', -1)).toEqual(['2026-10-29', '2026-11-11'])
    expect(at(fortnightly, '2026-11-12', 2)).toEqual(['2026-12-10', '2026-12-23'])
  })

  it('covers days before the first cycle and before the anchor', () => {
    expect(at([cycle('fortnightly', '2026-11-12', '2026-11-12')], '2026-11-11')).toEqual([
      '2026-10-29',
      '2026-11-11',
    ])
  })

  it('steps a weekly cycle in sevens, across a year boundary', () => {
    const weekly = [cycle('weekly', '2026-12-24')]
    expect(at(weekly, '2027-01-01')).toEqual(['2026-12-31', '2027-01-06'])
    expect(at(weekly, '2027-01-01', -1)).toEqual(['2026-12-24', '2026-12-30'])
  })

  it('runs a monthly cycle from payday to the day before the next', () => {
    const monthly = [cycle('monthly', '2026-11-15')]
    expect(at(monthly, '2026-12-14')).toEqual(['2026-11-15', '2026-12-14'])
    expect(at(monthly, '2026-12-15')).toEqual(['2026-12-15', '2027-01-14'])
    expect(at(monthly, '2026-12-15', -12)).toEqual(['2025-12-15', '2026-01-14'])
  })

  it('pays on the last day of a month too short for the payday, then returns to it', () => {
    const monthly = [cycle('monthly', '2026-01-31')]
    expect(at(monthly, '2026-01-31')).toEqual(['2026-01-31', '2026-02-27'])
    expect(at(monthly, '2026-01-31', 1)).toEqual(['2026-02-28', '2026-03-30'])
    expect(at(monthly, '2026-01-31', 2)).toEqual(['2026-03-31', '2026-04-29'])
    expect(at(monthly, '2028-02-29')).toEqual(['2028-02-29', '2028-03-30'])
    expect(at(monthly, '2028-02-28')).toEqual(['2028-01-31', '2028-02-28'])
  })

  it('takes an unanchored monthly payday from the inflows, else the 1st', () => {
    const inflow = { type: 'wage', paid_on: null, pay_anchor_date: '2026-07-20' }
    expect(dates(payCyclePeriod([cycle('monthly')], [inflow], '2026-12-23'))).toEqual([
      '2026-12-20',
      '2027-01-19',
    ])
    expect(at([cycle('monthly')], '2026-12-23')).toEqual(['2026-12-01', '2026-12-31'])
  })

  it('cuts both cycles at a change and says which turn each part belongs to', () => {
    const history = [
      cycle('monthly', '2026-01-15', '2027-01-08'),
      cycle('fortnightly', '2026-12-24'),
    ]
    expect(payCyclePeriod(history, [], '2027-01-07')).toEqual({
      periodStart: '2027-01-07',
      periodEnd: '2027-01-07',
      cadence: 'fortnightly',
      turn: { periodStart: '2027-01-07', periodEnd: '2027-01-20' },
    })
    expect(payCyclePeriod(history, [], '2027-01-08')).toEqual({
      periodStart: '2027-01-08',
      periodEnd: '2027-01-14',
      cadence: 'monthly',
      turn: { periodStart: '2026-12-15', periodEnd: '2027-01-14' },
    })
    expect(at(history, '2027-01-20', -3)).toEqual(['2026-12-24', '2027-01-06'])
    expect(at(history, '2026-12-24', 3)).toEqual(['2027-01-15', '2027-02-14'])
  })

  it('opens a whole period on a change that falls on a payday', () => {
    const history = [
      cycle('fortnightly', '2027-01-01'),
      cycle('monthly', '2027-01-15', '2027-01-15'),
    ]
    const incoming = payCyclePeriod(history, [], '2027-01-15')
    expect(dates(incoming)).toEqual(dates(incoming.turn))
    expect(at(history, '2027-01-15', -1)).toEqual(['2027-01-01', '2027-01-14'])
  })

  it('places every day in exactly one period, stepping back as it steps forward', () => {
    const history = [
      cycle('fortnightly'),
      cycle('monthly', '2026-01-31', '2026-02-10'),
      cycle('weekly', '2026-05-06', '2026-05-30'),
      cycle('monthly', null, '2026-05-31'),
    ]
    let current = payCyclePeriod(history, [], '2026-01-01')
    for (let step = 1; step < 40; step += 1) {
      const next = payCyclePeriod(history, [], '2026-01-01', step)
      expect(next.periodStart).toBe(addDays(current.periodEnd, 1))
      expect(payCyclePeriod(history, [], next.periodEnd, -1)).toEqual(current)
      expect(payCyclePeriod(history, [], next.periodStart)).toEqual(next)
      current = next
    }
  })
})

describe('payCycleOffer', () => {
  const inflow = (overrides: Partial<PayCadenceInflow>): PayCadenceInflow => ({
    type: 'salary',
    paid_on: null,
    schedule: 'annual',
    interval_count: null,
    pay_schedule: null,
    pay_interval_count: null,
    ...overrides,
  })

  it('offers the cadence a salary or wage is paid on where it differs', () => {
    expect(payCycleOffer(inflow({ pay_schedule: 'monthly' }), 'fortnightly')).toBe('monthly')
    expect(payCycleOffer(inflow({ type: 'wage', schedule: 'weekly' }), 'monthly')).toBe('weekly')
    expect(payCycleOffer(inflow({ pay_schedule: 'monthly' }), 'monthly')).toBeNull()
  })

  it('reads the pay cadence ahead of the one the amount is expressed in', () => {
    const paid = inflow({ schedule: 'monthly', pay_schedule: 'fortnightly' })
    expect(payCycleOffer(paid, 'fortnightly')).toBeNull()
  })

  it.each([
    ['every_n_weeks', 1, 'weekly'],
    ['every_n_weeks', 2, 'fortnightly'],
    ['every_n_months', 1, 'monthly'],
    ['every_n_weeks', 3, null],
    ['every_n_weeks', 4, null],
    ['every_n_months', 2, null],
    ['quarterly', null, null],
    ['biannual', null, null],
    ['annual', null, null],
  ] as const)('reads %s %s as %s', (frequency, interval, expected) => {
    const other = expected === 'weekly' ? 'monthly' : 'weekly'
    const paid = inflow({ pay_schedule: frequency, pay_interval_count: interval })
    const expressed = inflow({ schedule: frequency, interval_count: interval })
    expect(payCycleOffer(paid, other)).toBe(expected)
    expect(payCycleOffer(expressed, other)).toBe(expected)
  })

  it('offers nothing for other income, a one-off, or an inflow with no cadence', () => {
    for (const type of ['other', 'reimbursement']) {
      expect(payCycleOffer(inflow({ type, schedule: 'monthly' }), 'fortnightly')).toBeNull()
    }
    const oneOff = inflow({ paid_on: '2026-12-01', schedule: null })
    expect(payCycleOffer(oneOff, 'fortnightly')).toBeNull()
    expect(payCycleOffer(inflow({ schedule: null }), 'fortnightly')).toBeNull()
  })
})

describe('nextPay', () => {
  const fortnightly = [cycle('fortnightly', '2027-01-01')]

  it('is the first payday after today', () => {
    const next = { day: '2027-01-15', cadence: 'fortnightly', payday: '2027-01-15' }
    expect(nextPay(fortnightly, [], '2027-01-02')).toEqual(next)
    expect(nextPay(fortnightly, [], '2027-01-14')).toEqual(next)
  })

  it('is today on a payday', () => {
    expect(nextPay(fortnightly, [], '2027-01-15').payday).toBe('2027-01-15')
  })

  it('reads the payday off a salary when the cycle has none', () => {
    const salary = { type: 'salary', paid_on: null, pay_anchor_date: '2027-01-08' }
    expect(nextPay([], [salary], '2027-01-09').payday).toBe('2027-01-22')
  })

  it('is today with no payday confirmed', () => {
    expect(nextPay([cycle('monthly')], [], '2027-01-09')).toEqual({
      day: '2027-01-09',
      cadence: 'monthly',
      payday: null,
    })
    expect(nextPay([], [], '2027-01-09').cadence).toBe('fortnightly')
  })

  it('takes the cadence of the cycle the pay falls in', () => {
    const cycles = [...fortnightly, cycle('monthly', '2027-01-20', '2027-01-20')]
    const next = { day: '2027-01-20', cadence: 'monthly', payday: '2027-01-20' }
    expect(nextPay(cycles, [], '2027-01-16')).toEqual(next)
    expect(nextPay(cycles.toReversed(), [], '2027-01-16')).toEqual(next)
  })
})
