import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { viewPeriod } from '../lib/viewPeriod'
import { makeInflow } from '../test/fixtures'
import { makeWrapper } from '../test/queryWrapper'
import { usePayCycle, useViewPeriodFollowsPayCycle } from './usePayCycle'

const { builder, mocks } = await vi.hoisted(async () => {
  const { makeSupabaseBuilder } = await import('../test/supabaseBuilder')
  return {
    builder: makeSupabaseBuilder(['select']),
    mocks: { rpc: vi.fn(), inflows: null as unknown[] | null },
  }
})

vi.mock('../lib/supabase', () => ({
  supabase: { from: vi.fn(() => builder), rpc: mocks.rpc },
}))
vi.mock('./useInflows', () => ({ useInflows: () => ({ baselineInflows: mocks.inflows }) }))

const START = { valid_from: '1970-01-01', cadence: 'fortnightly', payday_anchor: '2026-11-12' }
const COMING = { valid_from: '2026-12-15', cadence: 'monthly', payday_anchor: '2026-12-15' }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-20T02:00:00Z'))
  mocks.inflows = null
  mocks.rpc.mockReset().mockResolvedValue({ error: null })
  builder.select.mockClear()
  builder.result = { data: [START, COMING], error: null }
})

afterEach(() => vi.useRealTimers())

async function load() {
  const { result } = renderHook(() => usePayCycle(), { wrapper: makeWrapper() })
  expect(result.current).toMatchObject({ loaded: false, cadence: 'fortnightly', pending: null })
  await waitFor(() => expect(result.current.loaded).toBe(true))
  return result
}

describe('usePayCycle', () => {
  it('reads the cycle in force, the next payday and the change to come', async () => {
    const result = await load()
    expect(result.current).toMatchObject({
      today: '2026-11-20',
      cadence: 'fortnightly',
      nextPayday: '2026-11-26',
      pending: COMING,
    })
  })

  it('gives the next pay once the inflows load too', async () => {
    expect((await load()).current.nextPay).toBeNull()
    mocks.inflows = []
    expect((await load()).current.nextPay).toEqual({
      day: '2026-11-26',
      cadence: 'fortnightly',
      payday: '2026-11-26',
    })
  })

  it('stays unloaded when the read fails', async () => {
    builder.result = { data: null, error: new Error('down') }
    const { result } = renderHook(() => usePayCycle(), { wrapper: makeWrapper() })
    await waitFor(() => expect(builder.select).toHaveBeenCalled())
    expect(result.current.loaded).toBe(false)
  })

  it('changes from a payday still to come, or from today for one passed, then refetches', async () => {
    const result = await load()
    builder.select.mockClear()
    await act(() => result.current.change('weekly', '2026-11-27'))
    expect(mocks.rpc).toHaveBeenLastCalledWith('set_household_pay_cycle', {
      p_cadence: 'weekly',
      p_payday_anchor: '2026-11-27',
      p_from: '2026-11-27',
    })
    expect(builder.select).toHaveBeenCalled()
    await act(() => result.current.change('weekly', '2026-11-20'))
    expect(mocks.rpc).toHaveBeenLastCalledWith('set_household_pay_cycle', {
      p_cadence: 'weekly',
      p_payday_anchor: '2026-11-20',
    })
  })

  it('cancels a coming change by setting the cycle in force', async () => {
    const result = await load()
    await act(() => result.current.cancelPending())
    expect(mocks.rpc).toHaveBeenLastCalledWith('set_household_pay_cycle', {
      p_cadence: 'fortnightly',
      p_payday_anchor: '2026-11-12',
    })
    builder.result = { data: [{ ...START, payday_anchor: null }, COMING], error: null }
    const unanchored = await load()
    await act(() => unanchored.current.cancelPending())
    expect(mocks.rpc).toHaveBeenLastCalledWith('set_household_pay_cycle', {
      p_cadence: 'fortnightly',
    })
  })

  it('propagates a failed change', async () => {
    const result = await load()
    mocks.rpc.mockResolvedValue({ error: new Error('down') })
    await expect(result.current.change('weekly', '2026-11-27')).rejects.toThrow('down')
  })

  it('offers one switch once the cycle is known, until dismissed', async () => {
    builder.result = { data: [START], error: null }
    const { result } = renderHook(() => usePayCycle(), { wrapper: makeWrapper() })
    const weekly = makeInflow({ name: 'Second job', schedule: 'weekly' })
    act(() =>
      result.current.offerFor([
        { inflow: makeInflow({ schedule: 'monthly' }) },
        { inflow: weekly },
      ]),
    )
    expect(result.current.offer).toBeNull()
    await waitFor(() => expect(result.current.offer?.cadence).toBe('monthly'))
    builder.result = { data: [START, { ...COMING, valid_from: '2026-11-20' }], error: null }
    await act(() => result.current.change('monthly', '2026-11-20'))
    await waitFor(() => expect(result.current.cadence).toBe('monthly'))
    expect(result.current.offer?.cadence).toBe('monthly')
    act(() => result.current.dismissOffer())
    expect(result.current.offer).toBeNull()
  })
})

describe('useViewPeriodFollowsPayCycle', () => {
  it('starts the view on the cycle in force today, and lets go on unmount', async () => {
    const { unmount } = renderHook(() => useViewPeriodFollowsPayCycle(), {
      wrapper: makeWrapper(),
    })
    expect(viewPeriod.period()).toBe('fortnightly')
    vi.setSystemTime(new Date('2026-12-20T02:00:00Z'))
    await waitFor(() => expect(viewPeriod.period()).toBe('monthly'))
    act(() => viewPeriod.setPeriod('weekly'))
    expect(viewPeriod.period()).toBe('weekly')
    act(viewPeriod.reset)
    expect(viewPeriod.period()).toBe('monthly')
    unmount()
    expect(viewPeriod.period()).toBe('fortnightly')
  })
})
