import { assert, assertEquals, assertRejects } from '@std/assert'
import {
  accountPath,
  base64Url,
  errorCode,
  OPENFEED_ISSUER,
  OpenfeedClient,
  openfeedConfig,
  OpenfeedError,
  sha256,
} from './openfeed.ts'

/** A PKCS8 PEM RSA key and its public half. */
async function keyPair(): Promise<{ pem: string; publicKey: CryptoKey }> {
  const pair = await crypto.subtle.generateKey(
    {
      name: 'RSA-PSS',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey))
  const body = btoa(String.fromCharCode(...der)).replace(/.{64}/g, '$&\n')
  return {
    pem: `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----\n`,
    publicKey: pair.publicKey,
  }
}

const app = await keyPair()
const dpop = await keyPair()
const config = {
  clientId: 'app-1',
  appId: '1',
  appPrivateKey: app.pem,
  dpopPrivateKey: dpop.pem,
}

function bytes(segment: string): Uint8Array<ArrayBuffer> {
  const binary = atob(segment.replaceAll('-', '+').replaceAll('_', '/'))
  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

/** Verifies a PS256 JWT and returns its header and claims. */
async function verified(jwt: string, key: CryptoKey) {
  const [header, claims, signature] = jwt.split('.')
  assert(
    await crypto.subtle.verify(
      { name: 'RSA-PSS', saltLength: 32 },
      key,
      bytes(signature),
      new TextEncoder().encode(`${header}.${claims}`),
    ),
    'the signature should verify',
  )
  const parse = (segment: string) => JSON.parse(new TextDecoder().decode(bytes(segment)))
  return { header: parse(header), claims: parse(claims) }
}

interface Sent {
  url: string
  method: string
  headers: Headers
  form: URLSearchParams
}

const discovery = {
  issuer: OPENFEED_ISSUER,
  authorization_endpoint: `${OPENFEED_ISSUER}/auth`,
  pushed_authorization_request_endpoint: `${OPENFEED_ISSUER}/request`,
  token_endpoint: `${OPENFEED_ISSUER}/token`,
}

type Reply = Response | Error

/** A client answered by `replies` in turn after discovery, recording what it sent. */
function mocked(replies: Reply[], document: unknown = discovery) {
  const sent: Sent[] = []
  const slept: number[] = []
  const client = new OpenfeedClient(config, {
    now: () => 1_800_000_000_000,
    sleep: (ms) => {
      slept.push(ms)
      return Promise.resolve()
    },
    fetchImpl: (input, init) => {
      const url = String(input)
      if (url.endsWith('/.well-known/openid-configuration')) {
        return Promise.resolve(Response.json(document))
      }
      sent.push({
        url,
        method: init?.method ?? 'GET',
        headers: new Headers(init?.headers),
        form: init?.body instanceof URLSearchParams ? init.body : new URLSearchParams(),
      })
      const reply = replies.shift()
      if (!reply) throw new Error('unexpected request')
      return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply)
    },
  })
  return { client, sent, slept }
}

const attempt = {
  redirectUri: 'https://nest.test/back',
  state: 'state-1',
  codeVerifier: 'verifier-1',
}
const tokenReply = (extra: Record<string, unknown> = {}) =>
  Response.json({ access_token: 'at', token_type: 'DPoP', refresh_token: 'rt', ...extra })
const failure = (status: number, code: string, headers?: HeadersInit) =>
  Response.json({ error: code }, { status, headers })

Deno.test('openfeedConfig needs every credential', () => {
  const env: Record<string, string> = {
    OPENFEED_CLIENT_ID: 'a',
    OPENFEED_APP_ID: 'b',
    OPENFEED_APP_PRIVATE_KEY: 'c',
    OPENFEED_DPOP_PRIVATE_KEY: 'd',
  }
  assertEquals(openfeedConfig((name) => env[name])?.clientId, 'a')
  delete env.OPENFEED_DPOP_PRIVATE_KEY
  assertEquals(openfeedConfig((name) => env[name]), null)
})

Deno.test('errorCode reads OAuth and API envelopes and refuses free text', () => {
  assertEquals(errorCode('{"error":"invalid_grant"}'), 'invalid_grant')
  assertEquals(errorCode('{"error":{"code":"credit_exhausted"}}'), 'credit_exhausted')
  assertEquals(errorCode('{"code":"balance_unavailable"}'), 'balance_unavailable')
  assertEquals(errorCode('{"error":"account 123 is not yours"}'), null)
  assertEquals(errorCode(''), null)
})

Deno.test('accountPath keeps the padding of an account id raw', () => {
  assertEquals(accountPath('a_b-c='), '/v1/banking/accounts/a_b-c=')
  assertEquals(accountPath('a/b?='), '/v1/banking/accounts/a%2Fb%3F=')
})

