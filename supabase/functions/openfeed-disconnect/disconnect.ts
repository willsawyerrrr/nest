/**
 * The disconnect flow, with its I/O injected so the decision logic is
 * unit-tested without a network or database. `index.ts` wires the real caller
 * resolution, RPC and openfeed client.
 */

import type { FlowResult } from '../_shared/openfeedFailure.ts'
import { log } from '../_shared/telemetry.ts'

export interface MemberOutcome {
  memberId?: string
  error?: { status: number; message: string }
}

export interface ClearedConnection {
  refreshToken: string | null
  grantId: string | null
}

export interface DisconnectDeps {
  /** Resolves the caller's own member id, or an error outcome. */
  resolveMember: () => Promise<MemberOutcome>
  /** Deletes the member's connection, tokens and openfeed data, returning what to revoke. */
  clearConnection: (memberId: string) => Promise<ClearedConnection>
  /** Revokes the grant at openfeed. */
  revoke: (refreshToken: string, grantId: string) => Promise<void>
}

/**
 * Disconnects the caller. Nest's side goes first, so a member is disconnected
 * whatever openfeed answers. `revoked` says whether openfeed ended the consent
 * too; when it is false the member ends it from their openfeed dashboard.
 */
export async function runDisconnect(deps: DisconnectDeps): Promise<FlowResult> {
  const outcome = await deps.resolveMember()
  if (outcome.error || !outcome.memberId) {
    const error = outcome.error ?? { status: 404, message: 'No household membership for this user' }
    return { status: error.status, body: { error: error.message } }
  }

  let cleared: ClearedConnection
  try {
    cleared = await deps.clearConnection(outcome.memberId)
  } catch (error) {
    log.error('openfeed disconnect failed:', error)
    return { status: 500, body: { error: 'Failed to disconnect.' } }
  }

  let revoked = false
  if (cleared.refreshToken && cleared.grantId) {
    try {
      await deps.revoke(cleared.refreshToken, cleared.grantId)
      revoked = true
    } catch (error) {
      log.warn('openfeed grant not revoked:', error)
    }
  }
  return { status: 200, body: { connected: false, revoked } }
}
