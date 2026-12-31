import { assertEquals } from '@std/assert'
import { OpenfeedError } from './openfeed.ts'
import { openfeedFailure, openfeedFailureCode } from './openfeedFailure.ts'
import { openfeedReturnUrl } from './openfeedReturn.ts'

Deno.test('openfeedFailureCode tells the member, the operator and openfeed apart', () => {
  const code = (status: number | null, upstream: string | null) =>
    openfeedFailureCode(new OpenfeedError(status, upstream, 'step'))
  assertEquals(code(400, 'invalid_grant'), 'connection_failed')
  assertEquals(code(401, 'invalid_client'), 'bank_connections_unavailable')
  assertEquals(code(402, 'credit_exhausted'), 'bank_connections_unavailable')
  assertEquals(code(429, null), 'openfeed_unavailable')
  assertEquals(code(503, null), 'openfeed_unavailable')
  assertEquals(code(null, null), 'openfeed_unavailable')
  assertEquals(openfeedFailureCode(new Error('boom')), 'openfeed_unavailable')
})

Deno.test('openfeedFailure answers fixed copy without the upstream detail', () => {
  const result = openfeedFailure(new OpenfeedError(402, 'credit_exhausted', 'step'), 'step')
  assertEquals(result, {
    status: 503,
    body: {
      code: 'bank_connections_unavailable',
      error: 'Bank connections are unavailable right now. Try again later.',
    },
  })
})

Deno.test('openfeedReturnUrl returns each platform to its own page', () => {
  assertEquals(
    openfeedReturnUrl('https://nest.test/', 'web'),
    'https://nest.test/settings/connections',
  )
  assertEquals(
    openfeedReturnUrl('https://nest.test', 'native'),
    'https://nest.test/openfeed/return',
  )
})
