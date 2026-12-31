import { OpenfeedError } from './openfeed.ts'
import { log } from './telemetry.ts'

/** The stable error codes a failed openfeed connection step is reported to clients as. */
export type OpenfeedFailureCode =
  | 'bank_connections_unavailable'
  | 'connection_expired'
  | 'connection_failed'
  | 'openfeed_unavailable'

const FAILURES: Record<OpenfeedFailureCode, { status: number; error: string }> = {
  bank_connections_unavailable: {
    status: 503,
    error: 'Bank connections are unavailable right now. Try again later.',
  },
  connection_expired: {
    status: 409,
    error: 'That connection attempt has expired. Connect your bank again.',
  },
  connection_failed: {
    status: 409,
    error: 'Your bank wasn’t connected. Try again.',
  },
  openfeed_unavailable: {
    status: 502,
    error: 'openfeed is unavailable right now. Try again shortly.',
  },
}

export interface FlowResult {
  status: number
  body: Record<string, unknown>
}

/** The `{ code, error }` response for `code`, its copy fixed per code. */
export function openfeedFailureResponse(code: OpenfeedFailureCode): FlowResult {
  const { status, error } = FAILURES[code]
  return { status, body: { code, error } }
}

/**
 * Classifies a failed openfeed call: `connection_failed` when openfeed refused
 * the member's code or token, `bank_connections_unavailable` when it refused
 * Nest itself or Nest is out of credit, which only the operator can fix, or
 * `openfeed_unavailable` for anything else.
 */
export function openfeedFailureCode(error: unknown): OpenfeedFailureCode {
  if (!(error instanceof OpenfeedError)) return 'openfeed_unavailable'
  if (error.tokenRefused) return 'connection_failed'
  const status = error.status
  const refused = status !== null && status >= 400 && status < 500 && status !== 429
  return refused ? 'bank_connections_unavailable' : 'openfeed_unavailable'
}

/**
 * Maps a failed openfeed call to our own `{ code, error }` response, logging
 * the status and code openfeed gave. `action` names the step that failed, for
 * the log line.
 */
export function openfeedFailure(error: unknown, action: string): FlowResult {
  log.error(`openfeed ${action} failed:`, error)
  return openfeedFailureResponse(openfeedFailureCode(error))
}
