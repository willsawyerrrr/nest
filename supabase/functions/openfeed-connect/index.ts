/**
 * Start connecting the caller's banks through openfeed. JWT-verified: the
 * caller is resolved to their own member from the Authorization JWT (never the
 * body).
 *
 * Takes `{ platform: 'web' | 'native' }`, pushes an authorization request to
 * openfeed and returns `{ url }` to send the member to. The attempt's state and
 * PKCE verifier are kept server-side against the member for 30 minutes;
 * `openfeed-connect-complete` consumes them.
 */

import { OpenfeedClient, openfeedConfig } from '../_shared/openfeed.ts'
import { openfeedFailureResponse } from '../_shared/openfeedFailure.ts'
import { handlePreflight, json, requirePost } from '../_shared/http.ts'
import { resolveMemberWithAdmin } from '../_shared/caller.ts'
import { log, withTelemetry } from '../_shared/telemetry.ts'
import { runConnect } from './connect.ts'

Deno.serve(withTelemetry('openfeed-connect', async (request) => {
  const preflight = handlePreflight(request)
  if (preflight) return preflight
  const methodError = requirePost(request)
  if (methodError) return methodError

  let body: { platform?: unknown }
  try {
    body = await request.json()
  } catch {
    return json({ error: 'Invalid JSON body' }, 400)
  }

  const config = openfeedConfig()
  const appUrl = Deno.env.get('PWA_APP_URL')
  if (!config || !appUrl) {
    log.error('openfeed is not configured')
    const failure = openfeedFailureResponse('bank_connections_unavailable')
    return json(failure.body, failure.status)
  }
  const client = new OpenfeedClient(config)
  const { resolveMember, admin } = resolveMemberWithAdmin(request)

  const result = await runConnect(body?.platform, {
    appUrl,
    resolveMember,
    activeGrant: async (memberId) => {
      const { data, error } = await admin()
        .from('openfeed_connection')
        .select('grant_id')
        .eq('member_id', memberId)
        .neq('status', 'needs_reconnect')
        .maybeSingle()
      if (error) throw new Error(`Failed to read the openfeed connection: ${error.message}`)
      return (data?.grant_id as string | null | undefined) ?? null
    },
    authorizationUrl: (attempt) => client.authorizationUrl(attempt),
    beginAttempt: async (attempt) => {
      const { error } = await admin().rpc('begin_openfeed_connection', {
        p_member_id: attempt.memberId,
        p_state: attempt.state,
        p_code_verifier: attempt.codeVerifier,
        p_redirect_uri: attempt.redirectUri,
        p_replaces_grant_id: attempt.grantId,
      })
      if (error) throw new Error(`Failed to record the connection attempt: ${error.message}`)
    },
  })

  return json(result.body, result.status)
}))
