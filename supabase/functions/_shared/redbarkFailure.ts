import { RedbarkApiError } from './redbark.ts'
import { log } from './telemetry.ts'

/** The stable error codes a failed Redbark call is reported to clients as. */
export type RedbarkFailureCode = 'bank_connections_unavailable' | 'redbark_unavailable'

const FAILURES: Record<RedbarkFailureCode, { status: number; error: string }> = {
  bank_connections_unavailable: {
    status: 503,
    error: 'Bank connections are unavailable right now. Try again later.',
  },
  redbark_unavailable: {
    status: 502,
    error: 'Redbark is unavailable right now. Try again shortly.',
  },
}

/**
 * Classifies a Redbark failure: `bank_connections_unavailable` when Redbark
 * refuses Nest's own account (a rejected key, or a plan without API access),
 * which only the operator can fix, or `redbark_unavailable` for anything else.
 */
export function redbarkFailureCode(error: unknown): RedbarkFailureCode {
  const refused = error instanceof RedbarkApiError &&
    (error.code === 'plan_upgrade_required' || error.status === 401 || error.status === 403)
  return refused ? 'bank_connections_unavailable' : 'redbark_unavailable'
}

/**
 * Maps a failed Redbark call to our own `{ code, error }` response, logging the
 * upstream detail (status, body, request id) server-side. Nothing from the
 * upstream response reaches the client: `error` is fixed copy per `code`.
 * `action` names the step that failed, for the log line.
 */
export function redbarkFailure(
  error: unknown,
  action: string,
): { status: number; body: { code: RedbarkFailureCode; error: string } } {
  log.error(`Redbark ${action} failed:`, error)
  const code = redbarkFailureCode(error)
  const { status, error: message } = FAILURES[code]
  return { status, body: { code, error: message } }
}