Deno.test('authorizationUrl pushes a signed request with PKCE and the resource', async () => {
  const { client, sent } = mocked([Response.json({ request_uri: 'urn:1', expires_in: 60 })])
  const url = new URL(await client.authorizationUrl(attempt))

  assertEquals(url.origin + url.pathname, `${OPENFEED_ISSUER}/auth`)
  assertEquals(Object.fromEntries(url.searchParams), { client_id: 'app-1', request_uri: 'urn:1' })
  const { form, headers } = sent[0]
  assertEquals(sent[0].url, `${OPENFEED_ISSUER}/request`)
  assertEquals(headers.has('DPoP'), false)
  assertEquals(form.get('code_challenge'), await sha256('verifier-1'))
  assertEquals(form.get('code_challenge_method'), 'S256')
  assertEquals(form.get('resource'), 'https://api.openfeed.au')
  assertEquals(form.get('state'), 'state-1')
  assertEquals(form.get('redirect_uri'), attempt.redirectUri)
  assertEquals(form.get('grant_management_action'), 'create')
  assertEquals([...form.values()].includes('verifier-1'), false)

  const { header, claims } = await verified(form.get('client_assertion')!, app.publicKey)
  assertEquals(header.alg, 'PS256')
  assertEquals([claims.iss, claims.sub, claims.aud], ['app-1', 'app-1', OPENFEED_ISSUER])
  assertEquals(claims.exp - claims.iat, 60)
})

Deno.test('authorizationUrl asks again without the revoke scope when it is not assigned', async () => {
  const { client, sent } = mocked([
    failure(400, 'invalid_scope'),
    Response.json({ request_uri: 'urn:1' }),
  ])
  await client.authorizationUrl({ ...attempt, grantId: 'grant-1' })

  assertEquals(sent[0].form.get('scope')?.includes('grant:self:revoke'), true)
  assertEquals(sent[1].form.get('scope'), 'openid offline_access openfeed-au:data:banking:read')
  assertEquals(sent[1].form.get('grant_management_action'), 'replace')
  assertEquals(sent[1].form.get('grant_id'), 'grant-1')
})

Deno.test('a discovery document for another issuer or host is refused', async () => {
  for (
    const document of [
      { ...discovery, issuer: 'https://evil.test' },
      { ...discovery, token_endpoint: 'https://evil.test/token' },
    ]
  ) {
    const { client, sent } = mocked([], document)
    await assertRejects(() => client.refresh('rt'), OpenfeedError, 'issuer_mismatch')
    assertEquals(sent.length, 0)
  }
})

Deno.test('consentUrl names the app and where to return', () => {
  const url = new URL(mocked([]).client.consentUrl('https://nest.test/back'))
  assertEquals(url.origin + url.pathname, 'https://app.openfeed.au/grants/disclosure')
  assertEquals(url.searchParams.get('appId'), '1')
  assertEquals(url.searchParams.get('redirectUri'), 'https://nest.test/back')
})

Deno.test('exchangeCode sends a DPoP proof and reads the grant', async () => {
  const { client, sent } = mocked([
    tokenReply({ authorization_details: [{ grant_id: 'grant-1' }] }),
  ])
  const tokens = await client.exchangeCode('code-1', 'verifier-1', 'https://nest.test/back')

  assertEquals(tokens, { accessToken: 'at', refreshToken: 'rt', grantId: 'grant-1' })
  const { form, headers } = sent[0]
  assertEquals(form.get('grant_type'), 'authorization_code')
  assertEquals(form.get('code_verifier'), 'verifier-1')
  assertEquals(form.get('resource'), 'https://api.openfeed.au')
  const { header, claims } = await verified(headers.get('DPoP')!, dpop.publicKey)
  assertEquals([header.alg, header.typ], ['PS256', 'dpop+jwt'])
  assertEquals(Object.keys(header.jwk).sort(), ['e', 'kty', 'n'])
  assertEquals([claims.htu, claims.htm], [`${OPENFEED_ISSUER}/token`, 'POST'])
  assertEquals('ath' in claims, false)
})

Deno.test('refresh reports a kept refresh token and an unnamed grant as null', async () => {
  const { client, sent } = mocked([tokenReply({ refresh_token: undefined })])
  assertEquals(await client.refresh('old'), {
    accessToken: 'at',
    refreshToken: null,
    grantId: null,
  })
  assertEquals(sent[0].form.get('refresh_token'), 'old')
  assertEquals(sent[0].form.get('resource'), 'https://api.openfeed.au')
})

