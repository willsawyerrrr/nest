/**
 * Disconnect the caller's openfeed connection. JWT-verified: the caller is
 * resolved to their own member from the Authorization JWT (never the body), so
 * a member can only disconnect themselves.
 *
 * Deletes the connection, its tokens and the data it supplied, then revokes the
 * grant at openfeed, which works only once openfeed has assigned Nest the
 * revoke scope. Answers `{ connected: false, revoked }`.
 */

import { OpenfeedClient, openfeedConfig } from '../_shared/openfeed.ts'
import { handlePreflight, json, requirePost } from '../_shared/http.ts'
import { resolveMemberWithAdmin } from '../_shared/caller.ts'
import { withTelemetry } from '../_shared/telemetry.ts'
import { runDisconnect } from './disconnect.ts'

Deno.serve(withTelemetry('openfeed-disconnect', async (request) => {
  const preflight = handlePreflight(request)
  if (preflight) return preflight
  const methodError = requirePost(request)
  if (methodError) return methodError

  const { resolveMember, admin } = resolveMemberWithAdmin(request)

  const result = await runDisconnect({
    resolveMember,
    clearConnection: async (memberId) => {
      const { data, error } = await admin().rpc('clear_openfeed_connection', {
        p_member_id: memberId,
      })
      if (error) throw new Error(`Failed to clear the openfeed connection: ${error.message}`)
      return {
        refreshToken: data?.[0]?.refresh_token ?? null,
        grantId: data?.[0]?.grant_id ?? null,
      }
    },
    revoke: async (refreshToken, grantId) => {
      const config = openfeedConfig()
      if (!config) throw new Error('openfeed is not configured')
      const client = new OpenfeedClient(config)
      const { accessToken } = await client.refresh(refreshToken)
      await client.revokeGrant(accessToken, grantId)
    },
  })

  return json(result.body, result.status)
}))
