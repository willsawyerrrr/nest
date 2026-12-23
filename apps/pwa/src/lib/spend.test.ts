import { describe, expect, it } from 'vitest'
import { amountsOf } from '@nest/plan'
import { makeBudgetLine, makeMemberAllowance } from '../test/fixtures'
import {
  accruedCents,
  allowanceSpend,
  allPeriods,
  budgetSpendPeriods,
  calendarMonth,
  groupSpendOf,
  isCut,
  lineSpend,
  notBudgetedSpend,
  overlaps,
  periodKey,
  periodLabel,
  plannedCents,
  prorated,
  spendHeading,
  spendTarget,
  spendWindow,
  targetSpend,
  viewedSubtotal,
  windowLabel,
  windowWithin,
  type BudgetSpendContext,
  type TargetSpendRow,
} from './spend'

const fortnight = { periodStart: '2026-11-12', periodEnd: '2026-11-25' }

function row(overrides: Partial<TargetSpendRow>): TargetSpendRow {
  return {
    target_kind: 'budget_line',
    budget_line_id: 'l1',
    allowance_member_id: null,
    status: 'settled',
    spent_cents: 0,
    ...overrides,
  }
}

function context(rows: TargetSpendRow[], isCurrent = true, today = '2026-11-20') {
  const periods = budgetSpendPeriods('pay-cycle', fortnight, today)
  const spend = targetSpend(rows)
  return {
    periods,
    byPeriod: new Map(allPeriods(periods).map((period) => [periodKey(period), spend])),
    isCurrent,
    today,
  } satisfies BudgetSpendContext
}

describe('spendWindow', () => {
  it('compares each cadence over the shortest period holding a whole turn', () => {
    expect(spendWindow('weekly', null, 'fortnightly')).toBe('pay-cycle')
    expect(spendWindow('monthly', null, 'fortnightly')).toBe('month')
    expect(spendWindow('quarterly', null, 'fortnightly')).toBe('quarter')
    expect(spendWindow('biannual', null, 'fortnightly')).toBe('year')
    expect(spendWindow('every_n_weeks', 3, 'fortnightly')).toBe('month')
    expect(spendWindow('every_n_weeks', 6, 'fortnightly')).toBe('quarter')
    expect(spendWindow('every_n_months', 2, 'fortnightly')).toBe('quarter')
    expect(spendWindow('every_n_months', 6, 'fortnightly')).toBe('year')
    expect(spendWindow('every_n_weeks', null, 'fortnightly')).toBe('pay-cycle')
    expect(spendWindow('every_n_weeks', 26, 'fortnightly')).toBe('year')
    expect(spendWindow('every_n_months', 1, 'fortnightly')).toBe('month')
    expect(spendWindow('fortnightly', null, 'fortnightly')).toBe('pay-cycle')
    expect(spendWindow('annual', null, 'fortnightly')).toBe('year')
  })

  it('compares over the pay cycle only the cadences no longer than it', () => {
    expect(spendWindow('weekly', null, 'weekly')).toBe('pay-cycle')
    expect(spendWindow('every_n_weeks', 1, 'weekly')).toBe('pay-cycle')
    expect(spendWindow('fortnightly', null, 'weekly')).toBe('month')
    expect(spendWindow('every_n_weeks', 2, 'weekly')).toBe('month')
    expect(spendWindow('monthly', null, 'monthly')).toBe('pay-cycle')
    expect(spendWindow('every_n_weeks', 4, 'monthly')).toBe('pay-cycle')
    expect(spendWindow('every_n_weeks', 5, 'monthly')).toBe('quarter')
  })

  it('expects a share of the annual amount per window', () => {
    const amounts = amountsOf(1_200_00, 'annual')
    const periods = budgetSpendPeriods('pay-cycle', fortnight, '2026-11-20')
    expect(plannedCents('quarter', amounts, periods)).toBe(300_00)
    expect(plannedCents('year', amounts, periods)).toBe(1_200_00)
  })
})

describe('spendTarget', () => {
  it('names nothing for a row missing its id', () => {
    expect(spendTarget(row({ budget_line_id: null }))).toBeNull()
    expect(spendTarget(row({ target_kind: 'allowance' }))).toBeNull()
    expect(targetSpend([row({ budget_line_id: null, spent_cents: 5_00 })]).size).toBe(0)
  })
})

