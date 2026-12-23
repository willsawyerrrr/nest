import { useCallback, useMemo, useState } from 'react'
import { useQueries, useQueryClient } from '@tanstack/react-query'
import { localIsoDate, payCyclePeriod, type PayPeriod, type PlanPeriod } from '@nest/plan'
import { useHouseholdId, useHouseholdTimeZone } from '../components/HouseholdProvider'
import { cadenceOn } from '../lib/payCycle'
import {
  allPeriods,
  budgetSpendPeriods,
  calendarMonth,
  periodKey,
  targetSpend,
  type BudgetSpendPeriods,
  type TargetSpend,
  type TargetSpendRow,
} from '../lib/spend'
import { supabase } from '../lib/supabase'
import type { SpendingRange } from '../lib/viewPeriod'
import { useInflows } from './useInflows'
import { useNow } from './useNow'
import { usePayCycles } from './usePayCycle'
import { useSpendingRange } from './useViewPeriod'

/** The cache name every read of `actual_spend_by_target` shares. */
export const ACTUAL_SPEND_KEY = 'actual_spend_by_target'

/** Every spend read a write that can move spend refetches: per target, per transaction, and per payee. */
export const SPEND_READS = [
  ACTUAL_SPEND_KEY,
  'spend_resolution',
  'payee_spend',
  'payee_spend_choices',
] as const

/** The Spending screen's actual spend over one pay-cycle period or calendar month and the periods holding it. */
export interface ActualSpend {
  /** The household's local day. */
  today: string
  /** The range reconciled. */
  range: SpendingRange
  /** The pay cycle's cadence over the span shown; the household's current one until it is placed. */
  cadence: PlanPeriod
  /** The span shown and the periods holding it; null until it is placed. */
  periods: BudgetSpendPeriods | null
  /** Each period's spend per target, keyed by {@link periodKey}; a period is absent while it loads. */
  byPeriod: ReadonlyMap<string, TargetSpend>
  /** Whether any read failed; spend already loaded stays. */
  failed: boolean
  /** Whether the span shown holds today, past which there is nothing to step to. */
  isCurrent: boolean
  /** Steps to the span before the one shown. */
  previous: () => void
  /** Steps to the span after the one shown, never past the current one. */
  next: () => void
  /** Refetches every spend read, as after a write that moves spend. */
  reload: () => Promise<void>
}

/**
 * Places the pay-cycle period from the household's stored cycle and inflows (never
 * planning mode's sandbox, so planning cannot move it), then reads
 * `actual_spend_by_target` for it and the month, quarter, financial year and
 * year to date holding it, each read cached by its range.
 */
export function useActualSpend(): ActualSpend {
  const householdId = useHouseholdId()
  const timeZone = useHouseholdTimeZone()
  const queryClient = useQueryClient()
  const now = useNow()
  const today = localIsoDate(now, timeZone)
  const { baselineInflows } = useInflows()
  const { data: cycles } = usePayCycles()
  const range = useSpendingRange()
  // Each range keeps its own place.
  const [offsets, setOffsets] = useState<Record<SpendingRange, number>>({
    'pay-cycle': 0,
    'calendar-month': 0,
  })
  const offset = offsets[range]
  const step = (by: number) =>
    setOffsets((current) => ({ ...current, [range]: Math.min(0, current[range] + by) }))

  const periods = useMemo(() => {
    if (range === 'calendar-month') {
      return budgetSpendPeriods(range, calendarMonth(today, offset), today)
    }
    if (!baselineInflows || !cycles) return null
    const { periodStart, periodEnd, ...cycle } = payCyclePeriod(
      cycles,
      baselineInflows,
      today,
      offset,
    )
    return budgetSpendPeriods(range, { periodStart, periodEnd }, today, cycle)
  }, [range, baselineInflows, cycles, today, offset])

  const ranges = useMemo(() => (periods ? allPeriods(periods) : []), [periods])
  const queries = useQueries({
    queries: ranges.map((period: PayPeriod) => ({
      queryKey: [ACTUAL_SPEND_KEY, householdId, period.periodStart, period.periodEnd],
      queryFn: async () => {
        const { data, error } = await supabase.rpc('actual_spend_by_target', {
          p_start: period.periodStart,
          p_end: period.periodEnd,
        })
        if (error) throw error
        return targetSpend(data as TargetSpendRow[])
      },
    })),
  })

  const byPeriod = new Map<string, TargetSpend>()
  ranges.forEach((period, index) => {
    const data = queries[index]?.data
    if (data) byPeriod.set(periodKey(period), data)
  })

  const reload = useCallback(
    () => queryClient.invalidateQueries({ queryKey: [ACTUAL_SPEND_KEY, householdId] }),
    [queryClient, householdId],
  )

  return {
    today,
    range,
    cadence: periods?.cadence ?? cadenceOn(cycles ?? [], today),
    periods,
    byPeriod,
    failed: queries.some((query) => query.isError),
    isCurrent: offset === 0,
    previous: () => step(-1),
    next: () => step(1),
    reload,
  }
}
