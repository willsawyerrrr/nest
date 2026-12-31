/**
 * The connect-complete flow, with its I/O injected so the decision logic is
 * unit-tested without a network or database. `index.ts` wires the real caller
 * resolution, openfeed client and RPCs.
 *
 * openfeed returns the member twice at most. First with an authorization code:
 * a member who has shared accounts with Nest before gets a token carrying their
 * grant and is connected. Otherwise their token is held while openfeed's
 * consent page asks which accounts to share, and the second return names the
 * new grant, which a token refresh must carry.
 */

import {
  type FlowResult,
  openfeedFailure,
  openfeedFailureResponse,
} from '../_shared/openfeedFailure.ts'
import { OPENFEED_ISSUER, type OpenfeedTokens } from '../_shared/openfeed.ts'
import { log } from '../_shared/telemetry.ts'

export interface MemberOutcome {
  memberId?: string
  error?: { status: number; message: string }
}

export interface Authorization {
  codeVerifier: string
  redirectUri: string
  /** The grant the member set out to amend; `null` when creating one. */
  replacesGrantId: string | null
}

export interface CompleteDeps {
  /** Resolves the caller's own member id, or an error outcome. */
  resolveMember: () => Promise<MemberOutcome>
  /** Consumes the member's attempt when `state` matches it; `null` otherwise. */
  takeAuthorization: (memberId: string, state: string) => Promise<Authorization | null>
  exchangeCode: (code: string, authorization: Authorization) => Promise<OpenfeedTokens>
  /** Holds the refresh token while the member picks accounts. */
  holdConsent: (memberId: string, refreshToken: string) => Promise<void>
  /** The page where the member picks accounts, returning to `redirectUri`. */
  consentUrl: (redirectUri: string) => string
  /** Consumes the held refresh token; `null` when there is none. */
  takeConsent: (memberId: string) => Promise<string | null>
  refresh: (refreshToken: string) => Promise<OpenfeedTokens>
  storeConnection: (memberId: string, refreshToken: string, grantId: string) => Promise<void>
}

/** Longest value openfeed's return parameters are accepted at. */
const MAX_PARAM_LENGTH = 4096

/** A non-empty string parameter of a sane length, or `null`. */
function param(body: Record<string, unknown>, name: string): string | null {
  const value = body[name]
  return typeof value === 'string' && value && value.length <= MAX_PARAM_LENGTH ? value : null
}

/**
 * Completes one return from openfeed, given the parameters it returned with:
 * `{ code, state, iss }` or `{ error, state }` from sign-in, or
 * `{ grantId, consented }` from the consent page. Answers `connected`,
 * `consent_required` with the page to open next, or `declined`.
 */
export async function runComplete(raw: unknown, deps: CompleteDeps): Promise<FlowResult> {
  const body = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const state = param(body, 'state')
  const consented = param(body, 'consented')
  if (!state && !consented) {
    return { status: 400, body: { error: 'The parameters openfeed returned are required.' } }
  }

  const outcome = await deps.resolveMember()
  if (outcome.error || !outcome.memberId) {
    const error = outcome.error ?? { status: 404, message: 'No household membership for this user' }
    return { status: error.status, body: { error: error.message } }
  }

  try {
    return state
      ? await completeAuthorization(outcome.memberId, state, body, deps)
      : await completeConsent(outcome.memberId, consented === 'true', body, deps)
  } catch (error) {
    return openfeedFailure(error, 'connection completion')
  }
}

async function completeAuthorization(
  memberId: string,
  state: string,
  body: Record<string, unknown>,
  deps: CompleteDeps,
): Promise<FlowResult> {
  const refusal = param(body, 'error')
  const code = param(body, 'code')
  if (!refusal && (!code || param(body, 'iss') !== OPENFEED_ISSUER)) {
    log.error('openfeed returned no code, or one from another issuer')
    return openfeedFailureResponse('connection_failed')
  }

  const authorization = await deps.takeAuthorization(memberId, state)
  if (!authorization) return openfeedFailureResponse('connection_expired')
  if (refusal === 'access_denied') return declined()
  if (refusal || !code) {
    log.error('openfeed refused the authorization request')
    return openfeedFailureResponse('connection_failed')
  }

  const tokens = await deps.exchangeCode(code, authorization)
  if (!tokens.refreshToken) {
    log.error('openfeed issued no refresh token')
    return openfeedFailureResponse('connection_failed')
  }
  if (!tokens.grantId) {
    await deps.holdConsent(memberId, tokens.refreshToken)
    return {
      status: 200,
      body: { status: 'consent_required', url: deps.consentUrl(authorization.redirectUri) },
    }
  }
  if (authorization.replacesGrantId && authorization.replacesGrantId !== tokens.grantId) {
    log.error('openfeed returned a grant other than the one being changed')
    return openfeedFailureResponse('connection_failed')
  }
  await deps.storeConnection(memberId, tokens.refreshToken, tokens.grantId)
  return connected()
}

async function completeConsent(
  memberId: string,
  consented: boolean,
  body: Record<string, unknown>,
  deps: CompleteDeps,
): Promise<FlowResult> {
  const held = await deps.takeConsent(memberId)
  if (!consented) return declined()
  if (!held) return openfeedFailureResponse('connection_expired')

  const tokens = await deps.refresh(held)
  if (!tokens.grantId || tokens.grantId !== param(body, 'grantId')) {
    log.error('openfeed returned a token without the grant the member gave')
    return openfeedFailureResponse('connection_failed')
  }
  await deps.storeConnection(memberId, tokens.refreshToken ?? held, tokens.grantId)
  return connected()
}

const connected = (): FlowResult => ({ status: 200, body: { status: 'connected' } })
const declined = (): FlowResult => ({ status: 200, body: { status: 'declined' } })
