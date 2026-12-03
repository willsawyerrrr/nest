/**
 * Golden parity fixtures: fixed row sets run through both this package (by the
 * vitest `parity.test.ts`) and its vendored copy (by the deno
 * `householdBuffer_parity_test.ts`), each asserting the frozen `expected`
 * result. A divergence between the two implementations, or a drift in either,
 * then fails a test rather than resting on a code review noticing.
 *
 * `expected` for a tax case is a compact projection of the estimate (the scalar
 * cents figures and a per-member slice), not the whole `HouseholdTaxEstimate`,
 * which carries the engine input back for what-ifs. A summary case freezes the
 * whole `BudgetSummary`, which is entirely scalar.
 */

import type { BudgetSummary } from '@nest/plan'
import { FY2026_CONFIG, FY2027_CONFIG, type HouseholdTaxEstimate } from '@nest/tax'
import type {
  BudgetSummaryBundle,
  DeductionRow,
  HelpDebtRow,
  InflowRow,
  InterestGoalRow,
  MemberRow,
  SaverRow,
  SuperContributionRow,
  TaxProfileRow,
} from './rows.ts'
import { summariseHouseholdFromRows } from './summary.ts'
import { estimateHouseholdTaxFromRows, projectedInterestIncomeInputs } from './tax.ts'

const CONFIGS = { FY2026: FY2026_CONFIG, FY2027: FY2027_CONFIG }

/** The frozen slice of a household tax estimate a parity case asserts. */
export interface EstimateProjection {
  annualGrossCents: number
  annualTaxCents: number
  annualAfterTaxCents: number
  annualConcessionalContributionsCents: number
  annualNetConcessionalSuperCents: number
  annualDeductionsCents: number
  annualOneOffGrossCents: number
  annualOneOffAfterTaxCents: number
  fortnightlyGrossCents: number
  fortnightlyTaxCents: number
  fortnightlyAfterTaxCents: number
  members: {
    memberId: string
    annualGrossCents: number
    annualTaxCents: number
    annualAfterTaxCents: number
    helpRepaymentCents: number
    balanceCents: number
    medicareLevyCents: number
    oneOffOffsetCents: number
  }[]
}

/** Projects a full estimate onto the frozen slice a parity case asserts. */
export function projectEstimate(estimate: HouseholdTaxEstimate): EstimateProjection {
  return {
    annualGrossCents: estimate.annualGrossCents,
    annualTaxCents: estimate.annualTaxCents,
    annualAfterTaxCents: estimate.annualAfterTaxCents,
    annualConcessionalContributionsCents: estimate.annualConcessionalContributionsCents,
    annualNetConcessionalSuperCents: estimate.annualNetConcessionalSuperCents,
    annualDeductionsCents: estimate.annualDeductionsCents,
    annualOneOffGrossCents: estimate.annualOneOffGrossCents,
    annualOneOffAfterTaxCents: estimate.annualOneOffAfterTaxCents,
    fortnightlyGrossCents: estimate.fortnightlyGrossCents,
    fortnightlyTaxCents: estimate.fortnightlyTaxCents,
    fortnightlyAfterTaxCents: estimate.fortnightlyAfterTaxCents,
    members: estimate.members.map((member) => ({
      memberId: member.memberId,
      annualGrossCents: member.annualGrossCents,
      annualTaxCents: member.annualTaxCents,
      annualAfterTaxCents: member.annualAfterTaxCents,
      helpRepaymentCents: member.breakdown.helpRepaymentCents,
      balanceCents: member.breakdown.balanceCents,
      medicareLevyCents: member.breakdown.medicareLevyCents,
      oneOffOffsetCents: member.breakdown.oneOffOffsetCents,
    })),
  }
}

