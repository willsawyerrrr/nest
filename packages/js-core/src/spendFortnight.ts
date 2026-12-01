import { payCycleAnchor, spendFortnight, type PayCycleInflow } from '@nest/plan'

/** The input of {@link spendFortnightOf}. */
export interface SpendFortnightInput {
  /** The household's inflows as stored, never planning mode's, so the pay cycle stays put. */
  inflows: PayCycleInflow[]
  /** The local date (`YYYY-MM-DD`) the current fortnight holds. */
  today: string
  /** Whole fortnights from the current one; negative is earlier. */
  offset: number
}

/** The pay-cycle fortnight the Budget screen reconciles: today's, moved `offset` fortnights. */
export function spendFortnightOf(input: SpendFortnightInput) {
  return spendFortnight(payCycleAnchor(input.inflows), input.today, input.offset)
}
