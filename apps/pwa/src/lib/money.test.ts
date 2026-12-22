import { describe, expect, it } from 'vitest'
import {
  centsToDollars,
  dollarsToCents,
  dollarsToMicrodollars,
  formatCents,
  formatCentsRate,
  formatCompactDollars,
  formatPer,
  formatPerFortnight,
  formatPerYear,
  formatRatePercent,
  formatUnitPrice,
  microdollarsToDollars,
  moneyColor,
  toNumericValue,
  workUseAmountCents,
} from './money'

describe('formatPer', () => {
  it('suffixes the currency with the period', () => {
    expect(formatPer('weekly', 123456)).toBe('$1,234.56 / wk')
    expect(formatPer('monthly', 123456)).toBe('$1,234.56 / mo')
  })
})

describe('formatPerFortnight', () => {
  it('suffixes the currency with a fortnightly rate', () => {
    expect(formatPerFortnight(1_234_56)).toBe('$1,234.56 / fn')
  })
})

describe('formatPerYear', () => {
  it('suffixes the currency with an annual rate', () => {
    expect(formatPerYear(1_234_56)).toBe('$1,234.56 / year')
  })
})

describe('formatRatePercent', () => {
  it('scales a fractional rate to a percentage', () => {
    expect(formatRatePercent(0.0125)).toBe('1.25%')
    expect(formatRatePercent(0.325)).toBe('32.5%')
  })

  it('trims trailing zeros', () => {
    expect(formatRatePercent(0.325)).toBe('32.5%')
    expect(formatRatePercent(0.5)).toBe('50%')
  })

  it('drops the decimals from a whole percentage', () => {
    expect(formatRatePercent(0.15)).toBe('15%')
    expect(formatRatePercent(0.01)).toBe('1%')
  })

  it('rounds to two decimals', () => {
    expect(formatRatePercent(0.123456)).toBe('12.35%')
  })

  it('formats zero', () => {
    expect(formatRatePercent(0)).toBe('0%')
  })

  it('formats a negative rate', () => {
    expect(formatRatePercent(-0.05)).toBe('-5%')
  })
})

describe('moneyColor', () => {
  it('is the positive token for a positive amount', () => {
    expect(moneyColor(1)).toBe(
      'light-dark(var(--mantine-color-positive-7), var(--mantine-color-positive-4))',
    )
  })

  it('is the negative token for a negative amount', () => {
    expect(moneyColor(-1)).toBe(
      'light-dark(var(--mantine-color-negative-7), var(--mantine-color-negative-4))',
    )
  })

  it('is undefined for zero', () => {
    expect(moneyColor(0)).toBeUndefined()
  })
})

describe('formatCents', () => {
  it('always shows two decimals when the cents are a multiple of ten', () => {
    expect(formatCents(2_067_50)).toBe('$2,067.50')
  })

  it('pads whole-dollar amounts to two decimals', () => {
    expect(formatCents(2_000_00)).toBe('$2,000.00')
  })

  it('formats non-round cents', () => {
    expect(formatCents(1_234_56)).toBe('$1,234.56')
  })

  it('rounds sub-cent fractions to two decimals', () => {
    expect(formatCents(3_846_154 / 10)).toBe('$3,846.15')
  })

  it('formats zero', () => {
    expect(formatCents(0)).toBe('$0.00')
  })
})

describe('formatCompactDollars', () => {
  it('formats zero as a bare dollar sign', () => {
    expect(formatCompactDollars(0)).toBe('$0')
  })

  it('rounds a sub-1k amount to whole dollars', () => {
    expect(formatCompactDollars(500_00)).toBe('$500')
    expect(formatCompactDollars(499_49)).toBe('$499')
  })

  it('abbreviates thousands with k', () => {
    expect(formatCompactDollars(50_000_00)).toBe('$50k')
    expect(formatCompactDollars(150_000_00)).toBe('$150k')
  })

  it('keeps exact thousands without a decimal', () => {
    expect(formatCompactDollars(1_000_00)).toBe('$1k')
  })

  it('abbreviates millions with M', () => {
    expect(formatCompactDollars(1_200_000_00)).toBe('$1.2M')
    expect(formatCompactDollars(5_000_000_00)).toBe('$5M')
  })

  it('rounds to at most one decimal', () => {
    // $123,450 → 123.45k rounds to 123.5k; $1,234,500 → 1.2345M rounds to 1.2M.
    expect(formatCompactDollars(123_450_00)).toBe('$123.5k')
    expect(formatCompactDollars(1_234_500_00)).toBe('$1.2M')
  })

  it('trims a trailing .0', () => {
    // $150,000 → 150.0k trims to 150k; $2,000,000 → 2.0M trims to 2M.
    expect(formatCompactDollars(150_000_00)).toBe('$150k')
    expect(formatCompactDollars(2_000_000_00)).toBe('$2M')
  })

  it('formats negatives with a leading minus', () => {
    expect(formatCompactDollars(-50_000_00)).toBe('-$50k')
    expect(formatCompactDollars(-1_200_000_00)).toBe('-$1.2M')
    expect(formatCompactDollars(-500_00)).toBe('-$500')
  })
})

