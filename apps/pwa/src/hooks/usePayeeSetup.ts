import { useCallback, useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useHouseholdId } from '../components/HouseholdProvider'
import { payeeRuleFailure } from '../lib/countsToward'
import {
  addMonths,
  PAYEE_MONTHS,
  payeeSetup,
  type PayeeSetupPresentation,
  type PayeeSpendRow,
} from '../lib/payees'
import type { SpendTarget } from '../lib/spend'
import { supabase } from '../lib/supabase'
import {
  createPayeeRule,
  fetchPayeeChoices,
  useDismissals,
  useSpendRefresh,
  useSpendTargets,
} from './useCountsToward'

export interface UsePayeeSetupResult {
  /** The screen's lists; null until they load. */
  presentation: PayeeSetupPresentation | null
  /** Whether the spend by payee could not be read. */
  failed: boolean
  /**
   * Sends `payee` to `target`: a rule for exactly that payee, applied from the
   * start of the window, or from a later start of `target`'s item. Resolves
   * with the failure's fixed copy, or null once it lands.
   */
  send: (payee: string, target: SpendTarget) => Promise<string | null>
  /** Sets aside the suggestion to send `payee` to `target` in this browser. */
  dismiss: (payee: string, target: SpendTarget) => void
}

/**
 * The past {@link PAYEE_MONTHS} months of spend by payee (`payee_spend`), with
 * the member choices made for those payees (`payee_spend_choices`; none when
 * that read fails), both read fresh.
 */
export function usePayeeSetup(): UsePayeeSetupResult {
  const householdId = useHouseholdId()
  const { targets, today } = useSpendTargets()
  const { dismissed, dismiss } = useDismissals()
  const refresh = useSpendRefresh()
  const since = addMonths(today, -PAYEE_MONTHS)

  const spend = useQuery({
    queryKey: ['payee_spend', householdId, since],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('payee_spend', { p_start: since })
      if (error) {
        throw error
      }
      return data as PayeeSpendRow[]
    },
  })

  const payees = useMemo(
    () => [...new Set((spend.data ?? []).map((row) => row.payee))].sort(),
    [spend.data],
  )
  const choices = useQuery({
    queryKey: ['payee_spend_choices', householdId, payees],
    queryFn: () => fetchPayeeChoices(payees).catch(() => []),
    enabled: spend.data !== undefined,
  })

  const presentation = useMemo(
    () =>
      spend.data && targets && choices.data
        ? payeeSetup(spend.data, targets, { choices: choices.data, rules: [], dismissed }, today)
        : null,
    [spend.data, targets, choices.data, dismissed, today],
  )

  const send = useCallback(
    async (payee: string, target: SpendTarget) => {
      const starts =
        target.kind === 'budget_line'
          ? targets?.lines.find((line) => line.id === target.id)?.starts_on
          : null
      try {
        await createPayeeRule(payee, target, starts && starts > since ? starts : since)
      } catch (error) {
        return payeeRuleFailure(error)
      }
      await refresh()
      return null
    },
    [targets, since, refresh],
  )

  return {
    presentation,
    failed: spend.isError,
    send,
    dismiss,
  }
}
