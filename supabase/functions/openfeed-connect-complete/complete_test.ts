import { assertEquals } from '@std/assert'
import { OPENFEED_ISSUER, OpenfeedError } from '../_shared/openfeed.ts'
import { type CompleteDeps, runComplete } from './complete.ts'

/** Happy-path deps recording what was stored and held, overridable per test. */
function setup(overrides: Partial<CompleteDeps> = {}) {
  const stored: unknown[] = []
  const held: unknown[] = []
  const taken: string[] = []
  const deps: CompleteDeps = {
    resolveMember: () => Promise.resolve({ memberId: 'm-1' }),
    takeAuthorization: (memberId, state) => {
      taken.push(`${memberId}:${state}`)
      return Promise.resolve({
        codeVerifier: 'v',
        redirectUri: 'https://nest.test/back',
        replacesGrantId: null,
      })
    },
    exchangeCode: () =>
      Promise.resolve({ accessToken: 'at', refreshToken: 'rt', grantId: 'grant-1' }),
    holdConsent: (...args) => {
      held.push(args)
      return Promise.resolve()
    },
    consentUrl: (redirectUri) => `https://openfeed.test/consent?back=${redirectUri}`,
    takeConsent: () => Promise.resolve('held'),
    refresh: () => Promise.resolve({ accessToken: 'at', refreshToken: 'rt2', grantId: 'grant-1' }),
    storeConnection: (...args) => {
      stored.push(args)
      return Promise.resolve()
    },
    ...overrides,
  }
  return { deps, stored, held, taken }
}

const signedIn = { code: 'code-1', state: 'state-1', iss: OPENFEED_ISSUER }
const consented = { grantId: 'grant-1', consented: 'true' }

Deno.test('runComplete rejects a body without openfeed parameters', async () => {
  for (const body of [null, {}, { code: 'c' }, { state: 1 }]) {
    assertEquals((await runComplete(body, setup().deps)).status, 400)
  }
})

Deno.test('runComplete surfaces a member-resolution error', async () => {
  const { deps } = setup({
    resolveMember: () => Promise.resolve({ error: { status: 401, message: 'nope' } }),
  })
  assertEquals(await runComplete(signedIn, deps), { status: 401, body: { error: 'nope' } })
})

Deno.test('runComplete connects a member whose token carries a grant', async () => {
  const { deps, stored, taken } = setup()
  assertEquals(await runComplete(signedIn, deps), { status: 200, body: { status: 'connected' } })
  assertEquals(taken, ['m-1:state-1'])
  assertEquals(stored, [['m-1', 'rt', 'grant-1']])
})

Deno.test('runComplete refuses another issuer without spending the attempt', async () => {
  for (const iss of ['https://evil.test', `${OPENFEED_ISSUER}/`, undefined]) {
    const { deps, stored, taken } = setup()
    const result = await runComplete({ ...signedIn, iss }, deps)
    assertEquals(result.body.code, 'connection_failed')
    assertEquals([stored.length, taken.length], [0, 0])
  }
})

Deno.test('runComplete refuses an unknown, spent or expired state', async () => {
  let exchanged = false
  const { deps } = setup({
    takeAuthorization: () => Promise.resolve(null),
    exchangeCode: () => {
      exchanged = true
      return Promise.reject(new Error('exchanged'))
    },
  })
  assertEquals((await runComplete(signedIn, deps)).body.code, 'connection_expired')
  assertEquals(exchanged, false)
})

Deno.test('runComplete reports a member who declined, and any other refusal as failed', async () => {
  const run = (error: string) => runComplete({ error, state: 'state-1' }, setup().deps)
  assertEquals((await run('access_denied')).body, { status: 'declined' })
  assertEquals((await run('server_error')).body.code, 'connection_failed')
})

Deno.test('runComplete holds the token and sends a first-time member to consent', async () => {
  const { deps, stored, held } = setup({
    exchangeCode: () => Promise.resolve({ accessToken: 'at', refreshToken: 'rt', grantId: null }),
  })
  assertEquals(await runComplete(signedIn, deps), {
    status: 200,
    body: {
      status: 'consent_required',
      url: 'https://openfeed.test/consent?back=https://nest.test/back',
    },
  })
  assertEquals(held, [['m-1', 'rt']])
  assertEquals(stored, [])
})

Deno.test('runComplete refuses a change that comes back as another grant', async () => {
  const { deps, stored } = setup({
    takeAuthorization: () =>
      Promise.resolve({ codeVerifier: 'v', redirectUri: 'r', replacesGrantId: 'grant-0' }),
  })
  assertEquals((await runComplete(signedIn, deps)).body.code, 'connection_failed')
  assertEquals(stored, [])
})

Deno.test('runComplete refuses a sign-in without a refresh token', async () => {
  const { deps } = setup({
    exchangeCode: () =>
      Promise.resolve({ accessToken: 'at', refreshToken: null, grantId: 'grant-1' }),
  })
  assertEquals((await runComplete(signedIn, deps)).body.code, 'connection_failed')
})

Deno.test('runComplete connects after consent with the rotated or held token', async () => {
  const rotated = setup()
  assertEquals((await runComplete(consented, rotated.deps)).body, { status: 'connected' })
  assertEquals(rotated.stored, [['m-1', 'rt2', 'grant-1']])

  const kept = setup({
    refresh: () => Promise.resolve({ accessToken: 'at', refreshToken: null, grantId: 'grant-1' }),
  })
  await runComplete(consented, kept.deps)
  assertEquals(kept.stored, [['m-1', 'held', 'grant-1']])
})

Deno.test('runComplete refuses a consent whose token carries another grant or none', async () => {
  for (const grantId of ['grant-2', null]) {
    const { deps, stored } = setup({
      refresh: () => Promise.resolve({ accessToken: 'at', refreshToken: 'rt', grantId }),
    })
    assertEquals((await runComplete(consented, deps)).body.code, 'connection_failed')
    assertEquals(stored, [])
  }
})

Deno.test('runComplete spends the held token on a declined consent', async () => {
  let spent = false
  const { deps } = setup({
    takeConsent: () => {
      spent = true
      return Promise.resolve('held')
    },
    refresh: () => Promise.reject(new Error('refreshed')),
  })
  assertEquals((await runComplete({ consented: 'false' }, deps)).body, { status: 'declined' })
  assertEquals(spent, true)
})

Deno.test('runComplete reports an expired consent', async () => {
  const { deps } = setup({ takeConsent: () => Promise.resolve(null) })
  assertEquals((await runComplete(consented, deps)).body.code, 'connection_expired')
})

Deno.test('runComplete maps a failed exchange to fixed copy', async () => {
  const { deps } = setup({
    exchangeCode: () => Promise.reject(new OpenfeedError(400, 'invalid_grant', 'code exchange')),
  })
  const result = await runComplete(signedIn, deps)
  assertEquals([result.status, result.body.code], [409, 'connection_failed'])
  assertEquals(JSON.stringify(result.body).includes('invalid_grant'), false)
})
