/**
 * Connect a member's Up personal access token. JWT-verified: the caller is
 * resolved to their own member from the Authorization JWT (never the body), so a
 * member can only connect their own token.
 *
 * Takes `{ token, history }`, validates the token against Up
 * (`UpClient.ping()`), and on success stores it encrypted in Supabase Vault via
 * the service-role-only `store_up_token` RPC, with the instant `history` (how far
 * back to sync, see `_shared/upHistory.ts`) reaches back to. The token is never
 * returned to the client. It then registers the member's Up webhook (see
 * `_shared/upWebhook.ts`).
 */

import { UpClient } from '../_shared/up.ts'
import { handlePreflight, json, requirePost } from '../_shared/http.ts'
import { resolveMemberWithAdmin } from '../_shared/caller.ts'
import { registerWithUp } from '../_shared/upWebhook.ts'
import { runConnect } from './connect.ts'
import { log, withTelemetry } from '../_shared/telemetry.ts'

Deno.serve(withTelemetry('up-connect', async (request) => {
  const preflight = handlePreflight(request)
  if (preflight) return preflight
  const methodError = requirePost(request)
  if (methodError) return methodError

  let body: { token?: unknown; history?: unknown }
  try {
    body = await request.json()
  } catch {
    return json({ error: 'Invalid JSON body' }, 400)
  }

  // Captured from member resolution so storeToken can reuse the service client.
  const { resolveMember, admin } = resolveMemberWithAdmin(request)

  const result = await runConnect(body.token, body.history, {
    validateToken: (token) => new UpClient(token).ping(),
    resolveMember,
    timeZoneFor: async (memberId) => {
      const { data, error } = await admin()
        .from('members')
        .select('households(timezone)')
        .eq('id', memberId)
        .single<{ households: { timezone: string } }>()
      if (error) throw new Error(`Failed to read the household timezone: ${error.message}`)
      return data.households.timezone
    },
    storeToken: async (memberId, token, historyStart) => {
      const { error } = await admin().rpc('store_up_token', {
        p_member_id: memberId,
        p_token: token,
        p_history_start: historyStart.toISOString(),
      })
      return !error
    },
    registerWebhook: async (memberId, token) => {
      const outcome = await registerWithUp(admin(), Deno.env.get('SUPABASE_URL')!, memberId, token)
      if (outcome === 'cap_reached') {
        log.error(`Up webhook cap reached for member ${memberId}; none registered`)
      }
    },
  })

  return json(result.body, result.status)
}))