/** One tax parity case: positional inputs to `estimateHouseholdTaxFromRows` and the frozen projection. */
export interface TaxParityCase {
  label: string
  config: keyof typeof CONFIGS
  inflows: InflowRow[]
  profiles: TaxProfileRow[]
  contributions?: SuperContributionRow[]
  helpDebts?: HelpDebtRow[]
  deductions?: DeductionRow[]
  paygWithheld?: [string, number][]
  members?: MemberRow[]
  /** Projected-interest inputs, built through `projectedInterestIncomeInputs` before the estimate runs. */
  interestGoals?: InterestGoalRow[]
  interestSavers?: SaverRow[]
  expected: EstimateProjection
}

/** Runs a tax parity case through whichever `estimateHouseholdTaxFromRows` is in scope. */
export function runTaxCase(parityCase: TaxParityCase): EstimateProjection {
  const members = parityCase.members ?? []
  const extraIncomes = projectedInterestIncomeInputs(
    parityCase.interestGoals ?? [],
    parityCase.interestSavers ?? [],
    members,
  )
  return projectEstimate(
    estimateHouseholdTaxFromRows(
      parityCase.inflows,
      parityCase.profiles,
      parityCase.contributions ?? [],
      parityCase.helpDebts ?? [],
      parityCase.deductions ?? [],
      CONFIGS[parityCase.config],
      parityCase.paygWithheld ? new Map(parityCase.paygWithheld) : undefined,
      members,
      extraIncomes,
    ),
  )
}

/** One summary parity case: a bundle, the date it is read at, and the frozen `BudgetSummary`. */
export interface SummaryParityCase {
  label: string
  nowIso: string
  bundle: BudgetSummaryBundle
  expected: BudgetSummary
}

/** Runs a summary parity case through whichever `summariseHouseholdFromRows` is in scope. */
export function runSummaryCase(parityCase: SummaryParityCase): BudgetSummary {
  return summariseHouseholdFromRows(parityCase.bundle, new Date(parityCase.nowIso))
}

function inflow(overrides: Partial<InflowRow> = {}): InflowRow {
  return {
    member_id: 'm1',
    taxable: true,
    attracts_super: true,
    type: 'salary',
    schedule: 'annual',
    interval_count: null,
    amount_cents: 120_000_00,
    hourly_rate_cents: null,
    hours_per_period: null,
    starts_on: null,
    ends_on: null,
    paid_on: null,
    one_off_tax_treatment: null,
    years_of_service: null,
    is_joint: false,
    member_split_percent: null,
    ...overrides,
  }
}

const resident = (member_id: string): TaxProfileRow => ({
  member_id,
  residency: 'resident',
  has_private_hospital_cover: false,
})

const PROFILES_TWO = [resident('m1'), resident('m2')]
const MEMBERS_TWO: MemberRow[] = [
  { id: 'm1', date_of_birth: null },
  { id: 'm2', date_of_birth: null },
]

