import { useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { Tables } from '../lib/database.types'
import { supabase } from '../lib/supabase'

export type Household = Tables<'households'>

/** The longest name a household takes, as `households_name_valid` holds it. */
export const HOUSEHOLD_NAME_LIMIT = 100

/** `name` trimmed, or `null` when it is blank or longer than {@link HOUSEHOLD_NAME_LIMIT}. */
export function validHouseholdName(name: string): string | null {
  const trimmed = name.trim()
  return trimmed === '' || trimmed.length > HOUSEHOLD_NAME_LIMIT ? null : trimmed
}

export interface UseHouseholdResult {
  households: Household[] | null
  loading: boolean
  reload: () => Promise<void>
  createHousehold: (name: string, memberName: string) => Promise<void>
  joinHousehold: (code: string, memberName: string) => Promise<void>
  createInviteCode: () => Promise<void>
  revokeInviteCode: () => Promise<void>
  /**
   * Leaves the household through `leave-household`, moving the member's own data
   * into a new household of their own, then resets every query so no screen shows
   * the old household's data and the household list reloads.
   */
  leaveHousehold: () => Promise<void>
  renameHousehold: (id: string, name: string) => Promise<void>
}

/**
 * Loads the households the signed-in user belongs to. RLS scopes the result.
 * This hook renders above `HouseholdProvider` — it is where the household id
 * comes from — so it cannot key on the household. It keys instead on the authed
 * user id, resolved through the same `['auth', 'user']` query `useCurrentMember`
 * shares, so a sign-in as a different user reads a fresh list.
 */
export function useHousehold(): UseHouseholdResult {
  const queryClient = useQueryClient()

  const { data: userId, isPending: userLoading } = useQuery({
    queryKey: ['auth', 'user'],
    queryFn: async () => {
      const { data } = await supabase.auth.getUser()
      return data.user?.id ?? null
    },
  })

  const query = useQuery({
    queryKey: ['households', userId ?? null],
    queryFn: async () => {
      const { data, error } = await supabase.from('households').select('*')
      if (error) {
        throw error
      }
      return data
    },
    enabled: !userLoading,
  })

  const reload = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: ['households'] })
  }, [queryClient])

  // Seeding or adding a member drives the `budget_line` reconcile trigger — it
  // rewrites the household's derived "Gifts for <member>" lines and their
  // buyer-account funding — so the new household's budget_line cache is
  // invalidated once the RPC returns its household id.
  const invalidateBudgetLines = useCallback(
    async (householdId: string) => {
      await queryClient.invalidateQueries({ queryKey: ['budget_line', householdId] })
    },
    [queryClient],
  )

  const createHousehold = useCallback(
    async (name: string, memberName: string) => {
      const { data, error } = await supabase.rpc('create_household', {
        p_name: name,
        p_member_name: memberName,
      })
      if (error) {
        throw error
      }
      await invalidateBudgetLines(data)
      await reload()
    },
    [invalidateBudgetLines, reload],
  )

  const joinHousehold = useCallback(
    async (code: string, memberName: string) => {
      const { data, error } = await supabase.rpc('join_household', {
        p_code: code,
        p_member_name: memberName,
      })
      if (error) {
        throw error
      }
      await invalidateBudgetLines(data)
      await reload()
    },
    [invalidateBudgetLines, reload],
  )

  const createInviteCode = useCallback(async () => {
    const { error } = await supabase.rpc('create_invite_code')
    if (error) {
      throw error
    }
    await reload()
  }, [reload])

  const revokeInviteCode = useCallback(async () => {
    const { error } = await supabase.rpc('revoke_invite_code')
    if (error) {
      throw error
    }
    await reload()
  }, [reload])

  const leaveHousehold = useCallback(async () => {
    const { error } = await supabase.functions.invoke('leave-household', { method: 'POST' })
    if (error) {
      throw error
    }
    await queryClient.resetQueries()
  }, [queryClient])

  /**
   * Renames household `id` to `name`, trimmed, then refetches. A blank or
   * overlong name is refused before any request, and a household the member
   * cannot see (no row updated) throws.
   */
  const renameHousehold = useCallback(
    async (id: string, name: string) => {
      const valid = validHouseholdName(name)
      if (valid === null) {
        throw new Error('Invalid household name')
      }
      const { data, error } = await supabase
        .from('households')
        .update({ name: valid })
        .eq('id', id)
        .select('id')
      if (error) {
        throw error
      }
      if (data.length === 0) {
        throw new Error('Household not found')
      }
      await reload()
    },
    [reload],
  )

  return {
    households: query.data ?? null,
    loading: userLoading || query.isPending,
    reload,
    createHousehold,
    joinHousehold,
    createInviteCode,
    revokeInviteCode,
    leaveHousehold,
    renameHousehold,
  }
}
