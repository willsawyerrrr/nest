/**
 * Super balance over time: the effective balance today accrued from a confirmed
 * baseline, and the projected future value at retirement — the current balance
 * plus a growing stream of annual contributions, in both nominal and today's
 * (real) dollars. Together with the household assumptions that drive the
 * projection input.
 */

import { MS_PER_DAY } from './constants.ts'
import type { Money } from './index.ts'

/**
 * The inputs to a super projection. `years` is the whole number of years the
 * balance grows for (passed in, so the projection is deterministic). Rates are
 * decimals (0.07 = 7%): `nominalReturnRate` is the fund's return, `inflationRate`
 * deflates the nominal result to today's dollars, and `contributionGrowthRate` is
 * the year-on-year growth of the annual contribution.
 */
export interface SuperProjectionInput {
  readonly currentBalanceCents: Money
  readonly annualContributionCents: Money
  readonly years: number
  readonly nominalReturnRate: number
  readonly inflationRate: number
  readonly contributionGrowthRate: number
}

/** A projected balance at retirement, in nominal and today's (real) dollars. */
export interface SuperProjection {
  readonly nominalCents: Money
  readonly realCents: Money
}

/**
 * Future value of a growing annuity: `years` end-of-year contributions, the first
 * of `contributionCents`, each subsequent one larger by `growthRate`, every one
 * invested at `returnRate` until retirement. Uses the closed form
 * `C · ((1+r)^n − (1+g)^n) / (r − g)`, falling back to `C · n · (1+r)^(n−1)` when
 * `r` equals `g` (the closed form's removable singularity).
 */
function growingAnnuityFv(
  contributionCents: number,
  years: number,
  returnRate: number,
  growthRate: number,
): number {
  if (years <= 0 || contributionCents === 0) {
    return 0
  }
  const r = 1 + returnRate
  const g = 1 + growthRate
  if (returnRate === growthRate) {
    return contributionCents * years * r ** (years - 1)
  }
  return (contributionCents * (r ** years - g ** years)) / (returnRate - growthRate)
}

/**
 * Projects a super balance forward `years` years. The current balance compounds
 * at `nominalReturnRate`; contributions accumulate as a growing annuity (growing
 * at `contributionGrowthRate`, invested at `nominalReturnRate`). The nominal total
 * is deflated by `inflationRate` over the same period for the real figure. With
 * `years ≤ 0` both figures are the current balance. Output is integer cents.
 */
export function projectSuperBalance(input: SuperProjectionInput): SuperProjection {
  const {
    currentBalanceCents,
    annualContributionCents,
    years,
    nominalReturnRate,
    inflationRate,
    contributionGrowthRate,
  } = input

  if (years <= 0) {
    return { nominalCents: currentBalanceCents, realCents: currentBalanceCents }
  }

  const balanceFv = currentBalanceCents * (1 + nominalReturnRate) ** years
  const contributionsFv = growingAnnuityFv(
    annualContributionCents,
    years,
    nominalReturnRate,
    contributionGrowthRate,
  )
  const nominal = balanceFv + contributionsFv
  const real = nominal / (1 + inflationRate) ** years

  return { nominalCents: Math.round(nominal), realCents: Math.round(real) }
}

/**
 * The effective super balance today: a confirmed baseline plus the member's
 * modelled net annual contributions accrued (contributions only — no investment
 * growth) since the baseline date.
 *
 * `balanceAsOf` is the `YYYY-MM-DD` date the `baselineCents` figure was last
 * confirmed by a true-up; null treats the baseline as current and returns it
 * unchanged. Elapsed time is clamped at zero so a future as-of date never
 * accrues negatively. `today` is passed in to keep the result deterministic.
 */
export function accruedBalanceCents(
  baselineCents: number,
  balanceAsOf: string | null,
  netAnnualContributionCents: number,
  today: Date,
): number {
  if (balanceAsOf === null) {
    return baselineCents
  }
  const asOfMs = Date.parse(`${balanceAsOf}T00:00:00Z`)
  const elapsedYears = Math.max(0, (today.getTime() - asOfMs) / MS_PER_DAY / 365)
  return baselineCents + Math.round(netAnnualContributionCents * elapsedYears)
}

/**
 * Household-level retirement-projection assumptions, shared across members.
 * Percentages are whole numbers as shown in the
 * UI (7 = 7%), converted to decimal rates when building the projection input.
 */
export interface RetirementAssumptions {
  /** Age each member's super is assumed to be accessed at (default preservation age). */
  retirementAge: number
  /** Expected nominal annual fund return, as a percentage. */
  expectedReturnPct: number
  /** Expected annual inflation, as a percentage, used to deflate to today's dollars. */
  inflationPct: number
  /** Year-on-year growth of the annual contribution, as a percentage. */
  contributionGrowthPct: number
}

/** Default retirement age when none is set — the FY2027 preservation age. */
const DEFAULT_RETIREMENT_AGE = 60

/** Assumptions used until the household edits them. */
export const DEFAULT_ASSUMPTIONS: RetirementAssumptions = {
  retirementAge: DEFAULT_RETIREMENT_AGE,
  expectedReturnPct: 7,
  inflationPct: 2.5,
  contributionGrowthPct: 0,
}

/**
 * The age in whole years, on the local day `today`, of someone born on
 * `dateOfBirth` (both ISO `YYYY-MM-DD`). A 29 February birthday falls on 1 March
 * in a common year. Never negative.
 */
export function ageOn(dateOfBirth: string, today: string): number {
  const years = Number(today.slice(0, 4)) - Number(dateOfBirth.slice(0, 4))
  const hadBirthday = today.slice(5) >= dateOfBirth.slice(5)
  return Math.max(0, hadBirthday ? years : years - 1)
}

/** Whole years from `currentAge` to `retirementAge`, never negative. */
export function yearsToRetirement(currentAge: number, retirementAge: number): number {
  return Math.max(0, Math.round(retirementAge - currentAge))
}

/**
 * Builds the {@link projectSuperBalance} input from a member's balance, net
 * annual contribution, and age together with the household assumptions —
 * converting the whole-number percentages to decimal rates and the ages to a
 * year count.
 */
export function toProjectionInput(
  currentBalanceCents: number,
  netAnnualContributionCents: number,
  currentAge: number,
  assumptions: RetirementAssumptions,
): SuperProjectionInput {
  return {
    currentBalanceCents,
    annualContributionCents: netAnnualContributionCents,
    years: yearsToRetirement(currentAge, assumptions.retirementAge),
    nominalReturnRate: assumptions.expectedReturnPct / 100,
    inflationRate: assumptions.inflationPct / 100,
    contributionGrowthRate: assumptions.contributionGrowthPct / 100,
  }
}
