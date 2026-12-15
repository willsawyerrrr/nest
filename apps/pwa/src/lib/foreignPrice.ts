import type { Tables } from './database.types'
import { formatIsoDate } from './dates'
import { formatCents } from './money'

/** Row of `exchange_rate`: the latest daily rate for a currency a budget line can be priced in. */
export type ExchangeRate = Tables<'exchange_rate'>

/** `cents`, in hundredths of a unit of `rate`'s currency, as AUD cents. */
export function audCents(cents: number, rate: Pick<ExchangeRate, 'units_per_aud'>): number {
  return Math.round(cents / rate.units_per_aud)
}

/**
 * Hundredths of a unit of `currency` behind its code: `USD 27.50`, `JPY 1,000`
 * (cents shown only when the amount has them).
 */
export function formatForeignPrice(cents: number, currency: string): string {
  const digits = cents % 100 === 0 ? 0 : 2
  const amount = (cents / 100).toLocaleString('en-AU', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })
  return `${currency} ${amount}`
}

/** A line's foreign price as its row shows it, or `null` for an AUD line. */
export function foreignPriceLabel(
  line: Partial<Pick<Tables<'budget_line'>, 'foreign_currency' | 'foreign_amount_cents'>>,
): string | null {
  return line.foreign_currency != null && line.foreign_amount_cents != null
    ? formatForeignPrice(line.foreign_amount_cents, line.foreign_currency)
    : null
}

/** The value the Currency choice holds for Australian dollars. */
export const AUD = 'AUD'

const currencyNames = new Intl.DisplayNames('en-AU', { type: 'currency' })

/**
 * The currencies a line may be priced in, Australian dollars first: `USD · US
 * Dollar`. `current`, the line's own currency, is offered even without a rate.
 */
export function currencyOptions(
  rates: readonly ExchangeRate[],
  current: string | null = null,
): { value: string; label: string }[] {
  const codes = rates.map((rate) => rate.currency)
  if (current && !codes.includes(current)) {
    codes.push(current)
  }
  return [
    { value: AUD, label: 'AUD · Australian Dollar' },
    // `of` falls back to the code itself for a currency it has no name for.
    ...codes.map((code) => ({ value: code, label: `${code} · ${currencyNames.of(code)}` })),
  ]
}

/** `About $42.41, at the rate on 15 Dec 2026.`, under a foreign amount. */
export function conversionNote(audAmountCents: number, rate: ExchangeRate): string {
  return `About ${formatCents(audAmountCents)}, at the rate on ${formatIsoDate(rate.rate_on)}.`
}
