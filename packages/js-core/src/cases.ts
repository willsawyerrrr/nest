/**
 * The parity cases the bridge is held to. Each is an entry point, its JSON
 * input, and (written to the shared fixture file by the test) the output the
 * TypeScript engines produce. Swift's `Engine` runs the same inputs through the
 * bundle and must return the same output.
 */

import {
  summaryParityCases,
  taxParityCases,
  type SummaryParityCase,
  type TaxParityCase,
} from '../../household/src/goldenCases.ts'
import type { BreakdownItemInput, BreakdownsInput } from './breakdowns.ts'
import type { CashFlowInput } from './cashFlow.ts'
import type { EquityInput } from './equity.ts'
import type { EstimateInput } from './estimate.ts'
import type { GoalQueueInput } from './index.ts'

export type ParityEntry =
  | 'estimateTax'
  | 'summariseHousehold'
  | 'cashFlow'
  | 'projectGoalQueue'
  | 'summariseBreakdowns'
  | 'summariseEquity'
  | 'budgetOverview'
  | 'payCyclePeriod'
  | 'nextPay'
  | 'payCycleOffer'

export interface ParityCase {
  name: string
  entry: ParityEntry
  input: unknown
}

const FINANCIAL_YEARS = { FY2026: 2026, FY2027: 2027 } as const

/** The bridge input for a household golden tax case. */
function taxInput(parityCase: TaxParityCase): EstimateInput {
  return {
    financialYear: FINANCIAL_YEARS[parityCase.config],
    inflows: parityCase.inflows,
    taxProfiles: parityCase.profiles,
    ...(parityCase.contributions && { contributions: parityCase.contributions }),
    ...(parityCase.helpDebts && { helpDebts: parityCase.helpDebts }),
    ...(parityCase.deductions && { deductions: parityCase.deductions }),
    ...(parityCase.paygWithheld && { paygWithheld: parityCase.paygWithheld }),
    ...(parityCase.members && { members: parityCase.members }),
    ...(parityCase.interestGoals && { interestGoals: parityCase.interestGoals }),
    ...(parityCase.interestSavers && { interestSavers: parityCase.interestSavers }),
  }
}

const salary = {
  member_id: 'm1',
  taxable: true,
  attracts_super: true,
  type: 'salary',
  schedule: 'annual',
  interval_count: null,
  amount_cents: 150_000_00,
  hourly_rate_cents: null,
  hours_per_period: null,
  starts_on: null,
  ends_on: null,
  paid_on: null,
  one_off_tax_treatment: null,
  years_of_service: null,
  is_joint: false,
  member_split_percent: null,
}

/**
 * Trades whose unit price and quantity multiply past 2^53 (`1000 units × 40e9
 * microdollars` is 4e19 in micro-units), so only the engine's `BigInt`
 * arithmetic keeps the cents exact. The sale's gain joins assessable income.
 */
const microdollarTradeCase: EstimateInput = {
  financialYear: 2027,
  inflows: [salary],
  taxProfiles: [{ member_id: 'm1', residency: 'resident', has_private_hospital_cover: false }],
  members: [{ id: 'm1', date_of_birth: null }],
  trades: [
    {
      member_id: 'm1',
      ticker: 'BIG',
      side: 'buy',
      traded_on: '2025-01-10',
      units: 1000.123457,
      price_per_unit_microdollars: 40_000_000_001,
      fee_cents: 995,
    },
    {
      member_id: 'm1',
      ticker: 'BIG',
      side: 'sell',
      traded_on: '2026-09-02',
      units: 1000.123457,
      price_per_unit_microdollars: 50_000_000_007,
      fee_cents: 995,
    },
  ],
}

const NOW = '2026-12-01T00:00:00Z'

/** A salary and rent money against two lines and a Temporary one, on amounts that round per period. */
const cashFlowCase: CashFlowInput = {
  bundle: {
    inflows: [
      { ...salary, id: 'i1', name: 'Salary' },
      {
        ...salary,
        id: 'i2',
        name: 'Rent',
        type: 'other',
        taxable: false,
        schedule: 'monthly',
        amount_cents: 1_000_00,
      },
    ],
    taxProfiles: [{ member_id: 'm1', residency: 'resident', has_private_hospital_cover: false }],
    contributions: [],
    helpDebts: [],
    deductions: [],
    members: [{ id: 'm1', name: 'Ada', date_of_birth: null }],
    budgetLines: [
      {
        name: 'Phone',
        line_group: 'needs',
        amount_cents: 45_00,
        frequency: 'monthly',
        interval_count: null,
      },
      {
        name: 'Groceries',
        line_group: 'needs',
        amount_cents: 101_01,
        frequency: 'weekly',
        interval_count: null,
      },
      {
        name: 'Trip',
        line_group: 'temporary',
        amount_cents: 33_33,
        frequency: 'fortnightly',
        interval_count: null,
        retired_on: '2027-07-01',
      },
    ],
    memberAllowances: [],
    savingsGoals: [],
    savers: [],
    timeZone: 'Australia/Sydney',
  },
  now: NOW,
}

