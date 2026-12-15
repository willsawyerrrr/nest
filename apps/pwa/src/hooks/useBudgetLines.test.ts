import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeBudgetLine } from '../test/fixtures'
import { makeWrapper } from '../test/queryWrapper'
import { useBudgetLines, type BudgetLineInput } from './useBudgetLines'

const { builder } = await vi.hoisted(async () => {
  const { makeSupabaseBuilder } = await import('../test/supabaseBuilder')
  return { builder: makeSupabaseBuilder(['select', 'insert', 'update', 'delete', 'eq', 'order']) }
})

vi.mock('../lib/supabase', () => ({ supabase: { from: vi.fn(() => builder) } }))

const input: BudgetLineInput = {
  line_group: 'needs',
  name: 'Rent',
  amount_cents: 2_000_00,
  frequency: 'fortnightly',
  interval_count: null,
  goal_id: null,
  breakdown_id: null,
  destination_account_id: null,
  gift_recipient_member_id: null,
  is_gift_line: false,
  management_url: null,
  allowance_member_id: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  builder.result = { data: [makeBudgetLine({ id: 'b1' })], error: null }
})

describe('useBudgetLines', () => {
  it('exposes the household budget lines and its mutations', async () => {
    const { result } = renderHook(() => useBudgetLines(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.lines).not.toBeNull())
    expect(result.current.loading).toBe(false)

    await act(async () => {
      await result.current.create(input)
      await result.current.update('b1', input)
      await result.current.remove('b1')
      await result.current.reload()
    })

    expect(builder.insert).toHaveBeenCalledWith({ ...input, household_id: 'h1' })
    expect(builder.update).toHaveBeenCalledWith(input)
    expect(builder.delete).toHaveBeenCalled()
    expect(builder.eq).toHaveBeenCalledWith('id', 'b1')
  })

  it("leaves a foreign-priced line's AUD amount to the database on an update", async () => {
    const { result } = renderHook(() => useBudgetLines(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.lines).not.toBeNull())
    const foreign = { ...input, foreign_currency: 'USD', foreign_amount_cents: 27_50 }

    await act(() => result.current.update('b1', foreign))

    const { amount_cents: _converted, ...written } = foreign
    expect(builder.update).toHaveBeenCalledWith(written)
  })

  describe("on a Brisbane household's own day", () => {
    afterEach(() => vi.useRealTimers())

    const activeIds = async (now: string) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date(now))
      builder.result = {
        data: [
          makeBudgetLine({ id: 'starts', starts_on: '2026-12-01' }),
          makeBudgetLine({ id: 'retires', starts_on: '2026-01-01', retired_on: '2026-12-01' }),
        ],
        error: null,
      }
      const { result } = renderHook(() => useBudgetLines(), {
        wrapper: makeWrapper('Australia/Brisbane'),
      })
      await waitFor(() => expect(result.current.lines).not.toBeNull())
      return result.current.lines?.map((line) => line.id)
    }

    it('starts and retires lines at Brisbane midnight, not Sydney’s', async () => {
      // 12:30am on 1 December in Brisbane.
      expect(await activeIds('2026-11-30T14:30:00Z')).toEqual(['starts'])
      // 11:30pm on 30 November in Brisbane, already 1 December in Sydney.
      expect(await activeIds('2026-11-30T13:30:00Z')).toEqual(['retires'])
    })
  })
})
