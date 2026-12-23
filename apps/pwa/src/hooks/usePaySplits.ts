import { useCallback } from 'react'
import type { PlanPeriod } from '@nest/plan'
import { useHouseholdId } from '../components/HouseholdProvider'
import { supabase } from '../lib/supabase'
import { useHouseholdQuery } from './useCollection'

/** A split the household has set with its bank: an amount each pay. */
export interface ConfirmedSplit {
  cents: number
  /** The pay cycle it was confirmed for. */
  cadence: PlanPeriod
}

export interface UsePaySplitsResult {
  /** The confirmed split per account, keyed by account id. */
  configuredByAccount: Map<string, ConfirmedSplit>
  loading: boolean
  reload: () => Promise<void>
  /** Records the split the household has confirmed as set for an account. */
  confirm: (accountId: string, split: ConfirmedSplit) => Promise<void>
  /**
   * Clears an account's confirmed split, reverting it to an unconfirmed
   * recommendation the household is prompted to set up again.
   */
  clear: (accountId: string) => Promise<void>
}

/**
 * Loads and confirms the household's per-account pay splits. RLS scopes reads to
 * the household. The confirmed amount is the source-agnostic "configured split"
 * the Splits tab compares against its recommendation to surface drift.
 */
export function usePaySplits(): UsePaySplitsResult {
  const householdId = useHouseholdId()

  const { data, loading, reload } = useHouseholdQuery(['pay_split', householdId], async () => {
    const { data, error } = await supabase.from('pay_split').select('*')
    if (error) {
      throw error
    }
    return data
  })

  const confirm = useCallback(
    async (accountId: string, { cents, cadence }: ConfirmedSplit) => {
      const { error } = await supabase.rpc('confirm_pay_split', {
        p_account_id: accountId,
        p_cents: cents,
        p_cadence: cadence,
      })
      if (error) {
        throw error
      }
      await reload()
    },
    [reload],
  )

  const clear = useCallback(
    async (accountId: string) => {
      const { error } = await supabase.from('pay_split').delete().eq('account_id', accountId)
      if (error) {
        throw error
      }
      await reload()
    },
    [reload],
  )

  const configuredByAccount = new Map<string, ConfirmedSplit>(
    (data ?? []).map((split) => [
      split.account_id,
      {
        cents: split.confirmed_cents ?? split.confirmed_fortnightly_cents,
        // The table holds only weekly, fortnightly and monthly.
        cadence: split.confirmed_cadence as PlanPeriod,
      },
    ]),
  )

  return { configuredByAccount, loading, reload, confirm, clear }
}
