import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeWrapper } from '../test/queryWrapper'
import { useCurrentFinancialYear, useNow } from './useNow'

describe('useNow', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('holds the time of the first render across re-renders', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-06T00:00:00Z'))
    const { result, rerender } = renderHook(() => useNow())
    const first = result.current
    vi.setSystemTime(new Date('2026-10-07T00:00:00Z'))
    rerender()
    expect(result.current).toBe(first)
  })

  it('reads the financial year the first render fell in', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-06T00:00:00Z'))
    const { result, rerender } = renderHook(() => useCurrentFinancialYear(), {
      wrapper: makeWrapper(),
    })
    expect(result.current).toBe(2027)
    vi.setSystemTime(new Date('2027-07-02T00:00:00Z'))
    rerender()
    expect(result.current).toBe(2027)
  })

  it("turns the financial year over at the household's midnight on 1 July", () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-30T14:00:00Z'))
    const sydney = renderHook(() => useCurrentFinancialYear(), { wrapper: makeWrapper() })
    expect(sydney.result.current).toBe(2027)
    const utc = renderHook(() => useCurrentFinancialYear(), { wrapper: makeWrapper('UTC') })
    expect(utc.result.current).toBe(2026)
  })
})
