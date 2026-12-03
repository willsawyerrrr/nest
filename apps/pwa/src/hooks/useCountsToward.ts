import { useCallback, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { localIsoDate } from '@nest/plan'
import { useHouseholdId, useHouseholdTimeZone } from '../components/HouseholdProvider'
import {
  countsTowardById,
  countsTowardFailure,
  dismissSuggestion,
  payeeKey,
  payeeRuleFailure,
  payeeRuleParams,
  readDismissals,
  spendTargetParams,
  type CountsToward,
  type CurrentSpendRule,
  type PayeeChoiceRow,
  type PayeeHistory,
  type SpendChoiceAction,
  type SpendResolutionRow,
  type SpendTargets,
} from '../lib/countsToward'
import type { SpendTarget } from '../lib/spend'
import { supabase } from '../lib/supabase'
import type { ReviewTransaction } from '../lib/transactionReview'
import { SPEND_READS } from './useActualSpend'
import { useBudgetLines } from './useBudgetLines'
import { useCurrentMember } from './useCurrentMember'
import { useMemberAllowances } from './useMemberAllowances'
import { useMembers } from './useMembers'
import { useNow } from './useNow'

/** The cache name of the household's live rules. */
const RULES_KEY = 'current_spend_rules'

/** The spend targets the signed-in member sees, and the household's local day; null targets until they load. */
export function useSpendTargets(): { targets: SpendTargets | null; today: string } {
  const { allBaselineLines } = useBudgetLines()
  const { allowances } = useMemberAllowances()
  const { members } = useMembers()
  const { member, loading } = useCurrentMember()
  const timeZone = useHouseholdTimeZone()
  const today = localIsoDate(useNow(), timeZone)
  const targets = useMemo(
    () =>
      allBaselineLines && allowances && members && !loading
        ? { lines: allBaselineLines, allowances, members, currentMemberId: member?.id ?? null }
        : null,
    [allBaselineLines, allowances, members, member, loading],
  )
  return { targets, today }
}

/** The member choices made for `payees` (keys), read fresh. */
export async function fetchPayeeChoices(payees: readonly string[]): Promise<PayeeChoiceRow[]> {
  if (payees.length === 0) {
    return []
  }
  const { data, error } = await supabase.rpc('payee_spend_choices', { p_payees: [...payees] })
  if (error) {
    throw error
  }
  return data as PayeeChoiceRow[]
}

/** Makes a rule sending exactly `payee` to `target`, at the end of the household's order. */
export async function createPayeeRule(
  payee: string,
  target: SpendTarget,
  applyFrom: string | null,
) {
  const { error } = await supabase.rpc(
    'create_spend_rule',
    payeeRuleParams(payee, target, applyFrom),
  )
  if (error) {
    throw error
  }
}

/** Refetches every read a spend choice or rule can move. */
export function useSpendRefresh(): () => Promise<void> {
  const householdId = useHouseholdId()
  const queryClient = useQueryClient()
  return useCallback(async () => {
    await Promise.all(
      [...SPEND_READS, RULES_KEY].map((name) =>
        queryClient.invalidateQueries({ queryKey: [name, householdId] }),
      ),
    )
  }, [queryClient, householdId])
}

/** The rule suggestions set aside in this browser, and a way to set another aside. */
export function useDismissals() {
  const [dismissed, setDismissed] = useState(readDismissals)
  const dismiss = useCallback((payee: string, target: SpendTarget) => {
    dismissSuggestion(payee, target)
    setDismissed(readDismissals())
  }, [])
  return { dismissed, dismiss }
}

export interface UseCountsTowardResult {
  /** Where each spend transaction counts, by id; empty until it loads, and for a transfer or income. */
  byId: ReadonlyMap<string, CountsToward>
  /**
   * Carries out a Counts toward action on the transaction `transactionId`,
   * refetching where spend counts. Resolves with the failure's fixed copy, or
   * null once it lands.
   */
  perform: (transactionId: string, action: SpendChoiceAction) => Promise<string | null>
}

/**
 * Where each of `transactions` counts (`spend_resolution`) with the prompt its
 * payee raises (`payee_spend_choices` and `current_spend_rules`; a failed read
 * raises none), all read fresh, and the Counts toward actions.
 */
export function useCountsToward(
  transactions: readonly ReviewTransaction[] | null,
): UseCountsTowardResult {
  const householdId = useHouseholdId()
  const timeZone = useHouseholdTimeZone()
  const { targets, today } = useSpendTargets()
  const { dismissed, dismiss } = useDismissals()
  const refresh = useSpendRefresh()

  const ids = useMemo(
    () => [...new Set((transactions ?? []).map(({ id }) => id))].sort(),
    [transactions],
  )
  const payees = useMemo(
    () =>
      [
        ...new Set((transactions ?? []).flatMap(({ description }) => payeeKey(description) ?? [])),
      ].sort(),
    [transactions],
  )

  const resolution = useQuery({
    queryKey: ['spend_resolution', householdId, ids],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('spend_resolution', { p_transaction_ids: ids })
      if (error) {
        throw error
      }
      return data as SpendResolutionRow[]
    },
    enabled: ids.length > 0,
  })

  const choices = useQuery({
    queryKey: ['payee_spend_choices', householdId, payees],
    queryFn: () => fetchPayeeChoices(payees).catch(() => null),
    enabled: payees.length > 0,
  })

  const rules = useQuery({
    queryKey: [RULES_KEY, householdId],
    queryFn: async () => {
      const { data, error } = await supabase.from(RULES_KEY).select('*')
      return error ? null : (data as CurrentSpendRule[])
    },
    enabled: payees.length > 0,
  })

  const byId = useMemo(() => {
    if (!transactions || !targets || !resolution.data) {
      return new Map<string, CountsToward>()
    }
    const history: PayeeHistory | null =
      choices.data && rules.data ? { choices: choices.data, rules: rules.data, dismissed } : null
    return countsTowardById(transactions, resolution.data, targets, timeZone, history, today)
  }, [transactions, targets, resolution.data, choices.data, rules.data, dismissed, timeZone, today])

  const perform = useCallback(
    async (transactionId: string, action: SpendChoiceAction) => {
      switch (action.kind) {
        case 'choose': {
          const { error } = action.target
            ? await supabase.rpc(
                'set_transaction_spend_target',
                spendTargetParams(transactionId, action.target),
              )
            : await supabase.rpc('clear_transaction_spend_target', {
                p_transaction_id: transactionId,
              })
          if (error) {
            return countsTowardFailure(error)
          }
          break
        }
        case 'make_rule':
          try {
            await createPayeeRule(action.payee, action.target, action.applyFrom)
          } catch (error) {
            return payeeRuleFailure(error)
          }
          break
        case 'dismiss_suggestion':
          dismiss(action.payee, action.target)
          return null
      }
      await refresh()
      return null
    },
    [dismiss, refresh],
  )

  return { byId, perform }
}