describe('budgetSpendPeriods', () => {
  it('holds today within the current fortnight', () => {
    const periods = budgetSpendPeriods('pay-cycle', fortnight, '2026-11-20')
    expect(periods.reference).toBe('2026-11-20')
    expect(periods.month).toEqual({ periodStart: '2026-11-01', periodEnd: '2026-11-30' })
    expect(periods.quarter).toEqual({ periodStart: '2026-10-01', periodEnd: '2026-12-31' })
    expect(periods.year).toEqual({ periodStart: '2026-07-01', periodEnd: '2027-06-30' })
    expect(periods.yearToDate).toEqual({ periodStart: '2026-07-01', periodEnd: '2026-11-20' })
    expect(windowLabel('quarter', periods, true)).toBe('Oct – Dec 2026')
    expect(windowLabel('year', periods, true)).toBe('FY2027')
  })

  it('holds an earlier fortnight’s last day', () => {
    expect(budgetSpendPeriods('pay-cycle', fortnight, '2027-01-05').reference).toBe('2026-11-25')
    expect(spendHeading('fortnight', false)).toBe('Spent that fortnight')
    expect(spendHeading('fortnight', true)).toBe('Spent this fortnight')
    expect(periodLabel(fortnight)).toBe('12 Nov 2026 – 25 Nov 2026')
  })

  it('opens the financial year the July before a day in its second half', () => {
    const periods = budgetSpendPeriods(
      'pay-cycle',
      { periodStart: '2027-02-04', periodEnd: '2027-02-17' },
      '2027-02-10',
    )
    expect(periods.year.periodStart).toBe('2026-07-01')
    expect(windowLabel('pay-cycle', periods, false)).toBe('That fortnight')
  })
})

describe('accruedCents and prorated', () => {
  const periods = budgetSpendPeriods('pay-cycle', fortnight, '2026-11-20')

  it('accrues the annual amount over the days run, from the item’s start', () => {
    expect(accruedCents(periods, 365_00, null, null)).toBe(143_00)
    expect(accruedCents(periods, 365_00, '2026-11-01', null)).toBe(20_00)
    expect(accruedCents(periods, 365_00, null, '2026-07-11')).toBe(10_00)
  })

  it('prorates by the days a line is in the plan', () => {
    expect(prorated(makeBudgetLine({ starts_on: '2026-11-19' }), 14_00, fortnight)).toBe(7_00)
    expect(prorated(makeBudgetLine({ retired_on: '2026-11-12' }), 14_00, fortnight)).toBe(0)
  })

  it('reads whether a line is in the plan during a period', () => {
    expect(overlaps(makeBudgetLine({ starts_on: '2026-11-26' }), fortnight)).toBe(false)
    expect(overlaps(makeBudgetLine({ retired_on: '2026-11-12' }), fortnight)).toBe(false)
    expect(overlaps(makeBudgetLine({ retired_on: '2026-11-13' }), fortnight)).toBe(true)
  })
})

describe('lineSpend', () => {
  it('compares a monthly item over its month and the year to date, pending named', () => {
    const line = makeBudgetLine({ id: 'l1', amount_cents: 150_00, frequency: 'monthly' })
    const spend = lineSpend(
      context([row({ spent_cents: 100_00 }), row({ status: 'pending', spent_cents: 20_00 })]),
      line,
    )
    expect(spend).toMatchObject({
      period: 'Nov 2026 · $120.00 of $150.00 (incl. $20.00 pending)',
      remaining: '$30.00 left',
      toDate: 'FY2027 to date · $120.00 of $705.21',
      toDateRemaining: '$585.21 under',
    })
  })

  it('names an overspend, and shows nothing for an item not yet started', () => {
    const line = makeBudgetLine({ id: 'l1', amount_cents: 50_00 })
    expect(lineSpend(context([row({ spent_cents: 62_00 })]), line)?.remaining).toBe('$12.00 over')
    expect(lineSpend(context([]), makeBudgetLine({ starts_on: '2026-12-01' }))).toBeNull()
  })

  it('waits for its window, and leaves out the year to date until it loads', () => {
    const line = makeBudgetLine({ id: 'l1' })
    const loading = { ...context([]), byPeriod: new Map() }
    expect(lineSpend(loading, line)).toBeNull()
    expect(groupSpendOf(loading, 'needs', 0, [line], [])).toBeNull()
    expect(notBudgetedSpend(loading)).toBeNull()
    const periods = budgetSpendPeriods('pay-cycle', fortnight, '2026-11-20')
    const fortnightOnly = {
      ...loading,
      byPeriod: new Map([[periodKey(periods.shown), targetSpend([])]]),
    }
    expect(lineSpend(fortnightOnly, line)).toMatchObject({ toDate: null, toDateRemaining: null })
  })

  it('prorates the plan viewing an earlier fortnight', () => {
    const line = makeBudgetLine({ id: 'l1', amount_cents: 14_00, starts_on: '2026-11-19' })
    expect(lineSpend(context([], false, '2027-01-05'), line)?.period).toBe(
      'That fortnight · $0.00 of $7.00',
    )
  })
})

