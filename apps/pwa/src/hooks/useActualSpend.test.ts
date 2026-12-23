import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { viewPeriod } from '../lib/viewPeriod'
import { makeWrapper } from '../test/queryWrapper'
import { useActualSpend } from './useActualSpend'

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  inflows: [] as unknown[] | null,
  cycles: undefined as unknown[] | undefined,
}))

vi.mock('../lib/supabase', () => ({ supabase: { rpc: mocks.rpc } }))
vi.mock('./usePayCycle', () => ({ usePayCycles: () => ({ data: mocks.cycles }) }))
vi.mock('./useInflows', () => ({ useInflows: () => ({ baselineInflows: mocks.inflows }) }))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-20T02:00:00Z'))
  mocks.inflows = [{ type: 'salary', paid_on: null, pay_anchor_date: '2026-11-12' }]
  mocks.cycles = [{ valid_from: '1970-01-01', cadence: 'fortnightly', payday_anchor: null }]
  mocks.rpc.mockResolvedValue({
    data: [
      {
        target_kind: 'not_budgeted',
        budget_line_id: null,
        allowance_member_id: null,
        status: 'settled',
        spent_cents: 12_00,
      },
    ],
    error: null,
  })
})

afterEach(() => vi.useRealTimers())

describe('useActualSpend', () => {
  it('reads every period holding the fortnight stepped from the confirmed payday', async () => {
    const { result } = renderHook(() => useActualSpend(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.byPeriod.size).toBe(5))
    expect(result.current.today).toBe('2026-11-20')
    expect(result.current.periods?.shown).toEqual({
      periodStart: '2026-11-12',
      periodEnd: '2026-11-25',
    })
    expect(mocks.rpc).toHaveBeenCalledWith('actual_spend_by_target', {
      p_start: '2026-11-12',
      p_end: '2026-11-25',
    })
    expect(result.current.isCurrent).toBe(true)
    expect(result.current.failed).toBe(false)
  })

  it('steps back and forward, never past today’s fortnight', async () => {
    const { result } = renderHook(() => useActualSpend(), { wrapper: makeWrapper() })
    act(() => result.current.next())
    expect(result.current.isCurrent).toBe(true)
    act(() => result.current.previous())
    expect(result.current.isCurrent).toBe(false)
    expect(result.current.periods?.shown.periodStart).toBe('2026-10-29')
    act(() => result.current.next())
    expect(result.current.isCurrent).toBe(true)
    await act(() => result.current.reload())
  })

  it('reports a failed read, and waits for the inflows', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: new Error('down') })
    const { result } = renderHook(() => useActualSpend(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.failed).toBe(true))
    mocks.inflows = null
    const waiting = renderHook(() => useActualSpend(), { wrapper: makeWrapper() })
    expect(waiting.result.current.periods).toBeNull()
  })

  it('steps the pay cycle and the calendar month separately, the month without inflows', () => {
    mocks.inflows = null
    act(() => viewPeriod.setSpendingRange('calendar-month'))
    const { result, rerender } = renderHook(() => useActualSpend(), { wrapper: makeWrapper() })
    expect(result.current.periods?.shown).toEqual({
      periodStart: '2026-11-01',
      periodEnd: '2026-11-30',
    })
    act(() => result.current.previous())
    act(() => result.current.previous())
    expect(result.current.periods?.shown.periodStart).toBe('2026-09-01')

    mocks.inflows = [{ type: 'salary', paid_on: null, pay_anchor_date: '2026-11-12' }]
    rerender()
    act(() => viewPeriod.setSpendingRange('pay-cycle'))
    expect(result.current.isCurrent).toBe(true)
    expect(result.current.periods?.shown.periodStart).toBe('2026-11-12')
    act(() => viewPeriod.setSpendingRange('calendar-month'))
    expect(result.current.periods?.shown.periodStart).toBe('2026-09-01')
  })

  it('waits for the stored pay cycle', () => {
    mocks.cycles = undefined
    const { result } = renderHook(() => useActualSpend(), { wrapper: makeWrapper() })
    expect(result.current.periods).toBeNull()
    expect(result.current.cadence).toBe('fortnightly')
  })

  it('cuts both cycles’ periods at a change, each on its own cadence', () => {
    mocks.cycles = [
      { valid_from: '1970-01-01', cadence: 'fortnightly', payday_anchor: null },
      { valid_from: '2026-11-18', cadence: 'monthly', payday_anchor: '2026-11-18' },
    ]
    const { result } = renderHook(() => useActualSpend(), { wrapper: makeWrapper() })
    expect(result.current.cadence).toBe('monthly')
    expect(result.current.periods?.shown).toEqual({
      periodStart: '2026-11-18',
      periodEnd: '2026-12-17',
    })
    act(() => result.current.previous())
    expect(result.current.cadence).toBe('fortnightly')
    expect(result.current.periods).toMatchObject({
      shown: { periodStart: '2026-11-12', periodEnd: '2026-11-17' },
      turn: { periodStart: '2026-11-12', periodEnd: '2026-11-25' },
    })
  })
})
