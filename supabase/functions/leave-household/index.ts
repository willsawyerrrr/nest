/**
 * Leave the caller's household. JWT-verified: `leave_household` runs as the
 * caller, so it acts on their own member alone, and moves their data into a new
 * household of their own. Their stored files are then moved to the new
 * household's Storage prefix with the service role, since the old prefix is no
 * longer theirs to reach.
 */

import { resolveCaller } from '../_shared/caller.ts'
import { handlePreflight, json, requirePost } from '../_shared/http.ts'
import { type LeaveResult, runLeave } from './leave.ts'
import { log, withTelemetry } from '../_shared/telemetry.ts'

Deno.serve(withTelemetry('leave-household', async (request) => {
  const preflight = handlePreflight(request)
  if (preflight) return preflight
  const methodError = requirePost(request)
  if (methodError) return methodError

  const resolved = await resolveCaller(request)
  if ('error' in resolved) {
    return json({ error: resolved.error.message }, resolved.error.status)
  }
  const { admin, asUser } = resolved.caller

  const result = await runLeave({
    leave: async () => {
      const { data, error } = await asUser.rpc('leave_household')
      if (!error) return { result: data as LeaveResult }
      if (error.message === 'household_sole_member' || error.message === 'not_a_member') {
        return { code: error.message }
      }
      log.error('leave_household failed:', error.message)
      return { code: 'leave_failed' }
    },
    move: async (file) => {
      const { error } = await admin.storage.from(file.bucket).move(file.from, file.to)
      if (error) log.error(`Storage move failed: ${error.message}`)
      return !error
    },
  })

  return json(result.body, result.status)
}))
