import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeWrapper } from '../test/queryWrapper'
import {
  DEFAULT_LOW_BALANCE_THRESHOLD_CENTS,
  NOTIFICATION_TRIGGERS,
  useNotificationPreferences,
} from './useNotificationPreferences'

const { builder } = await vi.hoisted(async () => {
  const { makeSupabaseBuilder } = await import('../test/supabaseBuilder')
  return { builder: makeSupabaseBuilder(['select', 'upsert', 'eq', 'order']) }
})

vi.mock('../lib/supabase', () => ({ supabase: { from: vi.fn(() => builder) } }))

beforeEach(() => {
  vi.clearAllMocks()
  builder.result = {
    data: [{ id: 'p1', member_id: 'm1', trigger: 'goal_eta_slipped', enabled: false }],
    error: null,
  }
})

describe('useNotificationPreferences', () => {
  it('names the triggers in list order', () => {
    expect(NOTIFICATION_TRIGGERS).toEqual([
      'buffer_negative',
      'pay_split_change',
      'goal_eta_slipped',
      'temporary_item_expiring',
      'fy_boundary',
      'gift_purchase_unassigned',
      'gift_candidate_new',
      'transaction_review',
      'account_balance_low',
    ])
  })

  it('reads a stored choice and defaults an absent one to on', async () => {
    const { result } = renderHook(() => useNotificationPreferences('m1'), {
      wrapper: makeWrapper(),
    })
    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(result.current.enabled('goal_eta_slipped')).toBe(false)
    expect(result.current.enabled('buffer_negative')).toBe(true)
    expect(result.current.enabled('account_balance_low')).toBe(true)
  })

  it('defaults an absent transaction_review choice to off, the prompt being opt-in', async () => {
    const { result } = renderHook(() => useNotificationPreferences('m1'), {
      wrapper: makeWrapper(),
    })
    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(result.current.enabled('transaction_review')).toBe(false)
  })

  it('upserts the member’s choice for a trigger', async () => {
    const { result } = renderHook(() => useNotificationPreferences('m1'), {
      wrapper: makeWrapper(),
    })
    await waitFor(() => expect(result.current.loading).toBe(false))

    await act(async () => {
      await result.current.setEnabled('buffer_negative', false)
    })

    expect(builder.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        household_id: 'h1',
        member_id: 'm1',
        trigger: 'buffer_negative',
        enabled: false,
      }),
      { onConflict: 'member_id,trigger' },
    )
  })

  it('defaults the low-balance threshold to $100', async () => {
    const { result } = renderHook(() => useNotificationPreferences('m1'), {
      wrapper: makeWrapper(),
    })
    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(DEFAULT_LOW_BALANCE_THRESHOLD_CENTS).toBe(100_00)
    expect(result.current.lowBalanceThresholdCents).toBe(100_00)
  })

  it.each([
    [250_00, 250_00],
    [null, 100_00],
  ])('reads a stored low-balance threshold of %s as %s', async (stored, expected) => {
    builder.result = {
      data: [
        {
          id: 'p1',
          member_id: 'm1',
          trigger: 'account_balance_low',
          enabled: true,
          threshold_cents: stored,
        },
      ],
      error: null,
    }
    const { result } = renderHook(() => useNotificationPreferences('m1'), {
      wrapper: makeWrapper(),
    })
    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(result.current.lowBalanceThresholdCents).toBe(expected)
  })

  it('toggles the low-balance trigger without sending a threshold', async () => {
    const { result } = renderHook(() => useNotificationPreferences('m1'), {
      wrapper: makeWrapper(),
    })
    await waitFor(() => expect(result.current.loading).toBe(false))

    await act(async () => {
      await result.current.setEnabled('account_balance_low', false)
    })

    expect(builder.upsert.mock.calls).toStrictEqual([
      [
        {
          household_id: 'h1',
          member_id: 'm1',
          trigger: 'account_balance_low',
          enabled: false,
        },
        { onConflict: 'member_id,trigger' },
      ],
    ])
  })

  it('upserts the low-balance threshold with the trigger on', async () => {
    const { result } = renderHook(() => useNotificationPreferences('m1'), {
      wrapper: makeWrapper(),
    })
    await waitFor(() => expect(result.current.loading).toBe(false))

    await act(async () => {
      await result.current.setLowBalanceThreshold(250_00)
    })

    expect(builder.upsert.mock.calls).toStrictEqual([
      [
        {
          household_id: 'h1',
          member_id: 'm1',
          trigger: 'account_balance_low',
          enabled: true,
          threshold_cents: 250_00,
        },
        { onConflict: 'member_id,trigger' },
      ],
    ])
  })

  it('refuses to write when the member row is not resolved yet', async () => {
    const { result } = renderHook(() => useNotificationPreferences(null), {
      wrapper: makeWrapper(),
    })
    await waitFor(() => expect(result.current.loading).toBe(false))

    await expect(result.current.setEnabled('fy_boundary', true)).rejects.toThrow(/member row/i)
    await expect(result.current.setLowBalanceThreshold(250_00)).rejects.toThrow(/member row/i)
    expect(builder.upsert).not.toHaveBeenCalled()
  })
})
