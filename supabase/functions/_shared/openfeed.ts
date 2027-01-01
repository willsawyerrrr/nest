/**
 * Typed client for openfeed (https://openfeed.au): its OAuth server and its
 * Consumer Data Right sharing API. Every request runs server-side: PAR with
 * PKCE S256, `private_key_jwt` client authentication, and DPoP-bound tokens,
 * all signed PS256 with WebCrypto. Errors and logs carry a request label, never
 * a token, assertion or account id.
 */

export const OPENFEED_ISSUER = 'https://auth.openfeed.au'
export const OPENFEED_API_URL = 'https://api.openfeed.au'
export const OPENFEED_CONSENT_URL = 'https://app.openfeed.au/grants/disclosure'
export const OPENFEED_SCOPE = 'openid offline_access openfeed-au:data:banking:read'
/** Lets Nest revoke a member's grant; openfeed assigns it per app. */
export const OPENFEED_REVOKE_SCOPE = 'openfeed-au:grant:self:revoke'

const REQUEST_TIMEOUT_MS = 20_000
const MAX_READ_ATTEMPTS = 3
const MAX_BACKOFF_MS = 10_000
const MAX_PAGES = 20
const PAGE_SIZE = 1000

export interface OpenfeedConfig {
  clientId: string
  appId: string
  /** PKCS8 PEM key the client assertions are signed with. */
  appPrivateKey: string
  /** PKCS8 PEM key the tokens are bound to. */
  dpopPrivateKey: string
}

/** Reads the openfeed app's credentials; `null` when any is unset. */
export function openfeedConfig(
  env: (name: string) => string | undefined = (name) => Deno.env.get(name),
): OpenfeedConfig | null {
  const clientId = env('OPENFEED_CLIENT_ID')
  const appId = env('OPENFEED_APP_ID')
  const appPrivateKey = env('OPENFEED_APP_PRIVATE_KEY')
  const dpopPrivateKey = env('OPENFEED_DPOP_PRIVATE_KEY')
  if (!clientId || !appId || !appPrivateKey || !dpopPrivateKey) return null
  return { clientId, appId, appPrivateKey, dpopPrivateKey }
}

export interface OpenfeedTokens {
  accessToken: string
  /** `null` when a refresh keeps the refresh token it was given. */
  refreshToken: string | null
  /** The disclosure grant the token carries; `null` when the response names none. */
  grantId: string | null
}

export interface OpenfeedAccount {
  readonly providerId: string
  readonly providerName: string
  readonly accountId: string
  /** The bank's name for the account, often only its product name. */
  readonly displayName: string
  /** The account number as the bank masks it (`xxxx xxxx 1234`). */
  readonly maskedNumber?: string
  readonly productCategory?: string
  readonly productName?: string
  readonly status?: string
}

export interface OpenfeedBalance {
  readonly accountId: string
  readonly currency: string
  readonly currentBalance?: string
  readonly availableBalance?: string
}

/**
 * A failed openfeed request: its HTTP status (`null` when no response came) and
 * the error code openfeed stated, if any. The message names the request by
 * label.
 */
export class OpenfeedError extends Error {
  constructor(
    readonly status: number | null,
    readonly code: string | null,
    label: string,
    cause?: unknown,
  ) {
    const reason = cause instanceof Error ? ` (${cause.name})` : ''
    super(`openfeed ${label} failed: ${status ?? 'no response'} ${code ?? 'no code'}${reason}`)
    this.name = 'OpenfeedError'
  }

  /** Whether the member's grant is gone, so collection must stop. */
  get revoked(): boolean {
    return this.status === 403 && this.code === 'disclosure_grant_required'
  }

  /** Whether openfeed has suspended the grant because Nest has no credit. */
  get outOfCredit(): boolean {
    return this.status === 402 && this.code === 'credit_exhausted'
  }

  /** Whether the refresh token or authorization code was refused. */
  get tokenRefused(): boolean {
    return this.code === 'invalid_grant'
  }
}

interface Discovery {
  issuer: string
  authorization_endpoint: string
  pushed_authorization_request_endpoint: string
  token_endpoint: string
}

/** The unpadded base64url encoding of bytes or UTF-8 text. */
export function base64Url(value: Uint8Array | string): string {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

/** A random URL-safe string of 256 bits. */
export function randomToken(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)))
}

/** The unpadded base64url SHA-256 digest of `text`. */
export async function sha256(text: string): Promise<string> {
  return base64Url(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))),
  )
}

/** The API path of an account, its id's `=` padding left raw as openfeed's DPoP check requires. */
export function accountPath(accountId: string): string {
  return `/v1/banking/accounts/${encodeURIComponent(accountId).replaceAll('%3D', '=')}`
}

