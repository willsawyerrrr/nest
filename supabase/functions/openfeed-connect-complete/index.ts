/**
 * Complete a return from openfeed for the caller's own member. JWT-verified:
 * the caller is resolved to their own member from the Authorization JWT (never
 * the body), and only that member's own attempt can be completed.
 *
 * Takes the parameters openfeed returned the member with and answers
 * `{ status }`: `connected`, `consent_required` with the `url` to open next, or
 * `declined`. Reading the accounts is the client's job: call `openfeed-sync`
 * once connected.
 */

import { OpenfeedClient, openfeedConfig } from '../_shared/openfeed.ts'
import { openfeedFailureResponse } from '../_shared/openfeedFailure.ts'
import { handlePreflight, json, requirePost } from '../_shared/http.ts'
import { resolveMemberWithAdmin } from '../_shared/caller.ts'
import { log, withTelemetry } from '../_shared/telemetry.ts'
import { runComplete } from './complete.ts'

Deno.serve(withTelemetry('openfeed-connect-complete', async (request) => {
  const preflight = handlePreflight(request)
  if (preflight) return preflight
  const methodError = requirePost(request)
  if (methodError) return methodError

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return json({ error: 'Invalid JSON body' }, 400)
  }

  const config = openfeedConfig()
  if (!config) {
    log.error('openfeed is not configured')
    const failure = openfeedFailureResponse('bank_connections_unavailable')
    return json(failure.body, failure.status)
  }
  const client = new OpenfeedClient(config)
  const { resolveMember, admin } = resolveMemberWithAdmin(request)

  /** Runs an RPC, throwing on failure. */
  const rpc = async (name: string, args: Record<string, unknown>) => {
    const { data, error } = await admin().rpc(name, args)
    if (error) throw new Error(`${name} failed: ${error.message}`)
    return data
  }

  const result = await runComplete(body, {
    resolveMember,
    takeAuthorization: async (memberId, state) => {
      const rows = await rpc('take_openfeed_authorization', {
        p_member_id: memberId,
        p_state: state,
      })
      const row = rows?.[0]
      return row
        ? {
          codeVerifier: row.code_verifier,
          redirectUri: row.redirect_uri,
          replacesGrantId: row.replaces_grant_id,
        }
        : null
    },
    exchangeCode: (code, authorization) =>
      client.exchangeCode(code, authorization.codeVerifier, authorization.redirectUri),
    holdConsent: async (memberId, refreshToken) => {
      await rpc('hold_openfeed_consent', { p_member_id: memberId, p_refresh_token: refreshToken })
    },
    consentUrl: (redirectUri) => client.consentUrl(redirectUri),
    takeConsent: (memberId) => rpc('take_openfeed_consent', { p_member_id: memberId }),
    refresh: (refreshToken) => client.refresh(refreshToken),
    storeConnection: async (memberId, refreshToken, grantId) => {
      await rpc('store_openfeed_connection', {
        p_member_id: memberId,
        p_refresh_token: refreshToken,
        p_grant_id: grantId,
      })
    },
  })

  return json(result.body, result.status)
}))
