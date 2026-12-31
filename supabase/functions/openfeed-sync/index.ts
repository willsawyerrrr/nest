/**
 * openfeed bank sync poll. Two callers reach it:
 *
 * - A member's manual refresh carries their user Authorization JWT. The caller
 *   is resolved from that JWT (never the body) and the run is scoped to their
 *   household's connections.
 * - The hourly `pg_cron` schedule invokes it with the service-role key and no
 *   user, syncing every connection and clearing expired connection attempts.
 *
 * See `sync.ts` for what a sync does. Every write goes through a
 * `service_role`-only RPC that checks the sync still holds the connection.
 */

import { createClient } from '@supabase/supabase-js'
import { OpenfeedClient, openfeedConfig } from '../_shared/openfeed.ts'
import { openfeedFailureResponse } from '../_shared/openfeedFailure.ts'
import { handlePreflight, json, requirePost } from '../_shared/http.ts'
import { resolveCaller } from '../_shared/caller.ts'
import { log, withTelemetry } from '../_shared/telemetry.ts'
import { isServiceRoleToken } from '../up-sync/auth.ts'
import { runSync } from './sync.ts'

Deno.serve(withTelemetry('openfeed-sync', async (request) => {
  const preflight = handlePreflight(request)
  if (preflight) return preflight
  const methodError = requirePost(request)
  if (methodError) return methodError

  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!supabaseUrl || !serviceRoleKey) {
    return json({ error: 'Service-role credentials not configured' }, 500)
  }

  const bearer = (request.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  let householdId: string | null = null
  if (!isServiceRoleToken(bearer)) {
    const resolved = await resolveCaller(request)
    if ('error' in resolved) {
      return json({ error: resolved.error.message }, resolved.error.status)
    }
    const { data, error } = await resolved.caller.admin
      .from('members')
      .select('household_id')
      .eq('id', resolved.caller.memberId)
      .maybeSingle()
    if (error || !data) {
      return json({ error: 'Could not resolve household' }, 500)
    }
    householdId = data.household_id as string
  }

  // Service-role client bypasses RLS; used only for trusted server-side sync.
  const supabase = createClient(supabaseUrl, serviceRoleKey)
  /** Runs an RPC, throwing on failure. */
  const rpc = async (name: string, args: Record<string, unknown> = {}) => {
    const { data, error } = await supabase.rpc(name, args)
    if (error) throw new Error(`${name} failed: ${error.message}`)
    return data
  }

  let query = supabase
    .from('openfeed_connection')
    .select('member_id, members!inner(household_id)')
    .neq('status', 'needs_reconnect')
  if (householdId) query = query.eq('members.household_id', householdId)
  const { data: connections, error } = await query
  if (error) {
    log.error('Failed to list openfeed connections:', error.message)
    return json({ error: 'Could not list connections' }, 500)
  }
  if (!householdId) await rpc('clear_expired_openfeed_attempts')
  if (connections.length === 0) return json({ connections: 0, accounts: 0 })

  const config = openfeedConfig()
  if (!config) {
    log.error('openfeed is not configured')
    const failure = openfeedFailureResponse('bank_connections_unavailable')
    return json(failure.body, failure.status)
  }
  const client = new OpenfeedClient(config)

  const result = await runSync({
    listMembers: () => Promise.resolve(connections.map((row) => row.member_id as string)),
    claim: async (memberId) => {
      const row = (await rpc('claim_openfeed_connection', { p_member_id: memberId }))?.[0]
      return row
        ? {
          leaseId: row.lease_id,
          refreshToken: row.refresh_token,
          grantId: row.grant_id,
          memberName: row.member_name,
        }
        : null
    },
    refresh: (refreshToken) => client.refresh(refreshToken),
    rotateToken: (memberId, leaseId, refreshToken) =>
      rpc('rotate_openfeed_token', {
        p_member_id: memberId,
        p_lease_id: leaseId,
        p_refresh_token: refreshToken,
      }),
    listAccounts: (accessToken) => client.listAccounts(accessToken),
    getBalance: (accessToken, accountId) => client.getBalance(accessToken, accountId),
    save: (memberId, leaseId, accounts, institutionNames) =>
      rpc('save_openfeed_accounts', {
        p_member_id: memberId,
        p_lease_id: leaseId,
        p_accounts: accounts,
        p_institution_names: institutionNames,
      }),
    end: async (memberId, leaseId, outcome) => {
      await rpc('end_openfeed_sync', {
        p_member_id: memberId,
        p_lease_id: leaseId,
        p_outcome: outcome,
      })
    },
  })

  return json(result)
}))