/** Imports a PKCS8 PEM as an RSA-PSS key; literal `\n` sequences read as newlines. */
function importKey(pem: string): Promise<CryptoKey> {
  const body = pem.replaceAll('\\n', '\n').replace(/-----[^-]+-----/g, '').replace(/\s/g, '')
  return crypto.subtle.importKey(
    'pkcs8',
    Uint8Array.from(atob(body), (char) => char.charCodeAt(0)),
    { name: 'RSA-PSS', hash: 'SHA-256' },
    true,
    ['sign'],
  )
}

async function signJwt(
  key: CryptoKey,
  header: Record<string, unknown>,
  claims: Record<string, unknown>,
): Promise<string> {
  const input = `${base64Url(JSON.stringify({ alg: 'PS256', ...header }))}.${
    base64Url(JSON.stringify(claims))
  }`
  const signature = await crypto.subtle.sign(
    { name: 'RSA-PSS', saltLength: 32 },
    key,
    new TextEncoder().encode(input),
  )
  return `${input}.${base64Url(new Uint8Array(signature))}`
}

/** The error code in a failed response's body, OAuth-style or in the API's envelope. */
export function errorCode(text: string): string | null {
  try {
    const body = JSON.parse(text)
    const candidates = [
      body?.error?.code,
      body?.error,
      body?.code,
      body?.errorCode,
      body?.errors?.[0]?.code,
    ]
    const code = candidates.find((value) => typeof value === 'string')
    return typeof code === 'string' && /^[\w:./-]{1,100}$/.test(code) ? code : null
  } catch {
    return null
  }
}

export interface OpenfeedClientOptions {
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

export class OpenfeedClient {
  private readonly fetchImpl: typeof fetch
  private readonly sleep: (ms: number) => Promise<void>
  private readonly now: () => number
  private discovery: Promise<Discovery> | null = null
  private appKey: Promise<CryptoKey> | null = null
  private dpopKey: Promise<{ key: CryptoKey; jwk: Record<string, unknown> }> | null = null
  /** The latest DPoP nonce each origin issued. */
  private readonly nonces = new Map<string, string>()

  constructor(private readonly config: OpenfeedConfig, options: OpenfeedClientOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.now = options.now ?? Date.now
  }

  /**
   * Pushes an authorization request and returns the URL to send the member to.
   * `grantId` amends the grant a member already has; without it a grant is
   * created. An app not assigned the revoke scope is asked again without it.
   */
  async authorizationUrl(request: {
    redirectUri: string
    state: string
    codeVerifier: string
    grantId?: string | null
  }): Promise<string> {
    const discovery = await this.discover()
    const params = {
      response_type: 'code',
      redirect_uri: request.redirectUri,
      resource: OPENFEED_API_URL,
      code_challenge: await sha256(request.codeVerifier),
      code_challenge_method: 'S256',
      state: request.state,
      prompt: 'consent',
      ...(request.grantId
        ? { grant_management_action: 'replace', grant_id: request.grantId }
        : { grant_management_action: 'create' }),
    }
    const push = (scope: string) =>
      this.authServerPost(
        discovery,
        discovery.pushed_authorization_request_endpoint,
        { ...params, scope },
        'authorization request',
        false,
      )
    let body: Record<string, unknown>
    try {
      body = await push(`${OPENFEED_SCOPE} ${OPENFEED_REVOKE_SCOPE}`)
    } catch (error) {
      if (!(error instanceof OpenfeedError) || error.code !== 'invalid_scope') throw error
      body = await push(OPENFEED_SCOPE)
    }
    if (typeof body.request_uri !== 'string') {
      throw new OpenfeedError(null, 'missing_request_uri', 'authorization request')
    }
    const url = new URL(discovery.authorization_endpoint)
    url.searchParams.set('client_id', this.config.clientId)
    url.searchParams.set('request_uri', body.request_uri)
    return url.href
  }

  /** The page where a member with no grant yet picks the accounts to share. */
  consentUrl(redirectUri: string): string {
    const url = new URL(OPENFEED_CONSENT_URL)
    url.searchParams.set('appId', this.config.appId)
    url.searchParams.set('redirectUri', redirectUri)
    return url.href
  }

  /** Exchanges an authorization code for tokens. */
  exchangeCode(code: string, codeVerifier: string, redirectUri: string): Promise<OpenfeedTokens> {
    return this.token(
      {
        grant_type: 'authorization_code',
        code,
        code_verifier: codeVerifier,
        redirect_uri: redirectUri,
      },
      'code exchange',
    )
  }

