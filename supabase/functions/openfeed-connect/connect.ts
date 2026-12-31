/**
 * The connect flow, with its I/O injected so the decision logic is unit-tested
 * without a network or database. `index.ts` wires the real caller resolution,
 * openfeed client and RPCs.
 */

import { type FlowResult, openfeedFailure } from '../_shared/openfeedFailure.ts'
import { randomToken } from '../_shared/openfeed.ts'
import { openfeedReturnUrl } from '../_shared/openfeedReturn.ts'

export interface MemberOutcome {
  memberId?: string
  error?: { status: number; message: string }
}

export interface Attempt {
  memberId: string
  state: string
  codeVerifier: string
  redirectUri: string
  /** The grant being amended; `null` when a grant is being created. */
  grantId: string | null
}

export interface ConnectDeps {
  appUrl: string
  /** Resolves the caller's own member id, or an error outcome. */
  resolveMember: () => Promise<MemberOutcome>
  /** The grant behind the member's working connection; `null` when there is none. */
  activeGrant: (memberId: string) => Promise<string | null>
  /** Pushes the authorization request and returns where to send the member. */
  authorizationUrl: (attempt: Attempt) => Promise<string>
  /** Records the attempt against the member. */
  beginAttempt: (attempt: Attempt) => Promise<void>
}

/**
 * Starts connecting the caller's banks. A member with a working connection
 * amends its grant, to change which accounts they share; anyone else creates
 * one.
 */
export async function runConnect(platform: unknown, deps: ConnectDeps): Promise<FlowResult> {
  if (platform !== 'web' && platform !== 'native') {
    return { status: 400, body: { error: 'A platform is required.' } }
  }
  const outcome = await deps.resolveMember()
  if (outcome.error || !outcome.memberId) {
    const error = outcome.error ?? { status: 404, message: 'No household membership for this user' }
    return { status: error.status, body: { error: error.message } }
  }

  try {
    const attempt: Attempt = {
      memberId: outcome.memberId,
      state: randomToken(),
      codeVerifier: randomToken(),
      redirectUri: openfeedReturnUrl(deps.appUrl, platform),
      grantId: await deps.activeGrant(outcome.memberId),
    }
    const url = await deps.authorizationUrl(attempt)
    await deps.beginAttempt(attempt)
    return { status: 200, body: { url } }
  } catch (error) {
    return openfeedFailure(error, 'connection start')
  }
}
