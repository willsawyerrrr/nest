import {
  amountsFromAnnual,
  annualCents,
  periodAmountsFromAnnual,
  type Amounts,
  type Frequency,
  type PeriodAmounts,
} from '@nest/plan'

/** A breakdown item as the roll-up reads it. */
export interface BreakdownItemInput {
  id: string
  breakdown_id: string
  amount_cents: number
  frequency: Frequency
  interval_count: number | null
}

/** The input of {@link summariseBreakdowns}: the breakdowns' ids and every item. */
export interface BreakdownsInput {
  breakdownIds: string[]
  items: BreakdownItemInput[]
}

/** One breakdown's rolled-up total, in cents. */
export interface BreakdownTotal extends Amounts {
  breakdownId: string
}

/** One item's figure in each period, in cents. */
export interface ItemAmounts extends PeriodAmounts {
  itemId: string
}

/**
 * Each breakdown's rolled-up total and each item's figure in every period: the
 * summed annualised items, then drawn per period, as
 * the PWA's Breakdowns screens show them.
 */
export function summariseBreakdowns(input: BreakdownsInput) {
  const totals: BreakdownTotal[] = input.breakdownIds.map((breakdownId) => {
    const annual = input.items
      .filter((item) => item.breakdown_id === breakdownId)
      .reduce(
        (total, item) =>
          total + annualCents(item.amount_cents, item.frequency, item.interval_count ?? undefined),
        0,
      )
    return {
      breakdownId,
      ...amountsFromAnnual(annual),
    }
  })
  const items: ItemAmounts[] = input.items.map((item) => ({
    itemId: item.id,
    ...periodAmountsFromAnnual(
      annualCents(item.amount_cents, item.frequency, item.interval_count ?? undefined),
    ),
  }))
  return { totals, items }
}
