import { assertEquals, assertNotEquals } from '@std/assert'
import { OpenfeedError } from '../_shared/openfeed.ts'
import { type Attempt, type ConnectDeps, runConnect } from './connect.ts'

function deps(overrides: Partial<ConnectDeps> = {}): ConnectDeps {
  return {
    appUrl: 'https://nest.test',
    resolveMember: () => Promise.resolve({ memberId: 'm-1' }),
    activeGrant: () => Promise.resolve(null),
    authorizationUrl: () => Promise.resolve('https://openfeed.test/auth'),
    beginAttempt: () => Promise.resolve(),
    ...overrides,
  }
}

Deno.test('runConnect rejects an unknown platform before resolving anyone', async () => {
  const result = await runConnect(
    'https://evil.test',
    deps({ resolveMember: () => Promise.reject(new Error('resolved')) }),
  )
  assertEquals(result.status, 400)
})

Deno.test('runConnect surfaces a member-resolution error', async () => {
  const result = await runConnect(
    'web',
    deps({ resolveMember: () => Promise.resolve({ error: { status: 401, message: 'nope' } }) }),
  )
  assertEquals(result, { status: 401, body: { error: 'nope' } })
})

Deno.test('runConnect records the attempt it pushed and returns the URL alone', async () => {
  const pushed: Attempt[] = []
  const begun: Attempt[] = []
  const run = () =>
    runConnect(
      'native',
      deps({
        activeGrant: () => Promise.resolve('grant-1'),
        authorizationUrl: (attempt) => {
          pushed.push(attempt)
          return Promise.resolve('https://openfeed.test/auth')
        },
        beginAttempt: (attempt) => {
          begun.push(attempt)
          return Promise.resolve()
        },
      }),
    )
  assertEquals(await run(), { status: 200, body: { url: 'https://openfeed.test/auth' } })
  await run()

  assertEquals(begun, pushed)
  assertEquals(begun[0].memberId, 'm-1')
  assertEquals(begun[0].grantId, 'grant-1')
  assertEquals(begun[0].redirectUri, 'https://nest.test/openfeed/return')
  assertNotEquals(begun[0].state, begun[1].state)
  assertNotEquals(begun[0].codeVerifier, begun[1].codeVerifier)
})

Deno.test('runConnect records nothing when openfeed refuses Nest', async () => {
  let begun = false
  const result = await runConnect(
    'web',
    deps({
      authorizationUrl: () =>
        Promise.reject(new OpenfeedError(401, 'invalid_client', 'authorization request')),
      beginAttempt: () => {
        begun = true
        return Promise.resolve()
      },
    }),
  )
  assertEquals([result.status, result.body.code], [503, 'bank_connections_unavailable'])
  assertEquals(begun, false)
})
