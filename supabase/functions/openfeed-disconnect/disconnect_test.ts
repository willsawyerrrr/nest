import { assertEquals } from '@std/assert'
import { OpenfeedError } from '../_shared/openfeed.ts'
import { type DisconnectDeps, runDisconnect } from './disconnect.ts'

function deps(overrides: Partial<DisconnectDeps> = {}): DisconnectDeps {
  return {
    resolveMember: () => Promise.resolve({ memberId: 'm-1' }),
    clearConnection: () => Promise.resolve({ refreshToken: 'rt', grantId: 'grant-1' }),
    revoke: () => Promise.resolve(),
    ...overrides,
  }
}

Deno.test('runDisconnect surfaces a member-resolution error', async () => {
  const result = await runDisconnect(
    deps({ resolveMember: () => Promise.resolve({ error: { status: 401, message: 'nope' } }) }),
  )
  assertEquals(result, { status: 401, body: { error: 'nope' } })
})

Deno.test('runDisconnect clears Nest, then revokes at openfeed', async () => {
  const steps: string[] = []
  const result = await runDisconnect(
    deps({
      clearConnection: (memberId) => {
        steps.push(`clear ${memberId}`)
        return Promise.resolve({ refreshToken: 'rt', grantId: 'grant-1' })
      },
      revoke: (token, grantId) => {
        steps.push(`revoke ${token} ${grantId}`)
        return Promise.resolve()
      },
    }),
  )
  assertEquals(result, { status: 200, body: { connected: false, revoked: true } })
  assertEquals(steps, ['clear m-1', 'revoke rt grant-1'])
})

Deno.test('runDisconnect still disconnects when openfeed cannot revoke', async () => {
  const refused = await runDisconnect(
    deps({
      revoke: () => Promise.reject(new OpenfeedError(403, 'insufficient_scope', 'grant revoke')),
    }),
  )
  assertEquals(refused, { status: 200, body: { connected: false, revoked: false } })

  const nothingHeld = await runDisconnect(
    deps({ clearConnection: () => Promise.resolve({ refreshToken: null, grantId: null }) }),
  )
  assertEquals(nothingHeld.body, { connected: false, revoked: false })
})

Deno.test('runDisconnect reports a failure to clear and revokes nothing', async () => {
  let revoked = false
  const result = await runDisconnect(
    deps({
      clearConnection: () => Promise.reject(new Error('db')),
      revoke: () => {
        revoked = true
        return Promise.resolve()
      },
    }),
  )
  assertEquals([result.status, revoked], [500, false])
})
