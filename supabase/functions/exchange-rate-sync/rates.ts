/**
 * Reads the European Central Bank's daily reference rates from Frankfurter
 * (api.frankfurter.dev), which needs no key. Kept in a server-free module so it
 * can be unit-tested without starting the function.
 */

export const RATES_URL = 'https://api.frankfurter.dev/v1/latest?base=AUD'

export interface DailyRates {
  /** The day the rates were published for (`YYYY-MM-DD`). */
  date: string
  /** Currency code to units of it per Australian dollar. */
  rates: Record<string, number>
}

/** The published rates in `body`, or a throw when any part of it is not one. */
export function parseRates(body: unknown): DailyRates {
  const { base, date, rates } = (body ?? {}) as Record<string, unknown>
  if (base !== 'AUD') throw new Error('Exchange rates are not based on AUD')
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error('Exchange rates carry no date')
  }
  const entries = Object.entries((rates ?? {}) as Record<string, unknown>)
  if (entries.length === 0) throw new Error('Exchange rates are empty')
  for (const [currency, rate] of entries) {
    const valid = /^[A-Z]{3}$/.test(currency) && typeof rate === 'number' &&
      Number.isFinite(rate) && rate > 0
    if (!valid) throw new Error(`Exchange rate for ${currency} is not usable`)
  }
  return { date, rates: rates as Record<string, number> }
}

/** Fetches the latest published rates. */
export async function fetchRates(fetcher: typeof fetch = fetch): Promise<DailyRates> {
  const response = await fetcher(RATES_URL, { signal: AbortSignal.timeout(10_000) })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`Exchange rate request failed with ${response.status}`)
  }
  return parseRates(await response.json())
}
