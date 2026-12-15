/**
 * Serves one budget line's planned amount to a signed-in native client — the
 * iOS App Intent behind "how much is budgeted for groceries". JWT-verified (the
 * default, so no `config.toml` entry): the caller is resolved from their
 * Authorization JWT via `_shared/caller.ts`, then one `members` read gives their
 * household. The budget lines load on a service-role client — the planned budget
 * is household-wide, past any per-account balance-privacy boundary — the same
 * loader the fortnightly-buffer path uses.
 *
 * Request: `POST` with a `Bearer` Supabase access token and `{ query: string }`.
 * Response: `{ match: Line | null, lines: Line[], names: string[] }` where
 *   `Line` is `{ id, name, amountCents, frequency, intervalCount,
 *   fortnightlyCents, annualCents }`. An empty `query` yields no match and every
 *   line in `lines`.
 */

import { localIsoDate } from '@nest/plan'
import type { SupabaseClient } from '@supabase/supabase-js'
import { resolveCaller } from '../_shared/caller.ts'
import { readHouseholdTable } from '../_shared/householdBuffer.ts'
import { handlePreflight, json, requirePost } from '../_shared/http.ts'
import { type BudgetLineRow, runBudgetLine } from './run.ts'
import { withTelemetry } from '../_shared/telemetry.ts'

Deno.serve(withTelemetry('budget-line', async (request) => {
  const preflight = handlePreflight(request)
  if (preflight) return preflight
  const methodError = requirePost(request)
  if (methodError) return methodError

  // A missing or unparseable body leaves the query empty; the response then
  // lists the household's budget line names with no match.
  let query = ''
  try {
    const body = (await request.json()) as { query?: unknown }
    if (typeof body.query === 'string') {
      query = body.query
    }
  } catch {
    // Empty query; handled above.
  }

  // Captured by resolveHousehold and reused for the budget-line load.
  let admin: SupabaseClient | null = null

  const result = await runBudgetLine({
    query,
    resolveHousehold: async () => {
      const resolved = await resolveCaller(request)
      if ('error' in resolved) {
        return { error: resolved.error }
      }
      admin = resolved.caller.admin
      const { data, error } = await admin
        .from('members')
        .select('household_id')
        .eq('id', resolved.caller.memberId)
        .maybeSingle()
      if (error) {
        return { error: { status: 500, message: 'Could not resolve household' } }
      }
      if (!data) {
        return { error: { status: 404, message: 'No household membership for this user' } }
      }
      return { householdId: data.household_id as string, memberId: resolved.caller.memberId }
    },
    loadBudgetLines: async (householdId) =>
      (await readHouseholdTable(admin!, householdId, 'budget_line')) as BudgetLineRow[],
    today: async (householdId) => {
      const { data, error } = await admin!.from('households').select('timezone').eq(
        'id',
        householdId,
      )
        .maybeSingle()
      if (error) throw new Error(`Failed to read households: ${error.message}`)
      if (!data) throw new Error(`No household ${householdId}`)
      return localIsoDate(new Date(), data.timezone as string)
    },
  })

  return json(result.body, result.status)
}))
