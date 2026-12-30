import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BackfillRange } from '../lib/backfillReview'
import { makeWrapper } from '../test/queryWrapper'
import { useBackfillReview } from './useBackfillReview'

const { rpc, from } = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }))

vi.mock('../lib/supabase', () => ({ supabase: { from, rpc } }))

const EVERYTHING: BackfillRange = { from: null, to: null }

let row: { transactions: number; first_on: string | null; last_on: string | null }
let failing: string | null

beforeEach(() => {
  vi.clearAllMocks()
  row = { transactions: 3, first_on: '2020-03-10', last_on: '2024-07-01' }
  failing = null
  rpc.mockImplementation((name: string, args: Record<string, unknown>) => {
    const error = failing === name ? new Error('denied') : null
    if (name === 'answer_backfill_review') {
      return Promise.resolve({ data: error ? null : 2, error })
    }
    const data = args.p_to ? { ...row, transactions: 2 } : row
    return { maybeSingle: () => Promise.resolve({ data: error ? null : data, error }) }
  })
})

function render(range = EVERYTHING) {
  return renderHook(() => useBackfillReview(range), { wrapper: makeWrapper() })
}

describe('useBackfillReview', () => {
  it('reads everything on offer beside what the range holds', async () => {
    const { result } = render({ from: null, to: '2024-06-30' })
    await waitFor(() => expect(result.current.selected).toBe(2))
    expect(result.current.offer).toEqual({
      transactions: 3,
      firstOn: '2020-03-10',
      lastOn: '2024-07-01',
    })
    expect(rpc).toHaveBeenCalledWith('backfill_review_offer', {})
    expect(rpc).toHaveBeenCalledWith('backfill_review_offer', { p_to: '2024-06-30' })
  })

  it('offers nothing when there is nothing to mark', async () => {
    row = { transactions: 0, first_on: null, last_on: null }
    const { result } = render()
    await waitFor(() => expect(result.current.selected).toBe(0))
    expect(result.current.offer).toBeNull()
  })

  it('offers nothing when the read fails', async () => {
    failing = 'backfill_review_offer'
    const { result } = render()
    await waitFor(() => expect(rpc).toHaveBeenCalled())
    expect(result.current.offer).toBeNull()
  })

  it('marks a range, and reads the offer again', async () => {
    const { result } = render()
    await waitFor(() => expect(result.current.offer).not.toBeNull())
    row = { transactions: 0, first_on: null, last_on: null }
    await act(async () => {
      expect(await result.current.answer({ from: '2021-01-01', to: null })).toBe(2)
    })
    expect(rpc).toHaveBeenCalledWith('answer_backfill_review', {
      p_mark_reviewed: true,
      p_from: '2021-01-01',
    })
    await waitFor(() => expect(result.current.offer).toBeNull())
  })

  it('keeps them all without a range', async () => {
    const { result } = render()
    await waitFor(() => expect(result.current.offer).not.toBeNull())
    await act(async () => void (await result.current.answer(null)))
    expect(rpc).toHaveBeenCalledWith('answer_backfill_review', { p_mark_reviewed: false })
  })

  it('rejects when the answer does not save', async () => {
    failing = 'answer_backfill_review'
    const { result } = render()
    await expect(result.current.answer(EVERYTHING)).rejects.toThrow('denied')
  })
})