const goalQueueCases: GoalQueueInput[] = [
  {
    active: [
      {
        goal: { targetAmountCents: 5_000_00, currentBalanceCents: 1_000_00 },
        fortnightlyContributionCents: 200_00,
      },
      {
        goal: {
          targetAmountCents: 20_000_00,
          currentBalanceCents: 4_000_00,
          targetDate: '2028-06-30',
          annualInterestBps: 450,
        },
        fortnightlyContributionCents: 350_00,
      },
    ],
    queued: [
      {
        goal: { targetAmountCents: 8_000_00, currentBalanceCents: 0, targetDate: '2030-01-01' },
        plannedContributionCents: 250_00,
      },
      { goal: { targetAmountCents: 3_000_00, currentBalanceCents: 3_000_00 } },
      {
        goal: { targetAmountCents: 12_000_00, currentBalanceCents: 500_00, annualInterestBps: 300 },
      },
    ],
    now: NOW,
  },
  {
    active: [],
    queued: [{ goal: { targetAmountCents: 1_000_00, currentBalanceCents: 0 } }],
    now: NOW,
  },
  {
    active: [
      {
        goal: {
          targetAmountCents: 539_01,
          currentBalanceCents: 134_76,
          targetDate: '2027-01-12',
          instalmentsEndOn: '2027-01-12',
        },
        fortnightlyContributionCents: 134_75,
      },
      {
        goal: { targetAmountCents: 900_00, currentBalanceCents: 300_00, instalmentsEndOn: null },
        fortnightlyContributionCents: 0,
      },
    ],
    queued: [{ goal: { targetAmountCents: 1_000_00, currentBalanceCents: 0 } }],
    now: NOW,
  },
]

const summaryInput = (parityCase: SummaryParityCase) => ({
  bundle: parityCase.bundle,
  now: parityCase.nowIso,
})

const breakdownItem = (
  id: string,
  breakdown_id: string,
  amount_cents: number,
  frequency: BreakdownItemInput['frequency'],
  interval_count: number | null = null,
): BreakdownItemInput => ({ id, breakdown_id, amount_cents, frequency, interval_count })

/** Every frequency kind, including the interval ones that round, across two breakdowns and an empty one. */
const breakdownRollupCase: BreakdownsInput = {
  breakdownIds: ['b1', 'b2', 'b3'],
  items: [
    breakdownItem('i1', 'b1', 300_00, 'monthly'),
    breakdownItem('i2', 'b1', 400_00, 'quarterly'),
    breakdownItem('i3', 'b1', 25_00, 'weekly'),
    breakdownItem('i4', 'b2', 1_000_00, 'annual'),
    breakdownItem('i5', 'b2', 333_33, 'every_n_weeks', 3),
    breakdownItem('i6', 'b2', 777_77, 'every_n_months', 5),
    breakdownItem('i7', 'b2', 1_00, 'every_n_weeks'),
    breakdownItem('i8', 'b2', 90_00, 'biannual'),
    breakdownItem('i9', 'b2', 40_00, 'fortnightly'),
  ],
}

/** An option grant part-exercised and part-sold, a share grant, and one before its cliff. */
const equityCase: EquityInput = {
  grants: [
    {
      id: 'g1',
      instrument_type: 'option',
      quantity: 10_000,
      grant_date: '2024-03-15',
      cliff_months: 12,
      vesting_period_months: 48,
      vesting_frequency: 'monthly',
      strike_price_cents: 50,
      price_per_share_cents: 250,
    },
    {
      id: 'g2',
      instrument_type: 'share',
      quantity: 4_000,
      grant_date: '2025-01-01',
      cliff_months: 6,
      vesting_period_months: 24,
      vesting_frequency: 'quarterly',
      strike_price_cents: null,
      price_per_share_cents: 400,
    },
    {
      id: 'g3',
      instrument_type: 'option',
      quantity: 1_000,
      grant_date: '2026-10-01',
      cliff_months: 12,
      vesting_period_months: 48,
      vesting_frequency: 'annual',
      strike_price_cents: 100,
      price_per_share_cents: 300,
    },
  ],
  exercises: [
    { grant_id: 'g1', quantity: 2_000 },
    { grant_id: 'g1', quantity: 1_000 },
  ],
  sales: [
    { grant_id: 'g1', quantity: 500 },
    { grant_id: 'g2', quantity: 300 },
  ],
  now: '2026-11-11T12:00:00Z',
}

const budgetOverviewCase = {
  lines: [
    { group: 'needs', amountCents: 1_000_00, frequency: 'monthly' },
    { group: 'discretionary', amountCents: 50_00, frequency: 'fortnightly' },
    {
      group: 'discretionary',
      amountCents: 80_00,
      frequency: 'fortnightly',
      allowanceMemberId: 'ada',
    },
    { group: 'savings', amountCents: 300_00, frequency: 'every_n_weeks', interval: 3 },
    { group: 'investments', amountCents: 1_200_00, frequency: 'annual' },
    { group: 'temporary', amountCents: 80_00, frequency: 'monthly', retiredOn: '2027-04-01' },
    { group: 'temporary', amountCents: 25_00, frequency: 'fortnightly', retiredOn: '2026-12-01' },
  ],
  allowances: [{ memberId: 'ada', amountCents: 200_00, frequency: 'fortnightly' }],
  today: '2026-12-01',
}

