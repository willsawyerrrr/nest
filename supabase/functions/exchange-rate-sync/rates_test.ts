import { assertEquals, assertRejects, assertThrows } from '@std/assert'
import { fetchRates, parseRates, RATES_URL } from './rates.ts'

const published = {
  amount: 1,
  base: 'AUD',
  date: '2026-12-14',
  rates: { JPY: 104.97, USD: 0.6485 },
}

Deno.test('fetchRates returns the published day and rates', async () => {
  const result = await fetchRates((url) => {
    assertEquals(url, RATES_URL)
    return Promise.resolve(Response.json(published))
  })
  assertEquals(result, { date: '2026-12-14', rates: { JPY: 104.97, USD: 0.6485 } })
})

Deno.test('fetchRates rejects a failed response', async () => {
  await assertRejects(
    () => fetchRates(() => Promise.resolve(new Response('down', { status: 503 }))),
    Error,
    '503',
  )
})

Deno.test('parseRates refuses anything but a full set of AUD rates', () => {
  for (
    const body of [
      null,
      { ...published, base: 'EUR' },
      { ...published, date: undefined },
      { ...published, rates: {} },
      { ...published, rates: { USD: 0 } },
      { ...published, rates: { USD: '0.6485' } },
      { ...published, rates: { usd: 0.6485 } },
    ]
  ) assertThrows(() => parseRates(body))
})
