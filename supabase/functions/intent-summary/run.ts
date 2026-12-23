/**
 * The `intent-summary` flow with its I/O injected, so the shape — resolve the
 * caller's household, load its rows, reconcile the buffer — is unit-tested
 * without a database. `index.ts` wires the real service-role reads.
 *
 * It answers one question: the household's after-saving buffer over its current
 * pay cycle, the exact figure the Summary shows on screen, computed by the shared
 * {@link summariseHouseholdFromRows}.
 */

import { type BudgetSummaryBundle, summariseHouseholdFromRows } from '@nest/household'
import { amountIn, localIsoDate, type PayCycle, payCyclePeriod } from '@nest/plan'
import type { CallerError } from '../_shared/caller.ts'

export interface IntentSummaryDeps {
  /** Resolves the caller's household from their JWT, or the error to return. */
  resolveHousehold: () => Promise<{ householdId: string } | { error: CallerError }>
  /** Loads every row the buffer reads for the household. */
  loadBundle: (householdId: string) => Promise<BudgetSummaryBundle>
  /** Loads the household's pay cycle history. */
  loadPayCycles: (householdId: string) => Promise<readonly PayCycle[]>
  now: () => Date
}

export interface IntentSummaryResult {
  status: number
  body: unknown
}

export async function runIntentSummary(deps: IntentSummaryDeps): Promise<IntentSummaryResult> {
  const resolved = await deps.resolveHousehold()
  if ('error' in resolved) {
    return { status: resolved.error.status, body: { error: resolved.error.message } }
  }
  const [bundle, cycles] = await Promise.all([
    deps.loadBundle(resolved.householdId),
    deps.loadPayCycles(resolved.householdId),
  ])
  const now = deps.now()
  const { afterSaving } = summariseHouseholdFromRows(bundle, now)
  const { cadence } = payCyclePeriod(cycles, [], localIsoDate(now, bundle.timeZone))
  return {
    status: 200,
    body: {
      fortnightlyAfterSavingCents: afterSaving.fortnightlyCents,
      cadence,
      afterSavingCents: amountIn(afterSaving, cadence),
    },
  }
}
