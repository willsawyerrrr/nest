import { assertEquals } from '@std/assert'
import { parseHeaders } from './telemetry.ts'

Deno.test('parseHeaders reads comma-separated, percent-encoded pairs', () => {
  assertEquals(parseHeaders('Authorization=Basic%20abc=,X-Scope = tenant '), {
    Authorization: 'Basic abc=',
    'X-Scope': 'tenant',
  })
})

Deno.test('parseHeaders skips empty and malformed pairs', () => {
  assertEquals(parseHeaders(''), {})
  assertEquals(parseHeaders('novalue,=x'), {})
})
