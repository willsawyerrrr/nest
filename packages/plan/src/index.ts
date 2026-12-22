/**
 * Shared, framework-agnostic plan-only budget domain. Imported by the PWA to
 * turn a household's budget lines, inflows, temporary items, and savings goals
 * into the weekly/fortnightly/monthly/annual reconciliation Summary and goal projections. Pure
 * — no I/O, no database access, no dependency on the tax package (the PWA feeds
 * this package the after-tax income the tax engine produces).
 */

import type { Lifespan } from './lifespan.ts'

export {
  annualCents,
  fortnightlyCents,
  FORTNIGHTS_PER_YEAR,
  MONTHS_PER_YEAR,
  perPeriodCents,
  PERIODS_PER_YEAR,
  periodsPerYear,
  WEEKS_PER_YEAR,
} from './normalize.ts'

export {
  addAmounts,
  amountIn,
  amountsFromAnnual,
  amountsFromFortnightly,
  amountsOf,
  periodAmountsFromAnnual,
  subtractAmounts,
  ZERO_AMOUNTS,
} from './amounts.ts'
export type { Amounts, PeriodAmounts, PlanPeriod } from './amounts.ts'

export { MS_PER_DAY } from './constants.ts'

export { isBudgetLineActive, isBudgetLineRetired, localIsoDate } from './lifespan.ts'
export type { Lifespan } from './lifespan.ts'

export { budgetedAllowances, isDrawnFromAllowance, summariseAllowances } from './allowance.ts'
export type { AllowanceSummary, MemberAllowance } from './allowance.ts'

export { budgetOverview } from './budgetOverview.ts'
export type { BudgetOverview } from './budgetOverview.ts'

export { PAY_CYCLE_EPOCH, payCycleAnchor, spendFortnight } from './spendFortnight.ts'
export type { PayCycleInflow } from './spendFortnight.ts'

export { payCycleOffer, payCyclePeriod } from './payCycle.ts'
export type { PayCadenceInflow, PayCycle, PayCyclePeriod } from './payCycle.ts'

export { isActiveOn, isTemporaryActive, summarise } from './summary.ts'
export type { BudgetSummary, EffectiveWindow, GroupSummary, SummaryInput } from './summary.ts'

export { projectGoal } from './goal.ts'
export type { GoalProjection } from './goal.ts'

export { projectGoalQueue } from './goalQueue.ts'
export type {
  ActiveGoalFunding,
  GoalQueueProjection,
  QueuedGoalFunding,
  QueuedGoalProjection,
} from './goalQueue.ts'

export {
  accruedBalanceCents,
  ageOn,
  DEFAULT_ASSUMPTIONS,
  projectSuperBalance,
  toProjectionInput,
  yearsToRetirement,
} from './retirement.ts'
export type { RetirementAssumptions, SuperProjection, SuperProjectionInput } from './retirement.ts'

export { projectNetWorth } from './netWorthProjection.ts'
export type {
  NetWorthGoal,
  NetWorthProjectionInput,
  NetWorthProjectionPoint,
  NetWorthSuperInput,
} from './netWorthProjection.ts'

export {
  equityTotalCents,
  heldShareQuantity,
  unexercisedVestedQuantity,
  exerciseCostCents,
  grantValueCents,
  grossVestedValueCents,
  vestedQuantity,
} from './equity.ts'
export type { EquityGrant, EquityInstrumentType, VestingFrequency } from './equity.ts'

export {
  assignmentsByAccount,
  isRecommendedSplitAccount,
  paySplitNeedsUpdate,
  resolveDestinationAccountId,
  roundCentsUpToStep,
} from './splits.ts'
export type {
  AccountAssignments,
  AssignableAllowance,
  AssignableLine,
  AssignmentLine,
  RoutableGoal,
} from './splits.ts'

export { financialYearDayCount, financialYearPeriod, prorateAnnualToPeriod } from './payPeriod.ts'
export type { PayPeriod } from './payPeriod.ts'

export {
  annualInflowGrossCents,
  describePerPayment,
  expectedPeriodGrossCents,
  isOneOff,
  isPeriodOnCadence,
  PERIOD_NOUN,
} from './payCadence.ts'
export type {
  ExpectationBasis,
  PerPayment,
  OneOffInflow,
  PartCycleReason,
  ReconciledInflow,
} from './payCadence.ts'

export {
  latestReportedYearToDate,
  paygWithheldByMember,
  payslipAttributionDate,
  payslipVariance,
  payslipYearToDate,
  payslipYearToDateByMember,
  unmeasuredInflowPositions,
} from './payslip.ts'
export type {
  PayslipActuals,
  PayslipAttribution,
  PayslipEarningLine,
  PayslipExpectation,
  PayslipLine,
  PayslipLineGroupVariance,
  PayslipLineKind,
  PayslipTaxComponent,
  PayslipTaxGroupVariance,
  PayslipTaxLine,
  PayslipTotals,
  PayslipTotalsRow,
  PayslipVariance,
  PayslipYearToDateTotals,
  SuperGuaranteeConfig,
  UnmeasuredInflowPosition,
  UnmeasuredPositionRow,
} from './payslip.ts'