  /**
   * Mints a new access token. Sent once, apart from a DPoP nonce retry: a
   * refresh token that rotated on a lost response must not be replayed.
   */
  refresh(refreshToken: string): Promise<OpenfeedTokens> {
    return this.token({ grant_type: 'refresh_token', refresh_token: refreshToken }, 'token refresh')
  }

  /** Lists every account the member shares, across banks. */
  async listAccounts(accessToken: string): Promise<OpenfeedAccount[]> {
    const accounts: OpenfeedAccount[] = []
    let path: string | null = `/v1/banking/accounts?limit=${PAGE_SIZE}`
    for (let page = 0; path; page++) {
      if (page === MAX_PAGES) throw new OpenfeedError(null, 'too_many_pages', 'account list')
      let body: { data?: unknown; links?: { next?: unknown } }
      try {
        body = await this.read(accessToken, path, 'account list')
      } catch (error) {
        // openfeed answers this rather than an empty page.
        if (error instanceof OpenfeedError && error.code === 'no_records_found_at_offset_limit') {
          break
        }
        throw error
      }
      if (!Array.isArray(body.data)) {
        throw new OpenfeedError(200, 'malformed_response', 'account list')
      }
      accounts.push(...body.data as OpenfeedAccount[])
      const next: unknown = body.links?.next
      if (typeof next === 'string' && next) {
        // Only the path is followed, so a token never leaves openfeed's API.
        const url: URL = new URL(next, OPENFEED_API_URL)
        path = `${url.pathname}${url.search}`
      } else {
        path = null
      }
    }
    return accounts
  }

  /** Reads one account's live balance from its bank. */
  async getBalance(accessToken: string, accountId: string): Promise<OpenfeedBalance> {
    const body = await this.read<{ data?: OpenfeedBalance }>(
      accessToken,
      `${accountPath(accountId)}/balance`,
      'balance',
    )
    if (!body.data) throw new OpenfeedError(200, 'malformed_response', 'balance')
    return body.data
  }

  /** Revokes a grant, which needs the revoke scope. */
  async revokeGrant(accessToken: string, grantId: string): Promise<void> {
    const response = await this.dpopFetch(
      `${OPENFEED_API_URL}/v1/grants/${encodeURIComponent(grantId)}`,
      { method: 'DELETE' },
      'grant revoke',
      accessToken,
    )
    const text = await response.text()
    if (!response.ok) {
      throw new OpenfeedError(response.status, errorCode(text), 'grant revoke')
    }
  }

  private async token(params: Record<string, string>, label: string): Promise<OpenfeedTokens> {
    const discovery = await this.discover()
    const body = await this.authServerPost(
      discovery,
      discovery.token_endpoint,
      { ...params, resource: OPENFEED_API_URL },
      label,
      true,
    )
    if (
      typeof body.access_token !== 'string' ||
      String(body.token_type).toLowerCase() !== 'dpop'
    ) {
      throw new OpenfeedError(200, 'malformed_response', label)
    }
    const details = Array.isArray(body.authorization_details) ? body.authorization_details : []
    const grantId = details.find((detail) => typeof detail?.grant_id === 'string')?.grant_id
    return {
      accessToken: body.access_token,
      refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : null,
      grantId: grantId ?? null,
    }
  }

  /** Resolves the endpoints once per client, refusing a document for another issuer. */
  private discover(): Promise<Discovery> {
    this.discovery ??= this.loadDiscovery().catch((error) => {
      this.discovery = null
      throw error
    })
    return this.discovery
  }

  private async loadDiscovery(): Promise<Discovery> {
    const label = 'discovery'
    const response = await this.send(
      `${OPENFEED_ISSUER}/.well-known/openid-configuration`,
      {},
      label,
    )
    const text = await response.text()
    if (!response.ok) throw new OpenfeedError(response.status, errorCode(text), label)
    const document = parseJson(text, label) as Partial<Discovery>
    const endpoints = [
      document.authorization_endpoint,
      document.pushed_authorization_request_endpoint,
      document.token_endpoint,
    ]
    const trusted = document.issuer === OPENFEED_ISSUER &&
      endpoints.every((url) => typeof url === 'string' && url.startsWith(`${OPENFEED_ISSUER}/`))
    if (!trusted) throw new OpenfeedError(200, 'issuer_mismatch', label)
    return document as Discovery
  }

  private async authServerPost(
    discovery: Discovery,
    url: string,
    params: Record<string, string>,
    label: string,
    withDpop: boolean,
  ): Promise<Record<string, unknown>> {
    const init = async (): Promise<RequestInit> => ({
      method: 'POST',
      headers: { Accept: 'application/json' },
      body: new URLSearchParams({
        ...params,
        client_id: this.config.clientId,
        client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
        client_assertion: await this.clientAssertion(discovery.issuer),
      }),
    })
    const response = withDpop
      ? await this.dpopFetch(url, init, label)
      : await this.send(url, await init(), label)
    const text = await response.text()
    if (!response.ok) throw new OpenfeedError(response.status, errorCode(text), label)
    return parseJson(text, label)
  }

