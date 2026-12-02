import { describe, expect, it } from 'vitest'
import { makeBudgetLine, makeMemberAllowance } from '../test/fixtures'
import {
  accruedCents,
  allowanceSpend,
  allPeriods,
  budgetSpendPeriods,
  groupSpendOf,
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
  const periods = budgetSpendPeriods(fortnight, today)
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
    expect(spendWindow('weekly', null)).toBe('fortnight')
    expect(spendWindow('monthly', null)).toBe('month')
    expect(spendWindow('quarterly', null)).toBe('quarter')
    expect(spendWindow('biannual', null)).toBe('year')
    expect(spendWindow('every_n_weeks', 3)).toBe('month')
    expect(spendWindow('every_n_weeks', 6)).toBe('quarter')
    expect(spendWindow('every_n_months', 2)).toBe('quarter')
    expect(spendWindow('every_n_months', 6)).toBe('year')
    expect(spendWindow('every_n_weeks', null)).toBe('fortnight')
    expect(spendWindow('every_n_weeks', 26)).toBe('year')
    expect(spendWindow('every_n_months', 1)).toBe('month')
    expect(spendWindow('fortnightly', null)).toBe('fortnight')
    expect(spendWindow('annual', null)).toBe('year')
  })

  it('expects a share of the annual amount per window', () => {
    const amounts = { fortnightlyCents: 50_00, annualCents: 1_200_00 }
    expect(plannedCents('quarter', amounts)).toBe(300_00)
    expect(plannedCents('year', amounts)).toBe(1_200_00)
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
    const periods = budgetSpendPeriods(fortnight, '2026-11-20')
    expect(periods.reference).toBe('2026-11-20')
    expect(periods.month).toEqual({ periodStart: '2026-11-01', periodEnd: '2026-11-30' })
    expect(periods.quarter).toEqual({ periodStart: '2026-10-01', periodEnd: '2026-12-31' })
    expect(periods.year).toEqual({ periodStart: '2026-07-01', periodEnd: '2027-06-30' })
    expect(periods.yearToDate).toEqual({ periodStart: '2026-07-01', periodEnd: '2026-11-20' })
    expect(windowLabel('quarter', periods, true)).toBe('Oct – Dec 2026')
    expect(windowLabel('year', periods, true)).toBe('FY2027')
  })

  it('holds an earlier fortnight’s last day', () => {
    expect(budgetSpendPeriods(fortnight, '2027-01-05').reference).toBe('2026-11-25')
    expect(spendHeading(false)).toBe('Spent that fortnight')
    expect(spendHeading(true)).toBe('Spent this fortnight')
    expect(periodLabel(fortnight)).toBe('12 Nov 2026 – 25 Nov 2026')
  })

  it('opens the financial year the July before a day in its second half', () => {
    const periods = budgetSpendPeriods(
      { periodStart: '2027-02-04', periodEnd: '2027-02-17' },
      '2027-02-10',
    )
    expect(periods.year.periodStart).toBe('2026-07-01')
    expect(windowLabel('fortnight', periods, false)).toBe('That fortnight')
  })
})

describe('accruedCents and prorated', () => {
  const periods = budgetSpendPeriods(fortnight, '2026-11-20')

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
    const periods = budgetSpendPeriods(fortnight, '2026-11-20')
    const fortnightOnly = {
      ...loading,
      byPeriod: new Map([[periodKey(periods.fortnight), targetSpend([])]]),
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
    expect(viewedSubtotal('needs', fortnight, [groceries], [makeMemberAllowance()])).toBe(0)
  })

  it('prorates an earlier fortnight’s subtotal, allowances in full', () => {
    const line = makeBudgetLine({
      line_group: 'discretionary',
      amount_cents: 14_00,
      starts_on: '2026-11-19',
    })
    expect(viewedSubtotal('discretionary', fortnight, [line, drawn], [makeMemberAllowance()])).toBe(
      207_00,
    )
  })
})
