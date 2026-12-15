import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeWrapper } from '../test/queryWrapper'
import { useExchangeRates } from './useExchangeRates'

const { builder } = await vi.hoisted(async () => {
  const { makeSupabaseBuilder } = await import('../test/supabaseBuilder')
  return { builder: makeSupabaseBuilder(['select', 'order']) }
})

const from = vi.fn(() => builder)
vi.mock('../lib/supabase', () => ({ supabase: { from: () => from() } }))

const usd = { currency: 'USD', units_per_aud: 0.65, rate_on: '2026-12-15' }

beforeEach(() => vi.clearAllMocks())

describe('useExchangeRates', () => {
  it('reads every rate by currency', async () => {
    builder.result = { data: [usd], error: null }
    const { result } = renderHook(() => useExchangeRates(), { wrapper: makeWrapper() })

    await waitFor(() => expect(result.current).toEqual([usd]))
    expect(builder.order).toHaveBeenCalledWith('currency')
  })

  it('offers no rates when the read fails', async () => {
    builder.result = { data: null, error: { message: 'boom' } }
    const { result } = renderHook(() => useExchangeRates(), { wrapper: makeWrapper() })

    await waitFor(() => expect(from).toHaveBeenCalled())
    expect(result.current).toEqual([])
  })
})