  private async clientAssertion(issuer: string): Promise<string> {
    this.appKey ??= importKey(this.config.appPrivateKey)
    const iat = Math.floor(this.now() / 1000)
    return signJwt(await this.appKey, { typ: 'JWT' }, {
      iss: this.config.clientId,
      sub: this.config.clientId,
      aud: issuer,
      jti: crypto.randomUUID(),
      iat,
      exp: iat + 60,
    })
  }

  private loadDpopKey(): Promise<{ key: CryptoKey; jwk: Record<string, unknown> }> {
    this.dpopKey ??= importKey(this.config.dpopPrivateKey).then(async (key) => {
      const { kty, n, e } = await crypto.subtle.exportKey('jwk', key)
      return { key, jwk: { kty, n, e } }
    })
    return this.dpopKey
  }

  private async dpopProof(url: string, method: string, accessToken?: string): Promise<string> {
    const { key, jwk } = await this.loadDpopKey()
    const nonce = this.nonces.get(new URL(url).origin)
    return signJwt(key, { typ: 'dpop+jwt', jwk }, {
      htu: url.split(/[?#]/)[0],
      htm: method,
      iat: Math.floor(this.now() / 1000),
      jti: crypto.randomUUID(),
      ...(accessToken ? { ath: await sha256(accessToken) } : {}),
      ...(nonce ? { nonce } : {}),
    })
  }

  /**
   * Sends a request with a DPoP proof, once more with a fresh proof and fresh
   * `init` when the server answers `use_dpop_nonce` with a nonce to use.
   */
  private async dpopFetch(
    url: string,
    init: RequestInit | (() => Promise<RequestInit>),
    label: string,
    accessToken?: string,
  ): Promise<Response> {
    const attempt = async () => {
      const request = typeof init === 'function' ? await init() : init
      const headers = new Headers(request.headers)
      headers.set('DPoP', await this.dpopProof(url, request.method ?? 'GET', accessToken))
      if (accessToken) headers.set('Authorization', `DPoP ${accessToken}`)
      const response = await this.send(url, { ...request, headers }, label)
      const nonce = response.headers.get('DPoP-Nonce')
      if (nonce) this.nonces.set(new URL(url).origin, nonce)
      return { response, nonce }
    }
    const { response, nonce } = await attempt()
    if (!nonce || (response.status !== 400 && response.status !== 401)) return response
    const challenged = response.headers.get('WWW-Authenticate')?.includes('use_dpop_nonce') ||
      errorCode(await response.clone().text()) === 'use_dpop_nonce'
    if (!challenged) return response
    await response.body?.cancel()
    return (await attempt()).response
  }

  /**
   * Reads an API resource, retrying what openfeed or the bank may recover from
   * (no response, a 429, a 5xx, a 403 with no body) with exponential backoff.
   */
  private async read<T>(accessToken: string, path: string, label: string): Promise<T> {
    for (let attempt = 1;; attempt++) {
      let failure: OpenfeedError
      let retryAfter: string | null = null
      try {
        const response = await this.dpopFetch(
          `${OPENFEED_API_URL}${path}`,
          { method: 'GET', headers: { Accept: 'application/json' } },
          label,
          accessToken,
        )
        const text = await response.text()
        if (response.ok) return parseJson(text, label) as T
        failure = new OpenfeedError(response.status, errorCode(text), label)
        const transient = response.status === 429 || response.status >= 500 ||
          (response.status === 403 && !text.trim())
        if (!transient) throw failure
        retryAfter = response.headers.get('Retry-After')
      } catch (error) {
        if (!(error instanceof OpenfeedError) || error.status !== null) throw error
        failure = error
      }
      if (attempt === MAX_READ_ATTEMPTS) throw failure
      const seconds = Number(retryAfter)
      const wait = retryAfter && Number.isFinite(seconds) ? seconds * 1000 : 500 * 2 ** attempt
      await this.sleep(Math.min(Math.max(wait, 0), MAX_BACKOFF_MS))
    }
  }

  private async send(url: string, init: RequestInit, label: string): Promise<Response> {
    try {
      return await this.fetchImpl(url, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch (error) {
      throw new OpenfeedError(null, null, label, error)
    }
  }
}

function parseJson(text: string, label: string): Record<string, unknown> {
  try {
    const body = JSON.parse(text)
    if (body && typeof body === 'object') return body
  } catch {
    // Reported below without the body, which may hold a token.
  }
  throw new OpenfeedError(200, 'malformed_response', label)
}
