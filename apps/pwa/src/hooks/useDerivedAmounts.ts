import { useMemo } from 'react'
import { derivedAmountContext, type DerivedAmountContext } from '../lib/breakdowns'
import { useBreakdowns, type UseBreakdownsResult } from './useBreakdowns'
import { useGifts } from './useGifts'

export interface UseDerivedAmountsResult {
  /** The household's breakdowns, for screens that also name or edit them. */
  breakdowns: UseBreakdownsResult
  /** Every derived line's amount, from the breakdowns and gift data loaded so far. */
  context: DerivedAmountContext
  /** Whether the breakdowns or gift data are still loading. */
  loading: boolean
}

/**
 * Loads the household's breakdowns and gift data and builds the
 * {@link DerivedAmountContext} every derived budget line resolves its amount
 * from, so each screen showing derived lines reads the same figures.
 */
export function useDerivedAmounts(): UseDerivedAmountsResult {
  const gifts = useGifts()
  const breakdowns = useBreakdowns()
  const context = useMemo(
    () =>
      derivedAmountContext(
        breakdowns.breakdowns ?? [],
        breakdowns.items ?? [],
        gifts.budgets ?? [],
        gifts.recipients ?? [],
        gifts.discretionaryBudget,
      ),
    [
      breakdowns.breakdowns,
      breakdowns.items,
      gifts.budgets,
      gifts.recipients,
      gifts.discretionaryBudget,
    ],
  )
  return { breakdowns, context, loading: gifts.loading || breakdowns.loading }
}
