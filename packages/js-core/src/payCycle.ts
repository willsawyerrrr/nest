import {
  nextPay,
  payCycleOffer,
  payCyclePeriod,
  type PayCadenceInflow,
  type PayCycle,
  type PayCycleInflow,
  type PlanPeriod,
} from '@nest/plan'

/** The input of {@link payCyclePeriodOf}. */
export interface PayCyclePeriodInput {
  /** The household's whole `household_pay_cycle` history, in any order. */
  cycles: PayCycle[]
  /** The household's inflows as stored, never planning mode's, so the pay cycle stays put. */
  inflows: PayCycleInflow[]
  /** The local date (`YYYY-MM-DD`) the current period holds. */
  today: string
  /** Whole periods from the current one; negative is earlier. */
  offset: number
}

/** The payday-to-payday period holding today, moved `offset` periods. */
export function payCyclePeriodOf(input: PayCyclePeriodInput) {
  return payCyclePeriod(input.cycles, input.inflows, input.today, input.offset)
}

/** The input of {@link nextPayOf}. */
export type NextPayInput = Omit<PayCyclePeriodInput, 'offset'>

/** The household's next pay, whose plan its pay splits are recommended for. */
export function nextPayOf(input: NextPayInput) {
  return nextPay(input.cycles, input.inflows, input.today)
}

/** The input of {@link payCycleOfferOf}. */
export interface PayCycleOfferInput {
  inflow: PayCadenceInflow
  /** The cadence the household is on. */
  cadence: PlanPeriod
}

/** The pay cycle to offer the household for a salary or wage, null for none. */
export function payCycleOfferOf(input: PayCycleOfferInput) {
  return { cadence: payCycleOffer(input.inflow, input.cadence) }
}
