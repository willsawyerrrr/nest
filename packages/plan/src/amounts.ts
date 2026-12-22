/**
 * A planning figure in every period a household reads its plan in. Each period's
 * figure is drawn from the annual rate and rounded on its own, so a monthly figure
 * is a twelfth of the year and never a multiple of a rounded fortnight.
 */

import type { Frequency, Money } from './index.ts'
import { annualCents, FORTNIGHTS_PER_YEAR, perPeriodCents } from './normalize.ts'

/** A period the plan can be read in. */
export type PlanPeriod = 'weekly' | 'fortnightly' | 'monthly'

/** A figure in each period the plan can be read in. */
export interface PeriodAmounts {
  readonly weeklyCents: Money
  readonly fortnightlyCents: Money
  readonly monthlyCents: Money
}

/** A figure in each {@link PlanPeriod} and annually. */
export interface Amounts extends PeriodAmounts {
  readonly annualCents: Money
}

export const ZERO_AMOUNTS: Amounts = {
  weeklyCents: 0,
  fortnightlyCents: 0,
  monthlyCents: 0,
  annualCents: 0,
}

/** The figure `amounts` carries for `period`. */
export function amountIn(amounts: PeriodAmounts, period: PlanPeriod): Money {
  switch (period) {
    case 'weekly':
      return amounts.weeklyCents
    case 'fortnightly':
      return amounts.fortnightlyCents
    case 'monthly':
      return amounts.monthlyCents
  }
}

/** Each period's share of an annual rate, rounded to whole cents. */
export function periodAmountsFromAnnual(annual: Money): PeriodAmounts {
  return {
    weeklyCents: perPeriodCents(annual, 'weekly'),
    fortnightlyCents: perPeriodCents(annual, 'fortnightly'),
    monthlyCents: perPeriodCents(annual, 'monthly'),
  }
}

/** An annual rate in every period. */
export function amountsFromAnnual(annual: Money): Amounts {
  return { ...periodAmountsFromAnnual(annual), annualCents: annual }
}

/** An amount on a frequency in every period. */
export function amountsOf(amountCents: Money, frequency: Frequency, interval?: number): Amounts {
  return amountsFromAnnual(annualCents(amountCents, frequency, interval))
}

/** An amount stored per fortnight in every period, its fortnightly figure kept exact. */
export function amountsFromFortnightly(fortnightlyCents: Money): Amounts {
  return amountsFromAnnual(fortnightlyCents * FORTNIGHTS_PER_YEAR)
}

/** Adds two figures period by period. */
export function addAmounts(a: Amounts, b: Amounts): Amounts {
  return {
    weeklyCents: a.weeklyCents + b.weeklyCents,
    fortnightlyCents: a.fortnightlyCents + b.fortnightlyCents,
    monthlyCents: a.monthlyCents + b.monthlyCents,
    annualCents: a.annualCents + b.annualCents,
  }
}

/** Takes `b` from `a` period by period. */
export function subtractAmounts(a: Amounts, b: Amounts): Amounts {
  return {
    weeklyCents: a.weeklyCents - b.weeklyCents,
    fortnightlyCents: a.fortnightlyCents - b.fortnightlyCents,
    monthlyCents: a.monthlyCents - b.monthlyCents,
    annualCents: a.annualCents - b.annualCents,
  }
}