export const taxParityCases: TaxParityCase[] = [
  {
    label: 'a plain resident salary',
    config: 'FY2027',
    inflows: [inflow({ amount_cents: 120_000_00 })],
    profiles: [resident('m1')],
    members: [{ id: 'm1', date_of_birth: null }],
    expected: {
      annualGrossCents: 120_000_00,
      annualTaxCents: 30_120_00,
      annualAfterTaxCents: 89_880_00,
      annualConcessionalContributionsCents: 0,
      annualNetConcessionalSuperCents: 0,
      annualDeductionsCents: 0,
      annualOneOffGrossCents: 0,
      annualOneOffAfterTaxCents: 0,
      fortnightlyGrossCents: 4_615_38,
      fortnightlyTaxCents: 1_158_46,
      fortnightlyAfterTaxCents: 3_456_92,
      members: [
        {
          memberId: 'm1',
          annualGrossCents: 120_000_00,
          annualTaxCents: 30_120_00,
          annualAfterTaxCents: 89_880_00,
          helpRepaymentCents: 0,
          balanceCents: 30_120_00,
          medicareLevyCents: 2_400_00,
          oneOffOffsetCents: 0,
        },
      ],
    },
  },
  {
    label: 'the same salary on the FY2026 config',
    config: 'FY2026',
    inflows: [inflow({ amount_cents: 120_000_00 })],
    profiles: [resident('m1')],
    members: [{ id: 'm1', date_of_birth: null }],
    expected: {
      annualGrossCents: 120_000_00,
      annualTaxCents: 30_688_00,
      annualAfterTaxCents: 89_312_00,
      annualConcessionalContributionsCents: 0,
      annualNetConcessionalSuperCents: 0,
      annualDeductionsCents: 0,
      annualOneOffGrossCents: 0,
      annualOneOffAfterTaxCents: 0,
      fortnightlyGrossCents: 4_615_38,
      fortnightlyTaxCents: 1_180_31,
      fortnightlyAfterTaxCents: 3_435_08,
      members: [
        {
          memberId: 'm1',
          annualGrossCents: 120_000_00,
          annualTaxCents: 30_688_00,
          annualAfterTaxCents: 89_312_00,
          helpRepaymentCents: 0,
          balanceCents: 30_688_00,
          medicareLevyCents: 2_400_00,
          oneOffOffsetCents: 0,
        },
      ],
    },
  },
  {
    label: 'a joint other inflow split 50/50 across two members',
    config: 'FY2027',
    inflows: [
      inflow({ member_id: 'm1', amount_cents: 90_000_00 }),
      inflow({ member_id: 'm2', amount_cents: 90_000_00 }),
      inflow({
        member_id: 'm1',
        type: 'other',
        amount_cents: 20_000_00,
        is_joint: true,
        member_split_percent: 50,
      }),
    ],
    profiles: PROFILES_TWO,
    members: MEMBERS_TWO,
    expected: {
      annualGrossCents: 200_000_00,
      annualTaxCents: 45_040_00,
      annualAfterTaxCents: 154_960_00,
      annualConcessionalContributionsCents: 0,
      annualNetConcessionalSuperCents: 0,
      annualDeductionsCents: 0,
      annualOneOffGrossCents: 0,
      annualOneOffAfterTaxCents: 0,
      fortnightlyGrossCents: 7_692_30,
      fortnightlyTaxCents: 1_732_30,
      fortnightlyAfterTaxCents: 5_960_00,
      members: [
        {
          memberId: 'm1',
          annualGrossCents: 100_000_00,
          annualTaxCents: 22_520_00,
          annualAfterTaxCents: 77_480_00,
          helpRepaymentCents: 0,
          balanceCents: 22_520_00,
          medicareLevyCents: 2_000_00,
          oneOffOffsetCents: 0,
        },
        {
          memberId: 'm2',
          annualGrossCents: 100_000_00,
          annualTaxCents: 22_520_00,
          annualAfterTaxCents: 77_480_00,
          helpRepaymentCents: 0,
          balanceCents: 22_520_00,
          medicareLevyCents: 2_000_00,
          oneOffOffsetCents: 0,
        },
      ],
    },
  },
  {
    label: 'a genuine redundancy one-off beside a top-bracket salary',
    config: 'FY2027',
    inflows: [
      inflow({ amount_cents: 200_000_00 }),
      inflow({
        type: 'other',
        schedule: null,
        amount_cents: 120_000_00,
        paid_on: '2027-02-01',
        one_off_tax_treatment: 'genuine_redundancy',
        years_of_service: 4,
        attracts_super: false,
      }),
    ],
    profiles: [resident('m1')],
    members: [{ id: 'm1', date_of_birth: '1968-01-01' }],
    expected: {
      annualGrossCents: 320_000_00,
      annualTaxCents: 89_401_33,
      annualAfterTaxCents: 230_598_67,
      annualConcessionalContributionsCents: 0,
      annualNetConcessionalSuperCents: 0,
      annualDeductionsCents: 0,
      annualOneOffGrossCents: 120_000_00,
      annualOneOffAfterTaxCents: 94_656_64,
      fortnightlyGrossCents: 7_692_31,
      fortnightlyTaxCents: 2_463_77,
      fortnightlyAfterTaxCents: 5_228_54,
      members: [
        {
          memberId: 'm1',
          annualGrossCents: 320_000_00,
          annualTaxCents: 89_401_33,
          annualAfterTaxCents: 230_598_67,
          helpRepaymentCents: 0,
          balanceCents: 89_401_33,
          medicareLevyCents: 5_583_96,
          oneOffOffsetCents: 11_879_70,
        },
      ],
    },
  },
  {
    label: 'a HELP balance for a member with no tax profile',
    config: 'FY2027',
    inflows: [inflow({ amount_cents: 100_000_00 })],
    profiles: [],
    helpDebts: [{ member_id: 'm1', balance_cents: 30_000_00 }],
    members: [{ id: 'm1', date_of_birth: null }],
    expected: {
      annualGrossCents: 100_000_00,
      annualTaxCents: 27_090_80,
      annualAfterTaxCents: 72_909_20,
      annualConcessionalContributionsCents: 0,
      annualNetConcessionalSuperCents: 0,
      annualDeductionsCents: 0,
      annualOneOffGrossCents: 0,
      annualOneOffAfterTaxCents: 0,
      fortnightlyGrossCents: 3_846_15,
      fortnightlyTaxCents: 1_041_95,
      fortnightlyAfterTaxCents: 2_804_20,
      members: [
        {
          memberId: 'm1',
          annualGrossCents: 100_000_00,
          annualTaxCents: 27_090_80,
          annualAfterTaxCents: 72_909_20,
          helpRepaymentCents: 4_570_80,
          balanceCents: 27_090_80,
          medicareLevyCents: 2_000_00,
          oneOffOffsetCents: 0,
        },
      ],
    },
  },
  {
    label: 'deductions and a percent-mode salary sacrifice with PAYG withheld',
    config: 'FY2027',
    inflows: [inflow({ amount_cents: 130_000_00 })],
    profiles: [resident('m1')],
    contributions: [
      {
        member_id: 'm1',
        kind: 'salary_sacrifice',
        mode: 'percent',
        amount_cents: null,
        percent_bp: 800,
        frequency: 'annual',
        interval_count: null,
      },
    ],
    deductions: [{ member_id: 'm1', amount_cents: 3_500_00 }],
    paygWithheld: [['m1', 30_000_00]],
    members: [{ id: 'm1', date_of_birth: null }],
    expected: {
      annualGrossCents: 130_000_00,
      annualTaxCents: 29_253_25,
      annualAfterTaxCents: 90_346_75,
      annualConcessionalContributionsCents: 10_400_00,
      annualNetConcessionalSuperCents: 8_840_00,
      annualDeductionsCents: 3_500_00,
      annualOneOffGrossCents: 0,
      annualOneOffAfterTaxCents: 0,
      fortnightlyGrossCents: 5_000_00,
      fortnightlyTaxCents: 1_125_13,
      fortnightlyAfterTaxCents: 3_474_88,
      members: [
        {
          memberId: 'm1',
          annualGrossCents: 130_000_00,
          annualTaxCents: 29_253_25,
          annualAfterTaxCents: 90_346_75,
          helpRepaymentCents: 0,
          balanceCents: -746_75,
          medicareLevyCents: 2_322_00,
          oneOffOffsetCents: 0,
        },
      ],
    },
  },
  {
    label: 'projected savings interest threaded in as other income',
    config: 'FY2027',
    inflows: [inflow({ amount_cents: 120_000_00 })],
    profiles: [resident('m1')],
    members: [{ id: 'm1', date_of_birth: null }],
    interestGoals: [
      { annual_interest_bps: 450, linked_account_id: 'a1', current_balance_cents: 0 },
    ],
    interestSavers: [{ id: 'a1', owner_member_id: 'm1', balance_cents: 80_000_00 }],
    expected: {
      annualGrossCents: 123_600_00,
      annualTaxCents: 31_617_00,
      annualAfterTaxCents: 91_983_00,
      annualConcessionalContributionsCents: 0,
      annualNetConcessionalSuperCents: 0,
      annualDeductionsCents: 0,
      annualOneOffGrossCents: 0,
      annualOneOffAfterTaxCents: 0,
      fortnightlyGrossCents: 4_753_85,
      fortnightlyTaxCents: 1_216_04,
      fortnightlyAfterTaxCents: 3_537_81,
      members: [
        {
          memberId: 'm1',
          annualGrossCents: 123_600_00,
          annualTaxCents: 31_617_00,
          annualAfterTaxCents: 91_983_00,
          helpRepaymentCents: 0,
          balanceCents: 31_617_00,
          medicareLevyCents: 2_472_00,
          oneOffOffsetCents: 0,
        },
      ],
    },
  },
]

