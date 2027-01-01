import { useCallback, useMemo } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useHouseholdId } from '../components/HouseholdProvider'
import type { BudgetLineRetirement, DefaultBudgetLineRow } from '../lib/budgetLineLifespan'
import { supabase } from '../lib/supabase'
import type { BudgetLineInput } from './useBudgetLines'
import { useHouseholdQuery } from './useCollection'

export interface UseBudgetLineLifespansResult {
  /** The lines spending has ever counted toward: stopped, never deleted. */
  countedSpendIds: ReadonlySet<string>
  /** The household default item over time. */
  defaultHistory: readonly DefaultBudgetLineRow[]
  loading: boolean
  /** Stops budgeting for the line `id` from `retirement.retireOn`, handing the default on where it is it. */
  retire: (id: string, retirement: BudgetLineRetirement) => Promise<void>
  /** Clears the end still to come of the line `id`, so it carries on. */
  keep: (id: string) => Promise<void>
  /** Stops the line `id` on `day` and starts a replacement with `input`'s fields and its rules. */
  changeFrom: (id: string, day: string, input: BudgetLineInput) => Promise<void>
}

/**
 * The budget item lifespan reads and writes the Budget and Allowance screens
 * share: which lines spending has counted toward (`budget_lines_with_counted_spend`,
 * cached under the `budget_line` prefix so every line write refetches it), the
 * dated default item, and the real, dated `retire_budget_line`,
 * `keep_budget_line` and `change_budget_line_from` writes, which planning mode never sandboxes.
 */
export function useBudgetLineLifespans(): UseBudgetLineLifespansResult {
  const householdId = useHouseholdId()
  const queryClient = useQueryClient()
  const counted = useHouseholdQuery(['budget_line', householdId, 'counted-spend'], async () => {
    const { data, error } = await supabase.rpc('budget_lines_with_counted_spend')
    if (error) {
      throw error
    }
    return data
  })
  const history = useHouseholdQuery(['household_default_budget_line', householdId], async () => {
    const { data, error } = await supabase
      .from('household_default_budget_line')
      .select('valid_from, budget_line_id')
    if (error) {
      throw error
    }
    return data
  })

  const invalidate = useCallback(
    () =>
      Promise.all(
        ['budget_line', 'household_default_budget_line'].map((table) =>
          queryClient.invalidateQueries({ queryKey: [table, householdId] }),
        ),
      ),
    [queryClient, householdId],
  )

  const retire = useCallback(
    async (id: string, { retireOn, newDefaultLineId }: BudgetLineRetirement) => {
      const { error } = await supabase.rpc('retire_budget_line', {
        p_budget_line_id: id,
        p_retire_on: retireOn,
        ...(newDefaultLineId && { p_new_default_budget_line_id: newDefaultLineId }),
      })
      if (error) {
        throw error
      }
      await invalidate()
    },
    [invalidate],
  )

  const keep = useCallback(
    async (id: string) => {
      const { error } = await supabase.rpc('keep_budget_line', { p_budget_line_id: id })
      if (error) {
        throw error
      }
      await invalidate()
    },
    [invalidate],
  )

  const changeFrom = useCallback(
    async (id: string, day: string, input: BudgetLineInput) => {
      const { error } = await supabase.rpc('change_budget_line_from', {
        p_budget_line_id: id,
        p_change_on: day,
        p_line_group: input.line_group,
        p_name: input.name,
        p_amount_cents: input.amount_cents,
        p_frequency: input.frequency,
        ...(input.interval_count != null && { p_interval_count: input.interval_count }),
        p_details: {
          goal_id: input.goal_id,
          destination_account_id: input.destination_account_id,
          allowance_member_id: input.allowance_member_id,
          management_url: input.management_url,
          // Stated together, or both absent to carry the old line's while its amount is unchanged.
          ...(input.foreign_currency !== undefined && {
            foreign_currency: input.foreign_currency,
            foreign_amount_cents: input.foreign_amount_cents ?? null,
          }),
          ...(input.retired_on && { retired_on: input.retired_on }),
        },
      })
      if (error) {
        throw error
      }
      await invalidate()
    },
    [invalidate],
  )

  const countedSpendIds = useMemo(() => new Set(counted.data ?? []), [counted.data])
  return {
    countedSpendIds,
    defaultHistory: history.data ?? [],
    loading: counted.loading || history.loading,
    retire,
    keep,
    changeFrom,
  }
}
