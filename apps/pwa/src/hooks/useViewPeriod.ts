import { useSyncExternalStore } from 'react'
import type { PlanPeriod } from '@nest/plan'
import { viewPeriod, type SpendingRange } from '../lib/viewPeriod'

/** The period the plan's figures show in. */
export function useViewPeriod(): PlanPeriod {
  return useSyncExternalStore(viewPeriod.subscribe, viewPeriod.period)
}

/** The range actual spend is reconciled over. */
export function useSpendingRange(): SpendingRange {
  return useSyncExternalStore(viewPeriod.subscribe, viewPeriod.spendingRange)
}

/** The period plans are compared over in the spending range. */
export function useSpendingPeriod(): PlanPeriod {
  return useSyncExternalStore(viewPeriod.subscribe, viewPeriod.spendingPeriod)
}
