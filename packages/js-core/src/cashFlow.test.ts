import { describe, expect, it } from 'vitest'
import { parityCases } from './cases.ts'
import { cashFlowLines, cashFlowOf, type CashFlowBundle, type CashFlowInput } from './cashFlow.ts'
import { summariseHousehold } from './index.ts'

const line = { line_group: 'needs', amount_cents: 300_00, frequency: 'fortnightly' }
const bundle: CashFlowBundle = {
  inflows: [],
  taxProfiles: [],
  contributions: [],
  helpDebts: [],
  deductions: [],
  members: [],
  budgetLines: [
    { ...line, name: 'Gym', interval_count: null, starts_on: '2026-12-01' },
    {
      ...line,
      name: 'Rent',
      interval_count: null,
      starts_on: '2026-01-01',
      retired_on: '2026-12-01',
    },
  ],
  memberAllowances: [],
  temporaryItems: [],
  savingsGoals: [],
  savers: [],
  timeZone: 'Australia/Brisbane',
}

describe('cashFlowLines', () => {
  it("draws a Brisbane household's lines active on Brisbane's own day", () => {
    const names = (now: string) =>
      cashFlowLines(bundle, new Date(now)).map((cashFlowLine) => cashFlowLine.name)
    // 12:30am on 1 December in Brisbane.
    expect(names('2026-11-30T14:30:00Z')).toEqual(['Gym'])
    // 11:30pm on 30 November in Brisbane, already 1 December in Sydney.
    expect(names('2026-11-30T13:30:00Z')).toEqual(['Rent'])
  })
})

describe('cashFlowOf', () => {
  const input = parityCases.find((parityCase) => parityCase.name === 'cash flow: monthly')!
    .input as CashFlowInput
  const summary = summariseHousehold(input)

  it.each([
    ['weekly', summary.available.weeklyCents, summary.afterSaving.weeklyCents],
    ['fortnightly', summary.available.fortnightlyCents, summary.afterSaving.fortnightlyCents],
    ['monthly', summary.available.monthlyCents, summary.afterSaving.monthlyCents],
  ] as const)('reconciles to the %s ledger', (period, available, buffer) => {
    const { nodes } = cashFlowOf({ ...input, period }).gross.drilled
    const value = (name: string) => nodes.find((node) => node.name === name)?.valueCents
    expect(value('Available')).toBe(available)
    expect(value('Buffer')).toBe(buffer)
  })

  it('names a monthly line and inflow at what they are entered as', () => {
    const { nodes } = cashFlowOf(input).takeHome.drilled
    const value = (name: string) => nodes.find((node) => node.name === name)?.valueCents
    expect(value('Phone')).toBe(45_00)
    expect(value('Rent')).toBe(1_000_00)
  })

  it('reads fortnightly when no period is given', () => {
    const { period: _period, ...rest } = input
    expect(cashFlowOf(rest)).toEqual(cashFlowOf({ ...input, period: 'fortnightly' }))
  })
})