/** A salary with a confirmed payday, a later one, a one-off and a bonus: only the earliest salary payday anchors. */
const payCycleInflows = [
  { type: 'salary', paid_on: null, pay_anchor_date: '2026-07-09' },
  { type: 'wage', paid_on: null, pay_anchor_date: '2026-07-16' },
  { type: 'salary', paid_on: '2026-07-02', pay_anchor_date: '2026-07-02' },
  { type: 'bonus', paid_on: null, pay_anchor_date: '2026-07-01' },
]

/** A household that has never changed its fortnightly cycle or given it a payday. */
const fortnightlyCycle = [{ valid_from: '1970-01-01', cadence: 'fortnightly', payday_anchor: null }]

const fortnightlyCases = [
  {
    name: 'the current fortnight from a payday',
    inflows: payCycleInflows,
    today: '2026-11-23',
    offset: 0,
  },
  { name: 'two fortnights back', inflows: payCycleInflows, today: '2026-11-23', offset: -2 },
  { name: 'no confirmed payday', inflows: [], today: '2026-11-23', offset: 0 },
]

/** Fortnightly until a monthly cycle paid on the 31st takes over on 8 January 2027. */
const payCycles = [
  { valid_from: '1970-01-01', cadence: 'fortnightly', payday_anchor: null },
  { valid_from: '2027-01-08', cadence: 'monthly', payday_anchor: '2027-01-31' },
]

const payCyclePeriodCases = [
  { name: 'the fortnight cut short by a change', today: '2027-01-07', offset: 0 },
  { name: 'the month a change opens part way', today: '2027-01-08', offset: 0 },
  { name: 'back across a change', today: '2027-01-08', offset: -2 },
  { name: 'a payday past the end of February', today: '2027-01-31', offset: 1 },
]

const monthlySalary = {
  type: 'salary',
  paid_on: null,
  schedule: 'annual',
  interval_count: null,
  pay_schedule: 'monthly',
  pay_interval_count: null,
}

export const parityCases: ParityCase[] = [
  ...taxParityCases.map((parityCase) => ({
    name: `tax estimate: ${parityCase.label}`,
    entry: 'estimateTax' as const,
    input: taxInput(parityCase),
  })),
  {
    name: 'tax estimate: microdollar trades past 2^53',
    entry: 'estimateTax',
    input: microdollarTradeCase,
  },
  ...summaryParityCases.map((parityCase) => ({
    name: `fortnightly buffer: ${parityCase.label}`,
    entry: 'summariseHousehold' as const,
    input: summaryInput(parityCase),
  })),
  ...(['weekly', 'fortnightly', 'monthly'] as const).map((period) => ({
    name: `cash flow: ${period}`,
    entry: 'cashFlow' as const,
    input: { ...cashFlowCase, period },
  })),
  ...goalQueueCases.map((input, index) => ({
    name: `goal queue: case ${index + 1}`,
    entry: 'projectGoalQueue' as const,
    input,
  })),
  {
    name: 'breakdown roll-up: every frequency',
    entry: 'summariseBreakdowns',
    input: breakdownRollupCase,
  },
  {
    name: 'equity: options, shares and an unvested grant',
    entry: 'summariseEquity',
    input: equityCase,
  },
  { name: 'budget overview: allowance draw', entry: 'budgetOverview', input: budgetOverviewCase },
  ...fortnightlyCases.map(({ name, ...input }) => ({
    name: `pay cycle period: ${name}`,
    entry: 'payCyclePeriod' as const,
    input: { cycles: fortnightlyCycle, ...input },
  })),
  ...payCyclePeriodCases.map(({ name, ...input }) => ({
    name: `pay cycle period: ${name}`,
    entry: 'payCyclePeriod' as const,
    input: { cycles: payCycles, inflows: payCycleInflows, ...input },
  })),
  ...['2027-01-07', '2027-01-31'].map((today) => ({
    name: `next pay: from ${today}`,
    entry: 'nextPay' as const,
    input: { cycles: payCycles, inflows: payCycleInflows, today },
  })),
  {
    name: 'next pay: no confirmed payday',
    entry: 'nextPay',
    input: { cycles: [], inflows: [], today: '2027-01-07' },
  },
  {
    name: 'pay cycle offer: a monthly salary on a fortnightly cycle',
    entry: 'payCycleOffer',
    input: { inflow: monthlySalary, cadence: 'fortnightly' },
  },
  {
    name: 'pay cycle offer: a monthly salary on a monthly cycle',
    entry: 'payCycleOffer',
    input: { inflow: monthlySalary, cadence: 'monthly' },
  },
]
