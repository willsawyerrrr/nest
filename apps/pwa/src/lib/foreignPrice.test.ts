import { describe, expect, it } from 'vitest'
import { audCents, conversionNote, currencyOptions, foreignPriceLabel } from './foreignPrice'

const usd = { currency: 'USD', units_per_aud: 0.65, rate_on: '2026-12-15' }

describe('foreignPrice', () => {
  it('converts hundredths of a currency to AUD cents, rounded', () => {
    expect(audCents(27_50, usd)).toBe(42_31)
  })

  it('labels a price behind its code, with cents only when it has them', () => {
    expect(foreignPriceLabel({ foreign_currency: 'USD', foreign_amount_cents: 27_50 })).toBe(
      'USD 27.50',
    )
    expect(foreignPriceLabel({ foreign_currency: 'JPY', foreign_amount_cents: 1_000_00 })).toBe(
      'JPY 1,000',
    )
    expect(foreignPriceLabel({ foreign_currency: null, foreign_amount_cents: null })).toBeNull()
  })

  it("offers AUD first, then each rate, and the line's own currency without one", () => {
    expect(currencyOptions([usd], 'JPY').map((option) => option.label)).toEqual([
      'AUD · Australian Dollar',
      'USD · US Dollar',
      'JPY · Japanese Yen',
    ])
  })

  it("notes the converted amount and the rate's day", () => {
    expect(conversionNote(42_31, usd)).toBe('About $42.31, at the rate on 15 Dec 2026.')
  })
})
