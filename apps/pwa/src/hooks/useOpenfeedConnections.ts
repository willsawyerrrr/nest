import { useCallback, useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useHouseholdId } from '../components/HouseholdProvider'
import type { Tables } from '../lib/database.types'
import { functionFailureCode } from '../lib/functionFailure'
import { takeOpenfeedReturn } from '../lib/openfeedReturn'
import { supabase } from '../lib/supabase'
import { useHouseholdQuery, type HouseholdQuery } from './useCollection'

/** The `openfeed_connection` columns members may read; the grant and sync lease are withheld. */
const COLUMNS =
  'member_id, status, institution_names, balances_unavailable, last_synced_at, created_at, updated_at'

export type OpenfeedConnection = Omit<
  Tables<'openfeed_connection'>,
  'grant_id' | 'lease_id' | 'lease_expires_at'
>

/** Where an attempt to connect through openfeed, or a disconnection, ended. */
export type OpenfeedResult =
  | { status: 'connected' }
  | { status: 'declined' }
  | { status: 'failed'; code: string | null }
  /** Disconnected in Nest while the consent stands at openfeed. */
  | { status: 'consent_remains' }

export interface UseOpenfeedConnectionsResult {
  /** The household's openfeed connections, one per connected member. */
  connections: OpenfeedConnection[] | null
  busy: boolean
  /** The outcome of the last attempt or disconnection, until dismissed. */
  result: OpenfeedResult | null
  /** Sends the member to openfeed to connect, or to change what they share. */
  connect: () => Promise<void>
  /** Disconnects the signed-in member. */
  disconnect: () => Promise<void>
  dismissResult: () => void
}

/**
 * Reads the household's openfeed connections, without taking openfeed's answer
 * from the address as {@link useOpenfeedConnections} does.
 */
export function useOpenfeedConnectionList(): HouseholdQuery<OpenfeedConnection[]> {
  const householdId = useHouseholdId()
  return useHouseholdQuery(['openfeed_connection', householdId], async () => {
    const { data, error } = await supabase.from('openfeed_connection').select(COLUMNS)
    if (error) {
      throw error
    }
    return data
  })
}

/**
 * Loads the household's openfeed connections and drives connecting and
 * disconnecting. Connecting leaves the page for openfeed, which returns the member
 * here with its answer in the address: on mount the hook takes it, passes it to
 * `openfeed-connect-complete`, and either goes on to openfeed's consent page, which
 * returns the same way, or syncs the shared accounts.
 */
export function useOpenfeedConnections(): UseOpenfeedConnectionsResult {
  const householdId = useHouseholdId()
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<OpenfeedResult | null>(null)

  const { data, reload } = useOpenfeedConnectionList()

  const refresh = useCallback(
    () =>
      Promise.all([
        reload(),
        queryClient.invalidateQueries({ queryKey: ['accounts_with_balance', householdId] }),
        queryClient.invalidateQueries({ queryKey: ['account_directory', householdId] }),
      ]),
    [reload, queryClient, householdId],
  )

  /** Runs `step` as busy, showing its failure. Stays busy when `step` answers that it left the page. */
  const run = useCallback(async (step: () => Promise<boolean>) => {
    setBusy(true)
    setResult(null)
    try {
      if (await step()) {
        return
      }
    } catch (error) {
      setResult({ status: 'failed', code: await functionFailureCode(error as Error) })
    }
    setBusy(false)
  }, [])

  const connect = useCallback(
    () =>
      run(async () => {
        const { data, error } = await supabase.functions.invoke('openfeed-connect', {
          body: { platform: 'web' },
        })
        if (error) {
          throw error
        }
        window.location.href = data.url
        return true
      }),
    [run],
  )

  useEffect(() => {
    const returned = takeOpenfeedReturn()
    if (!returned) {
      return
    }
    void run(async () => {
      const { data, error } = await supabase.functions.invoke('openfeed-connect-complete', {
        body: returned,
      })
      if (error) {
        throw error
      }
      if (data.status === 'consent_required') {
        window.location.href = data.url
        return true
      }
      setResult({ status: data.status })
      if (data.status === 'connected') {
        await supabase.functions.invoke('openfeed-sync', { body: {} })
        await refresh()
      }
      return false
    })
    // Runs once on mount, on the answer the page was opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const disconnect = useCallback(
    () =>
      run(async () => {
        const { data, error } = await supabase.functions.invoke('openfeed-disconnect', { body: {} })
        if (error) {
          throw error
        }
        if (!data.revoked) {
          setResult({ status: 'consent_remains' })
        }
        await refresh()
        return false
      }),
    [run, refresh],
  )

  const dismissResult = useCallback(() => setResult(null), [])

  return { connections: data ?? null, busy, result, connect, disconnect, dismissResult }
}