export { payslipYearPositions } from './payslipYearPosition.ts'
export type {
  PayslipPositionRow,
  PayslipYearPosition,
  PayslipYearPositions,
} from './payslipYearPosition.ts'

/** A monetary amount in integer minor units (cents). Never a float. */
export type Money = number

/**
 * How often an amount recurs. Drives periods-per-year for normalization; the
 * fortnight (26 periods/year) is the plan's primary period. `every_n_weeks` and
 * `every_n_months` are arbitrary cadences — an amount received once every N
 * weeks or every N months — each carrying its own interval N rather than a fixed
 * periods-per-year.
 */
export type Frequency =
  | 'weekly'
  | 'fortnightly'
  | 'monthly'
  | 'quarterly'
  | 'biannual'
  | 'annual'
  | 'every_n_weeks'
  | 'every_n_months'

/**
 * The six fixed groups a budget line can belong to. `temporary` is absent: a
 * budget line is never authored as temporary — the Temporary group of the
 * Summary is derived from active temporary items, not from budget lines.
 */
export type BudgetGroup = 'needs' | 'wants' | 'discretionary' | 'savings' | 'investments'

/**
 * A planned recurring allocation to one group, at an amount on a frequency,
 * over its lifespan (absent bounds are open).
 */
export interface BudgetLine extends Lifespan {
  readonly group: BudgetGroup
  readonly amountCents: Money
  readonly frequency: Frequency
  /**
   * The interval N, required only for the `every_n_weeks`/`every_n_months`
   * cadences: allocated once every N weeks or N months, the unit read from
   * `frequency`.
   */
  readonly interval?: number
  /**
   * The member whose allowance this Discretionary line is drawn from. A drawn
   * line is one person's expense paid out of their allowance, so it counts against
   * the allowance rather than on top of the Discretionary group; null or absent
   * means an ordinary line.
   */
  readonly allowanceMemberId?: string | null
}

/**
 * Money in that is excluded from assessable income (e.g. a work reimbursement)
 * and adds directly to available cash, at an amount on a frequency.
 */
export interface NonTaxableInflow {
  readonly amountCents: Money
  readonly frequency: Frequency
  /**
   * The interval N, required only for the `every_n_weeks`/`every_n_months`
   * cadences: received once every N weeks or N months, the unit read from
   * `frequency`.
   */
  readonly interval?: number
  /**
   * ISO date (YYYY-MM-DD) the inflow first applies from; null or absent means it
   * has always applied. The Summary counts the inflow in full while `now` is
   * within `[startsOn, endsOn]` and not at all otherwise — an in/out gate, not
   * the FY-share proration the tax estimate applies to a taxable inflow.
   */
  readonly startsOn?: string | null
  /** ISO date (YYYY-MM-DD) the inflow last applies on, inclusive; null or absent means open-ended. */
  readonly endsOn?: string | null
}

/**
 * A date-driven budget item. `contributionCents` is the fortnightly amount put
 * in — an outflow in the Temporary group — and the item is an active outflow
 * while `now <= targetDate`, dropping out of the live buffer once expired. The
 * app owns no target-amount funding math; an external source of truth owns the
 * balance saved toward the item.
 */
export interface TemporaryItem {
  readonly contributionCents: Money
  /** ISO date (YYYY-MM-DD) the item's active outflow runs through, inclusive. */
  readonly targetDate: string
}

/**
 * A persistent, target-driven savings target. `currentBalanceCents` is entered
 * manually for now. Progress and ETA are projected from the current balance and
 * a fortnightly contribution; the optional `targetDate` yields the contribution
 * required to hit the target by then.
 */
export interface SavingsGoal {
  readonly targetAmountCents: Money
  readonly currentBalanceCents: Money
  /** ISO date (YYYY-MM-DD) the goal is aimed to be met by, if any. */
  readonly targetDate?: string
  /**
   * Modelled effective annual interest rate in basis points (`450` = 4.50%
   * p.a.), compounded fortnightly on the running balance in the projection.
   * Null, zero, or absent models no interest and the projection is pure linear
   * contribution math.
   */
  readonly annualInterestBps?: number | null
}

export {
  AMOUNT_DRIFT_TOLERANCE,
  AMOUNT_TOLERANCE,
  CADENCE_TOLERANCE_DAYS,
  corroborateNetPay,
  modelledNetCents,
  PAID_ON_DAYS_AFTER,
  PAID_ON_DAYS_BEFORE,
  PERIOD_END_DAYS_AFTER,
  ROUNDING_TOLERANCE_CENTS,
  UP_SALARY_TYPE,
} from './salaryCredit.ts'
export type {
  CreditMatchStatus,
  MemberNetPay,
  MemberSalaryCredit,
  NetPayCorroboration,
  NetPaySlip,
  PayslipCreditMatch,
  SalaryCreditCandidate,
} from './salaryCredit.ts'
