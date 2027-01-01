import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeWrapper } from '../test/queryWrapper'
import { useBudgetLineLifespans } from './useBudgetLineLifespans'
import type { BudgetLineInput } from './useBudgetLines'

const { builder, rpcMock } = await vi.hoisted(async () => {
  const { makeSupabaseBuilder } = await import('../test/supabaseBuilder')
  return {
    builder: makeSupabaseBuilder(['select']),
    rpcMock: vi.fn((name: string): Promise<{ data: unknown; error: unknown }> =>
      Promise.resolve({
        data: name === 'budget_lines_with_counted_spend' ? ['l1'] : null,
        error: null,
      }),
    ),
  }
})

vi.mock('../lib/supabase', () => ({ supabase: { from: vi.fn(() => builder), rpc: rpcMock } }))

const input: BudgetLineInput = {
  line_group: 'needs',
  name: 'Rent',
  amount_cents: 2_500_00,
  frequency: 'monthly',
  interval_count: null,
  goal_id: null,
  breakdown_id: null,
  destination_account_id: 'a1',
  gift_recipient_member_id: null,
  is_gift_line: false,
  allowance_member_id: null,
  management_url: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  builder.result = { data: [{ valid_from: '2026-01-01', budget_line_id: 'l1' }], error: null }
})

describe('useBudgetLineLifespans', () => {
  it('loads the lines spending has counted toward and the default history', async () => {
    const { result } = renderHook(() => useBudgetLineLifespans(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.countedSpendIds.has('l1')).toBe(true)
    expect(result.current.defaultHistory).toEqual([
      { valid_from: '2026-01-01', budget_line_id: 'l1' },
    ])
  })

  it('stops a line, naming the new default only when there is one', async () => {
    const { result } = renderHook(() => useBudgetLineLifespans(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.loading).toBe(false))
    await act(() => result.current.retire('l1', { retireOn: '2026-06-01', newDefaultLineId: 'l2' }))
    expect(rpcMock).toHaveBeenCalledWith('retire_budget_line', {
      p_budget_line_id: 'l1',
      p_retire_on: '2026-06-01',
      p_new_default_budget_line_id: 'l2',
    })
    await act(() => result.current.retire('l3', { retireOn: '2026-06-01', newDefaultLineId: null }))
    expect(rpcMock).toHaveBeenCalledWith('retire_budget_line', {
      p_budget_line_id: 'l3',
      p_retire_on: '2026-06-01',
    })
  })

  it('keeps a line due to end, throwing a refusal', async () => {
    const { result } = renderHook(() => useBudgetLineLifespans(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.loading).toBe(false))
    await act(() => result.current.keep('l1'))
    expect(rpcMock).toHaveBeenCalledWith('keep_budget_line', { p_budget_line_id: 'l1' })
    rpcMock.mockResolvedValueOnce({ data: null, error: { message: 'budget_line_retired' } })
    await expect(result.current.keep('l1')).rejects.toEqual({ message: 'budget_line_retired' })
  })

  it('changes a line from a date, stating every detail', async () => {
    const { result } = renderHook(() => useBudgetLineLifespans(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.loading).toBe(false))
    await act(() => result.current.changeFrom('l1', '2026-06-01', input))
    expect(rpcMock).toHaveBeenCalledWith('change_budget_line_from', {
      p_budget_line_id: 'l1',
      p_change_on: '2026-06-01',
      p_line_group: 'needs',
      p_name: 'Rent',
      p_amount_cents: 2_500_00,
      p_frequency: 'monthly',
      p_details: {
        goal_id: null,
        destination_account_id: 'a1',
        allowance_member_id: null,
        management_url: null,
      },
    })
  })

  it("prices the replacement in the line's currency, or in AUD with both cleared", async () => {
    const { result } = renderHook(() => useBudgetLineLifespans(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.loading).toBe(false))

    await act(() =>
      result.current.changeFrom('l1', '2026-06-01', {
        ...input,
        foreign_currency: 'USD',
        foreign_amount_cents: 27_50,
      }),
    )
    await act(() =>
      result.current.changeFrom('l1', '2026-06-01', { ...input, foreign_currency: null }),
    )

    for (const [foreign_currency, foreign_amount_cents] of [
      ['USD', 27_50],
      [null, null],
    ]) {
      expect(rpcMock).toHaveBeenCalledWith(
        'change_budget_line_from',
        expect.objectContaining({
          p_details: expect.objectContaining({ foreign_currency, foreign_amount_cents }),
        }),
      )
    }
  })

  it('states the end of a replacement in Temporary', async () => {
    const { result } = renderHook(() => useBudgetLineLifespans(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.loading).toBe(false))
    await act(() =>
      result.current.changeFrom('l1', '2026-06-01', {
        ...input,
        line_group: 'temporary',
        retired_on: '2026-09-01',
      }),
    )
    expect(rpcMock).toHaveBeenCalledWith(
      'change_budget_line_from',
      expect.objectContaining({
        p_details: expect.objectContaining({ retired_on: '2026-09-01' }),
      }),
    )
  })

  it('throws a refusal', async () => {
    const { result } = renderHook(() => useBudgetLineLifespans(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.loading).toBe(false))
    rpcMock.mockResolvedValueOnce({ data: null, error: { message: 'budget_line_retired' } })
    await expect(
      result.current.retire('l1', { retireOn: '2026-06-01', newDefaultLineId: null }),
    ).rejects.toEqual({ message: 'budget_line_retired' })
  })

  it('reads nothing counted and no default history when either read fails', async () => {
    rpcMock.mockResolvedValueOnce({ data: null, error: { message: 'boom' } })
    builder.result = { data: null, error: { message: 'boom' } }
    const { result } = renderHook(() => useBudgetLineLifespans(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.countedSpendIds.size).toBe(0)
    expect(result.current.defaultHistory).toEqual([])
  })

  it('states the interval of a line changed to every few periods', async () => {
    const { result } = renderHook(() => useBudgetLineLifespans(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.loading).toBe(false))
    await act(() =>
      result.current.changeFrom('l1', '2026-06-01', {
        ...input,
        frequency: 'weekly',
        interval_count: 3,
      }),
    )
    expect(rpcMock).toHaveBeenCalledWith(
      'change_budget_line_from',
      expect.objectContaining({ p_frequency: 'weekly', p_interval_count: 3 }),
    )
  })

  it('throws a refused change', async () => {
    const { result } = renderHook(() => useBudgetLineLifespans(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.loading).toBe(false))
    rpcMock.mockResolvedValueOnce({ data: null, error: { message: 'budget_line_retired' } })
    await expect(result.current.changeFrom('l1', '2026-06-01', input)).rejects.toEqual({
      message: 'budget_line_retired',
    })
  })
})