function bundle(overrides: Partial<BudgetSummaryBundle> = {}): BudgetSummaryBundle {
  return {
    inflows: [inflow()],
    taxProfiles: [resident('m1')],
    contributions: [],
    helpDebts: [],
    deductions: [],
    members: [{ id: 'm1', date_of_birth: null }],
    budgetLines: [],
    memberAllowances: [],
    temporaryItems: [],
    savingsGoals: [],
    savers: [],
    timeZone: 'Australia/Sydney',
    ...overrides,
  }
}

const needsLine = {
  line_group: 'needs',
  amount_cents: 2_000_00,
  frequency: 'fortnightly',
  interval_count: null,
}
const discretionaryLine = {
  line_group: 'discretionary',
  amount_cents: 0,
  frequency: 'fortnightly',
  interval_count: null,
}
const savingsLine = {
  line_group: 'savings',
  amount_cents: 400_00,
  frequency: 'fortnightly',
  interval_count: null,
}

export const summaryParityCases: SummaryParityCase[] = [
  {
    label: 'an always-on salary, no plan',
    nowIso: '2026-12-01T00:00:00Z',
    bundle: bundle(),
    expected: {
      oneOffCents: 0,
      available: {
        fortnightlyCents: 3_456_92,
        annualCents: 89_880_00,
      },
      groups: {
        needs: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
        wants: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
        discretionary: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
        temporary: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
        savings: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
        investments: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
      },
      allowances: [],
      outgoings: {
        fortnightlyCents: 0,
        annualCents: 0,
      },
      savingsBlock: {
        fortnightlyCents: 0,
        annualCents: 0,
      },
      afterOutgoing: {
        fortnightlyCents: 3_456_92,
        annualCents: 89_880_00,
      },
      afterSaving: {
        fortnightlyCents: 3_456_92,
        annualCents: 89_880_00,
      },
      tax: {
        fortnightlyCents: 1_158_46,
        annualCents: 30_120_00,
      },
      salarySacrifice: {
        fortnightlyCents: 0,
        annualCents: 0,
      },
    },
  },
  {
    label: 'a salary with needs and savings lines',
    nowIso: '2026-12-01T00:00:00Z',
    bundle: bundle({ budgetLines: [needsLine, savingsLine] }),
    expected: {
      oneOffCents: 0,
      available: {
        fortnightlyCents: 3_456_92,
        annualCents: 89_880_00,
      },
      groups: {
        needs: {
          fortnightlyCents: 2_000_00,
          annualCents: 52_000_00,
          portion: 0.5785496916330144,
        },
        wants: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
        discretionary: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
        temporary: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
        savings: {
          fortnightlyCents: 400_00,
          annualCents: 10_400_00,
          portion: 0.11570993832660287,
        },
        investments: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
      },
      allowances: [],
      outgoings: {
        fortnightlyCents: 2_000_00,
        annualCents: 52_000_00,
      },
      savingsBlock: {
        fortnightlyCents: 400_00,
        annualCents: 10_400_00,
      },
      afterOutgoing: {
        fortnightlyCents: 1_456_92,
        annualCents: 37_880_00,
      },
      afterSaving: {
        fortnightlyCents: 1_056_92,
        annualCents: 27_480_00,
      },
      tax: {
        fortnightlyCents: 1_158_46,
        annualCents: 30_120_00,
      },
      salarySacrifice: {
        fortnightlyCents: 0,
        annualCents: 0,
      },
    },
  },
  {
    label: 'a salary that ended before now, with a needs line',
    nowIso: '2026-12-01T00:00:00Z',
    bundle: bundle({ inflows: [inflow({ ends_on: '2026-09-30' })], budgetLines: [needsLine] }),
    expected: {
      oneOffCents: 0,
      available: {
        fortnightlyCents: 0,
        annualCents: 28_916_03,
      },
      groups: {
        needs: {
          fortnightlyCents: 2_000_00,
          annualCents: 52_000_00,
          portion: 0,
        },
        wants: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
        discretionary: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
        temporary: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
        savings: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
        investments: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
      },
      allowances: [],
      outgoings: {
        fortnightlyCents: 2_000_00,
        annualCents: 52_000_00,
      },
      savingsBlock: {
        fortnightlyCents: 0,
        annualCents: 0,
      },
      afterOutgoing: {
        fortnightlyCents: -2_000_00,
        annualCents: -23_083_97,
      },
      afterSaving: {
        fortnightlyCents: -2_000_00,
        annualCents: -23_083_97,
      },
      tax: {
        fortnightlyCents: 0,
        annualCents: 1_330_55,
      },
      salarySacrifice: {
        fortnightlyCents: 0,
        annualCents: 0,
      },
    },
  },
  {
    label: 'a one-off bonus reported beside the plan',
    nowIso: '2026-12-01T00:00:00Z',
    bundle: bundle({
      inflows: [
        inflow(),
        inflow({
          type: 'other',
          schedule: null,
          amount_cents: 12_000_00,
          paid_on: '2026-10-01',
          attracts_super: false,
        }),
      ],
      budgetLines: [needsLine],
    }),
    expected: {
      oneOffCents: 12_000_00,
      available: {
        fortnightlyCents: 3_439_62,
        annualCents: 89_430_00,
      },
      groups: {
        needs: {
          fortnightlyCents: 2_000_00,
          annualCents: 52_000_00,
          portion: 0.5814595798373076,
        },
        wants: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
        discretionary: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
        temporary: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
        savings: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
        investments: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
      },
      allowances: [],
      outgoings: {
        fortnightlyCents: 2_000_00,
        annualCents: 52_000_00,
      },
      savingsBlock: {
        fortnightlyCents: 0,
        annualCents: 0,
      },
      afterOutgoing: {
        fortnightlyCents: 1_439_62,
        annualCents: 37_430_00,
      },
      afterSaving: {
        fortnightlyCents: 1_439_62,
        annualCents: 37_430_00,
      },
      tax: {
        fortnightlyCents: 1_175_77,
        annualCents: 30_570_00,
      },
      salarySacrifice: {
        fortnightlyCents: 0,
        annualCents: 0,
      },
    },
  },
  {
    label: "a goal's projected interest lifting tax and available cash",
    nowIso: '2026-12-01T00:00:00Z',
    bundle: bundle({
      savingsGoals: [
        { annual_interest_bps: 500, linked_account_id: null, current_balance_cents: 150_000_00 },
      ],
      budgetLines: [needsLine],
    }),
    expected: {
      oneOffCents: 0,
      available: {
        fortnightlyCents: 3_637_93,
        annualCents: 94_586_25,
      },
      groups: {
        needs: {
          fortnightlyCents: 2_000_00,
          annualCents: 52_000_00,
          portion: 0.5497631895061202,
        },
        wants: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
        discretionary: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
        temporary: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
        savings: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
        investments: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
      },
      allowances: [],
      outgoings: {
        fortnightlyCents: 2_000_00,
        annualCents: 52_000_00,
      },
      savingsBlock: {
        fortnightlyCents: 0,
        annualCents: 0,
      },
      afterOutgoing: {
        fortnightlyCents: 1_637_93,
        annualCents: 42_586_25,
      },
      afterSaving: {
        fortnightlyCents: 1_637_93,
        annualCents: 42_586_25,
      },
      tax: {
        fortnightlyCents: 1_265_91,
        annualCents: 32_913_75,
      },
      salarySacrifice: {
        fortnightlyCents: 0,
        annualCents: 0,
      },
    },
  },
  {
    label: 'a recurring non-taxable top-up alongside a non-taxable one-off',
    nowIso: '2026-12-01T00:00:00Z',
    bundle: bundle({
      inflows: [
        inflow(),
        inflow({ taxable: false, type: 'other', schedule: 'fortnightly', amount_cents: 300_00 }),
        inflow({
          taxable: false,
          type: 'other',
          schedule: null,
          amount_cents: 5_000_00,
          paid_on: '2026-11-15',
        }),
      ],
      budgetLines: [needsLine],
    }),
    expected: {
      oneOffCents: 5_000_00,
      available: {
        fortnightlyCents: 3_756_92,
        annualCents: 97_680_00,
      },
      groups: {
        needs: {
          fortnightlyCents: 2_000_00,
          annualCents: 52_000_00,
          portion: 0.5323509683464114,
        },
        wants: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
        discretionary: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
        temporary: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
        savings: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
        investments: {
          fortnightlyCents: 0,
          annualCents: 0,
          portion: 0,
        },
      },
      allowances: [],
      outgoings: {
        fortnightlyCents: 2_000_00,
        annualCents: 52_000_00,
      },
      savingsBlock: {
        fortnightlyCents: 0,
        annualCents: 0,
      },
      afterOutgoing: {
        fortnightlyCents: 1_756_92,
        annualCents: 45_680_00,
      },
      afterSaving: {
        fortnightlyCents: 1_756_92,
        annualCents: 45_680_00,
      },
      tax: {
        fortnightlyCents: 1_158_46,
        annualCents: 30_120_00,
      },
      salarySacrifice: {
        fortnightlyCents: 0,
        annualCents: 0,
      },
    },
  },
  {
    label: 'a member allowance, its drawn lines counted once inside it',
    nowIso: '2026-12-01T00:00:00Z',
    bundle: bundle({
      budgetLines: [
        needsLine,
        { ...discretionaryLine, amount_cents: 20_00 },
        { ...discretionaryLine, amount_cents: 60_00, allowance_member_id: 'm1' },
        { ...discretionaryLine, amount_cents: 100_00, allowance_member_id: 'm1' },
      ],
      members: [
        { id: 'm1', date_of_birth: null },
        { id: 'm2', date_of_birth: null },
      ],
      memberAllowances: [
        { member_id: 'm1', amount_cents: 200_00, frequency: 'fortnightly', interval_count: null },
      ],
    }),
    expected: {
      oneOffCents: 0,
      available: { fortnightlyCents: 3_456_92, annualCents: 89_880_00 },
      groups: {
        needs: { fortnightlyCents: 2_000_00, annualCents: 52_000_00, portion: 0.5785496916330144 },
        wants: { fortnightlyCents: 0, annualCents: 0, portion: 0 },
        discretionary: {
          fortnightlyCents: 220_00,
          annualCents: 5_720_00,
          portion: 0.06364046607963159,
        },
        temporary: { fortnightlyCents: 0, annualCents: 0, portion: 0 },
        savings: { fortnightlyCents: 0, annualCents: 0, portion: 0 },
        investments: { fortnightlyCents: 0, annualCents: 0, portion: 0 },
      },
      allowances: [
        {
          memberId: 'm1',
          allowance: { fortnightlyCents: 200_00, annualCents: 5_200_00 },
          drawn: { fortnightlyCents: 160_00, annualCents: 4_160_00 },
          remaining: { fortnightlyCents: 40_00, annualCents: 1_040_00 },
        },
      ],
      outgoings: { fortnightlyCents: 2_220_00, annualCents: 57_720_00 },
      savingsBlock: { fortnightlyCents: 0, annualCents: 0 },
      afterOutgoing: { fortnightlyCents: 1_236_92, annualCents: 32_160_00 },
      afterSaving: { fortnightlyCents: 1_236_92, annualCents: 32_160_00 },
      tax: { fortnightlyCents: 1_158_46, annualCents: 30_120_00 },
      salarySacrifice: { fortnightlyCents: 0, annualCents: 0 },
    },
  },
]