describe('centsToDollars', () => {
  it('returns empty string when unset', () => {
    expect(centsToDollars(null)).toBe('')
    expect(centsToDollars(undefined)).toBe('')
  })

  it('converts cents to a dollars number', () => {
    expect(centsToDollars(2_067_50)).toBe(2067.5)
  })
})

describe('dollarsToCents', () => {
  it('returns null when blank', () => {
    expect(dollarsToCents('')).toBeNull()
  })

  it('rounds dollars to integer cents', () => {
    expect(dollarsToCents(2067.5)).toBe(2_067_50)
    expect(dollarsToCents('1234.56')).toBe(1_234_56)
  })

  it('returns null for an unparseable string', () => {
    expect(dollarsToCents('abc')).toBeNull()
  })
})

describe('workUseAmountCents', () => {
  it('claims the whole cost at 100%', () => {
    expect(workUseAmountCents(64_99, 100)).toBe(64_99)
  })

  it('apportions a part-private expense', () => {
    expect(workUseAmountCents(100_00, 60)).toBe(60_00)
    expect(workUseAmountCents(64_99, 60)).toBe(38_99)
  })

  it('rounds a half-cent up, as the database constraint does', () => {
    // 101c at 50% is exactly 50.5c.
    expect(workUseAmountCents(101, 50)).toBe(51)
  })

  it('honours a fractional percentage', () => {
    expect(workUseAmountCents(1_000_00, 33.33)).toBe(333_30)
    expect(workUseAmountCents(1_000_00, 12.5)).toBe(125_00)
  })

  it('claims nothing of nothing', () => {
    expect(workUseAmountCents(0, 60)).toBe(0)
  })
})

describe('formatUnitPrice', () => {
  it('shows at least cents and up to six places without trailing zeros', () => {
    expect(formatUnitPrice(98_500_000)).toBe('$98.50')
    expect(formatUnitPrice(33_083_072)).toBe('$33.083072')
    expect(formatUnitPrice(35_790_000)).toBe('$35.79')
    expect(formatUnitPrice(1)).toBe('$0.000001')
    expect(formatUnitPrice(1_234_500_000)).toBe('$1,234.50')
  })
})

describe('microdollarsToDollars', () => {
  it('returns empty string when unset', () => {
    expect(microdollarsToDollars(null)).toBe('')
    expect(microdollarsToDollars(undefined)).toBe('')
  })

  it('converts microdollars to a dollars number', () => {
    expect(microdollarsToDollars(33_083_072)).toBe(33.083072)
  })
})

describe('dollarsToMicrodollars', () => {
  it('returns null when blank or unparseable', () => {
    expect(dollarsToMicrodollars('')).toBeNull()
    expect(dollarsToMicrodollars('abc')).toBeNull()
  })

  it('recovers a six-place price exactly from a number or a string', () => {
    expect(dollarsToMicrodollars(33.083072)).toBe(33_083_072)
    expect(dollarsToMicrodollars('33.083072')).toBe(33_083_072)
    expect(dollarsToMicrodollars(8.29)).toBe(8_290_000)
  })

  it('round-trips every microdollar price it is given', () => {
    for (const micro of [0, 1, 999_999, 1_000_001, 12_345_678, 4_000_123_457, 987_654_321_123]) {
      expect(dollarsToMicrodollars(microdollarsToDollars(micro))).toBe(micro)
    }
  })
})

describe('formatCentsRate', () => {
  it('shows whole cents without decimals', () => {
    expect(formatCentsRate(88, 'km')).toBe('88c/km')
  })

  it('does not divide the cents by 100', () => {
    expect(formatCentsRate(88, 'km')).not.toBe('0.88c/km')
  })

  it('shows fractional cents trimmed to two decimals', () => {
    expect(formatCentsRate(67.5, 'hr')).toBe('67.5c/hr')
    expect(formatCentsRate(67.456, 'hr')).toBe('67.46c/hr')
  })
})

describe('toNumericValue', () => {
  it('is empty when unset', () => {
    expect(toNumericValue(null)).toBe('')
    expect(toNumericValue(undefined)).toBe('')
    expect(toNumericValue('')).toBe('')
  })

  it('keeps a number and parses a numeric string', () => {
    expect(toNumericValue(12.5)).toBe(12.5)
    expect(toNumericValue('12.50')).toBe(12.5)
  })
})