describe('allowanceSpend and groupSpendOf', () => {
  const drawn = makeBudgetLine({
    id: 'd1',
    line_group: 'discretionary',
    allowance_member_id: 'm1',
  })
  const rows = [
    row({
      target_kind: 'allowance',
      budget_line_id: null,
      allowance_member_id: 'm1',
      spent_cents: 30_00,
    }),
    row({ budget_line_id: 'd1', spent_cents: 10_00 }),
    row({ budget_line_id: 'g1', spent_cents: 5_00 }),
    row({ target_kind: 'not_budgeted', budget_line_id: null, spent_cents: 45_10 }),
  ]

  it('counts what is drawn from an allowance toward it', () => {
    expect(allowanceSpend(context(rows), makeMemberAllowance(), [drawn])?.period).toBe(
      'This fortnight · $40.00 of $200.00',
    )
  })

  it('sums a group’s lines and, in Discretionary, every allowance', () => {
    const groceries = makeBudgetLine({ id: 'g1', line_group: 'discretionary' })
    expect(
      groupSpendOf(context(rows), 'discretionary', 300_00, [groceries, drawn], ['m1']),
    ).toEqual({
      spent: '$45.00 spent',
      remaining: '$255.00 left',
      leftCents: 255_00,
    })
    expect(notBudgetedSpend(context(rows))).toBe('$45.10 not budgeted')
    expect(groupSpendOf(context(rows), 'needs', 10_00, [groceries], ['m1'])?.spent).toBe(
      '$0.00 spent',
    )
    expect(
      viewedSubtotal('needs', fortnight, 'fortnightly', [groceries], [makeMemberAllowance()]),
    ).toBe(0)
  })

  it('prorates an earlier fortnight’s subtotal, allowances in full', () => {
    const line = makeBudgetLine({
      line_group: 'discretionary',
      amount_cents: 14_00,
      starts_on: '2026-11-19',
    })
    expect(
      viewedSubtotal(
        'discretionary',
        fortnight,
        'fortnightly',
        [line, drawn],
        [makeMemberAllowance()],
      ),
    ).toBe(207_00)
  })
})

describe('over a period cut short by a change of pay cycle', () => {
  const shown = { periodStart: '2026-11-15', periodEnd: '2026-11-21' }
  const cycle = {
    cadence: 'monthly' as const,
    turn: { periodStart: '2026-11-01', periodEnd: '2026-11-30' },
  }
  const periods = budgetSpendPeriods('pay-cycle', shown, '2026-11-20', cycle)
  const cut = {
    periods,
    byPeriod: new Map([[periodKey(shown), targetSpend([row({ spent_cents: 40_00 })])]]),
    isCurrent: true,
    today: '2026-11-20',
  }

  it('compares an item and its group with that share of the whole cycle’s plan', () => {
    const line = makeBudgetLine({ id: 'l1', amount_cents: 300_00, frequency: 'monthly' })
    expect(isCut(periods)).toBe(true)
    expect(lineSpend(cut, line)?.period).toBe('This pay month · $40.00 of $70.00')
    expect(groupSpendOf(cut, 'savings', 300_00, [line], [])).toEqual({
      spent: '$40.00 of $70.00 spent',
      remaining: '$30.00 left',
      leftCents: 30_00,
    })
  })

  it('leaves a whole period’s plan as it is', () => {
    expect(isCut(budgetSpendPeriods('pay-cycle', cycle.turn, '2026-11-20', cycle))).toBe(false)
  })
})

describe('over a calendar month', () => {
  const november = calendarMonth('2026-11-20', 0)
  const periods = budgetSpendPeriods('calendar-month', november, '2026-11-20')
  const spend = (spentCents: number) => ({
    periods,
    byPeriod: new Map(
      allPeriods(periods).map((period) => [
        periodKey(period),
        targetSpend([row({ spent_cents: spentCents })]),
      ]),
    ),
    isCurrent: true,
    today: '2026-11-20',
  })

  it('runs from the 1st to the last day, stepping whole months across years', () => {
    expect(november).toEqual({ periodStart: '2026-11-01', periodEnd: '2026-11-30' })
    expect(calendarMonth('2026-03-31', -1)).toEqual({
      periodStart: '2026-02-01',
      periodEnd: '2026-02-28',
    })
    expect(calendarMonth('2027-01-15', -1).periodStart).toBe('2026-12-01')
    expect(spendHeading('calendar month', true)).toBe('Spent this calendar month')
    expect(spendHeading('calendar month', false)).toBe('Spent that calendar month')
  })

  it('reads the month once, and compares a fortnight’s items over it', () => {
    expect(allPeriods(periods)).toHaveLength(4)
    expect(windowWithin('pay-cycle', 'calendar-month')).toBe('month')
    expect(windowWithin('pay-cycle', 'pay-cycle')).toBe('pay-cycle')
    expect(windowWithin('quarter', 'calendar-month')).toBe('quarter')
    expect(lineSpend(spend(60_00), makeBudgetLine({ id: 'l1', amount_cents: 60_00 }))?.period).toBe(
      'Nov 2026 · $60.00 of $130.00',
    )
  })

  it('totals an earlier month at monthly amounts, prorated by the days in the plan', () => {
    const line = makeBudgetLine({
      line_group: 'discretionary',
      amount_cents: 60_00,
      starts_on: '2026-11-16',
    })
    expect(
      viewedSubtotal('discretionary', november, 'monthly', [line], [makeMemberAllowance()]),
    ).toBe(65_00 + 433_33)
  })
})
