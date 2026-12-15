import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { derivedAmountContext } from '../lib/breakdowns'
import { makeGiftDiscretionaryBudget } from '../test/fixtures'
import type { BreakdownItem } from './useBreakdownItems'
import type { Breakdown } from './useBreakdowns'
import { useDerivedAmounts } from './useDerivedAmounts'

const mocks = vi.hoisted(() => ({
  gifts: {} as Record<string, unknown>,
  breakdowns: {} as Record<string, unknown>,
}))

vi.mock('./useGifts', () => ({ useGifts: () => mocks.gifts }))
vi.mock('./useBreakdowns', () => ({ useBreakdowns: () => mocks.breakdowns }))

const breakdown: Breakdown = {
  id: 'b1',
  household_id: 'h1',
  name: 'Medications',
  line_group: 'needs',
  kind: 'generic',
  created_at: '',
  updated_at: '',
}
const item: BreakdownItem = {
  id: 'i1',
  household_id: 'h1',
  breakdown_id: 'b1',
  name: 'Item',
  amount_cents: 10_00,
  frequency: 'monthly',
  interval_count: null,
  created_at: '',
  updated_at: '',
}
const discretionaryBudget = makeGiftDiscretionaryBudget()

beforeEach(() => {
  mocks.gifts = { loading: false, budgets: [], recipients: [], discretionaryBudget }
  mocks.breakdowns = { loading: false, breakdowns: [breakdown], items: [item] }
})

describe('useDerivedAmounts', () => {
  it('builds the derived-amount context from the breakdowns and gift data', () => {
    const { result } = renderHook(() => useDerivedAmounts())
    expect(result.current.loading).toBe(false)
    expect(result.current.breakdowns).toBe(mocks.breakdowns)
    expect(result.current.context).toEqual(
      derivedAmountContext([breakdown], [item], [], [], discretionaryBudget),
    )
  })

  it('builds an empty context while rows are unloaded', () => {
    mocks.gifts = { loading: true, budgets: null, recipients: null, discretionaryBudget: null }
    mocks.breakdowns = { loading: false, breakdowns: null, items: null }
    const { result } = renderHook(() => useDerivedAmounts())
    expect(result.current.loading).toBe(true)
    expect(result.current.context).toEqual(derivedAmountContext([], [], [], [], null))
  })

  it('is loading while the breakdowns load', () => {
    mocks.breakdowns = { ...mocks.breakdowns, loading: true }
    const { result } = renderHook(() => useDerivedAmounts())
    expect(result.current.loading).toBe(true)
  })

  it('keeps the same context across renders with unchanged rows', () => {
    const { result, rerender } = renderHook(() => useDerivedAmounts())
    const first = result.current.context
    rerender()
    expect(result.current.context).toBe(first)
  })
})