Deno.test('a token that is not DPoP-bound is refused', async () => {
  const { client } = mocked([tokenReply({ token_type: 'Bearer' })])
  await assertRejects(() => client.refresh('rt'), OpenfeedError, 'malformed_response')
})

Deno.test('a DPoP nonce challenge is answered once, with a fresh proof and assertion', async () => {
  const challenge = () => failure(400, 'use_dpop_nonce', { 'DPoP-Nonce': 'nonce-1' })
  const { client, sent } = mocked([challenge(), tokenReply()])
  await client.refresh('rt')

  const proofs = await Promise.all(
    sent.map(({ headers }) => verified(headers.get('DPoP')!, dpop.publicKey)),
  )
  assertEquals(proofs.map(({ claims }) => claims.nonce), [undefined, 'nonce-1'])
  assertEquals(proofs[0].claims.jti === proofs[1].claims.jti, false)
  assertEquals(
    sent[0].form.get('client_assertion') === sent[1].form.get('client_assertion'),
    false,
  )

  const twice = mocked([challenge(), challenge()])
  await assertRejects(() => twice.client.refresh('rt'), OpenfeedError, 'use_dpop_nonce')
  assertEquals(twice.sent.length, 2)
})

Deno.test('refresh is never replayed on a failure', async () => {
  for (const reply of [new TypeError('network'), new Response('', { status: 503 })]) {
    const { client, sent } = mocked([reply])
    await assertRejects(() => client.refresh('rt'), OpenfeedError)
    assertEquals(sent.length, 1)
  }
})

Deno.test('listAccounts binds each request to the token and follows pages on the API host', async () => {
  const { client, sent } = mocked([
    Response.json({
      data: [{ accountId: 'a' }],
      links: { next: 'https://evil.test/v1/banking/accounts?limit=1000&offset=1' },
    }),
    failure(400, 'no_records_found_at_offset_limit'),
  ])
  const accounts = await client.listAccounts('at')

  assertEquals(accounts.map((account) => account.accountId), ['a'])
  assertEquals(sent[1].url, 'https://api.openfeed.au/v1/banking/accounts?limit=1000&offset=1')
  assertEquals(sent[0].headers.get('Authorization'), 'DPoP at')
  const { claims } = await verified(sent[0].headers.get('DPoP')!, dpop.publicKey)
  assertEquals(claims.htu, 'https://api.openfeed.au/v1/banking/accounts')
  assertEquals(claims.ath, await sha256('at'))
})

Deno.test('listAccounts fails on a later page rather than returning part of the list', async () => {
  const { client } = mocked([
    Response.json({ data: [{ accountId: 'a' }], links: { next: '/v1/banking/accounts?offset=1' } }),
    failure(403, 'disclosure_grant_required'),
  ])
  const error = await assertRejects(() => client.listAccounts('at'), OpenfeedError)
  assertEquals(error.revoked, true)
})

Deno.test('reads retry a rate limit, an outage and an empty 403, backing off', async () => {
  const { client, slept } = mocked([
    failure(429, 'rate_limited', { 'Retry-After': '3' }),
    new Response('', { status: 403 }),
    Response.json({ data: { accountId: 'a', currency: 'AUD', currentBalance: '1.00' } }),
  ])
  assertEquals((await client.getBalance('at', 'a')).currentBalance, '1.00')
  assertEquals(slept, [3000, 2000])

  const down = mocked([1, 2, 3].map(() => new Response('', { status: 502 })))
  await assertRejects(() => down.client.getBalance('at', 'a'), OpenfeedError)
  assertEquals(down.sent.length, 3)
})

Deno.test('reads do not retry a definite refusal, and errors carry no account id', async () => {
  const cases = [
    [403, 'disclosure_grant_required'],
    [403, 'balance_unavailable'],
    [402, 'credit_exhausted'],
  ] as const
  for (const [status, code] of cases) {
    const { client, sent } = mocked([failure(status, code)])
    const error = await assertRejects(
      () => client.getBalance('secret-token', 'account-9'),
      OpenfeedError,
    )
    assertEquals([sent.length, error.code], [1, code])
    assertEquals(/account-9|secret-token/.test(error.message), false)
  }
})

Deno.test('revokeGrant deletes the grant', async () => {
  const { client, sent } = mocked([new Response(null, { status: 204 })])
  await client.revokeGrant('at', 'grant-1')
  assertEquals([sent[0].method, sent[0].url], [
    'DELETE',
    'https://api.openfeed.au/v1/grants/grant-1',
  ])

  await assertRejects(
    () => mocked([failure(403, 'insufficient_scope')]).client.revokeGrant('at', 'grant-1'),
    OpenfeedError,
  )
})

Deno.test('base64Url is unpadded and URL-safe', () => {
  assertEquals(base64Url(new Uint8Array([251, 255])), '-_8')
})
