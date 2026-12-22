import { describe, expect, it } from 'vitest'
import {
  addAmounts,
  amountIn,
  amountsFromAnnual,
  amountsFromFortnightly,
  amountsOf,
  subtractAmounts,
  ZERO_AMOUNTS,
} from './index.ts'

describe('amountsOf', () => {
  it('keeps the figure exact in the period it is entered in', () => {
    expect(amountsOf(45_67, 'weekly').weeklyCents).toBe(45_67)
    expect(amountsOf(45_67, 'fortnightly').fortnightlyCents).toBe(45_67)
    expect(amountsOf(45_67, 'monthly').monthlyCents).toBe(45_67)
  })

  it('rounds each period from the annual rate, not from the rounded fortnight', () => {
    // $1 a year is 3.85c a fortnight; 4c × 26 / 12 would read 8.67c a month.
    expect(amountsOf(1_00, 'annual')).toEqual({
      weeklyCents: 2,
      fortnightlyCents: 4,
      monthlyCents: 8,
      annualCents: 1_00,
    })
  })

  it('reads an interval frequency, and zero without its interval', () => {
    expect(amountsOf(300_00, 'every_n_weeks', 3).annualCents).toBe(5_200_00)
    expect(amountsOf(300_00, 'every_n_weeks')).toEqual(ZERO_AMOUNTS)
  })
})

describe('amountsFromFortnightly', () => {
  it('keeps the fortnightly figure exact', () => {
    expect(amountsFromFortnightly(33_33).fortnightlyCents).toBe(33_33)
  })
})

describe('amountIn', () => {
  it('picks the period', () => {
    const amounts = amountsFromAnnual(5_200_00)
    expect(amountIn(amounts, 'weekly')).toBe(100_00)
    expect(amountIn(amounts, 'fortnightly')).toBe(200_00)
    expect(amountIn(amounts, 'monthly')).toBe(433_33)
  })
})

describe('addAmounts and subtractAmounts', () => {
  it('work period by period and undo each other', () => {
    const a = amountsFromAnnual(5_200_00)
    const b = amountsFromAnnual(1_000_00)
    expect(addAmounts(a, b)).toEqual({
      weeklyCents: 119_23,
      fortnightlyCents: 238_46,
      monthlyCents: 516_66,
      annualCents: 6_200_00,
    })
    expect(subtractAmounts(addAmounts(a, b), b)).toEqual(a)
  })
})
