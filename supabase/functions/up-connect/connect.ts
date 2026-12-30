/**
 * The connect flow, with its I/O injected so the decision logic is unit-tested
 * without a network or database. `index.ts` wires the real Up ping, member
 * resolution, Vault store, and webhook registration; the ordering here (validate
 * the request and the token before resolving the member or writing anything) is the
 * security-relevant part.
 */

import { log } from '../_shared/telemetry.ts'
import { historyStart, parseHistoryRange } from '../_shared/upHistory.ts'

export interface FlowResult {
  status: number
  body: Record<string, unknown>
}

export interface MemberOutcome {
  memberId?: string
  error?: { status: number; message: string }
}

export interface ConnectDeps {
  /** True when Up accepts the token. */
  validateToken: (token: string) => Promise<boolean>
  /** Resolves the caller's own member id, or an error outcome. */
  resolveMember: () => Promise<MemberOutcome>
  /** The timezone of the member's household. */
  timeZoneFor: (memberId: string) => Promise<string>
  /** Stores the token and where the member's history starts; true on success. */
  storeToken: (memberId: string, token: string, historyStart: Date) => Promise<boolean>
  /** Registers the member's Up webhook with the stored token; may throw. */
  registerWebhook: (memberId: string, token: string) => Promise<void>
}

/** Trims a raw body value to a token string, or empty when absent/ill-typed. */
export function normaliseToken(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : ''
}

/**
 * Validates `rawToken` with Up, stores it for the caller's member with the
 * instant `rawHistory` (a `HistoryRange` code) reaches back to, fixed from this
 * moment, then registers their webhook. No `rawHistory` is the default range; an
 * unknown one is refused before any I/O. Registration is best effort: a failure
 * is logged and the connection stands, since `up-sync` registers for a connected
 * member lacking a webhook and the poll covers the gap meanwhile.
 */
export async function runConnect(
  rawToken: unknown,
  rawHistory: unknown,
  deps: ConnectDeps,
): Promise<FlowResult> {
  const token = normaliseToken(rawToken)
  if (!token) {
    return { status: 400, body: { error: 'A token is required.' } }
  }

  const range = parseHistoryRange(rawHistory)
  if (!range) {
    return { status: 400, body: { error: 'Choose how far back to sync.' } }
  }

  // Validate with Up before the token is ever stored or a member resolved.
  if (!(await deps.validateToken(token))) {
    return {
      status: 400,
      body: { error: 'That token was rejected by Up. Check it and try again.' },
    }
  }

  const outcome = await deps.resolveMember()
  if (outcome.error || !outcome.memberId) {
    const error = outcome.error ?? { status: 404, message: 'No household membership for this user' }
    return { status: error.status, body: { error: error.message } }
  }

  const start = historyStart(range, new Date(), await deps.timeZoneFor(outcome.memberId))
  if (!(await deps.storeToken(outcome.memberId, token, start))) {
    return { status: 500, body: { error: 'Failed to store the token.' } }
  }

  try {
    await deps.registerWebhook(outcome.memberId, token)
  } catch (error) {
    log.error(`Up webhook registration failed for member ${outcome.memberId}:`, error)
  }

  return { status: 200, body: { connected: true } }
}
