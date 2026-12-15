import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeMember, makeMemberAllowance } from '../test/fixtures'
import { makeWrapper } from '../test/queryWrapper'
import { useMemberAllowances, type MemberAllowanceInput } from './useMemberAllowances'

const { builder, useMembers } = await vi.hoisted(async () => {
  const { makeSupabaseBuilder } = await import('../test/supabaseBuilder')
  return {
    builder: makeSupabaseBuilder(['select', 'insert', 'update', 'delete', 'eq', 'order']),
    useMembers: vi.fn(),
  }
})

vi.mock('../lib/supabase', () => ({ supabase: { from: vi.fn(() => builder) } }))
vi.mock('./useMembers', () => ({ useMembers }))

const input: MemberAllowanceInput = {
  amount_cents: 200_00,
  frequency: 'fortnightly',
  interval_count: null,
  destination_account_id: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  builder.result = { data: [makeMemberAllowance()], error: null }
  useMembers.mockReturnValue({
    loading: false,
    members: [makeMember(), makeMember({ id: 'm2', name: 'Bob' })],
  })
})

describe('useMemberAllowances', () => {
  it('exposes the household allowances and its edit', async () => {
    const { result } = renderHook(() => useMemberAllowances(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.allowances).toEqual([makeMemberAllowance()]))
    expect(result.current.loading).toBe(false)

    await act(async () => {
      await result.current.update('al1', input)
      await result.current.reload()
    })

    expect(builder.update).toHaveBeenCalledWith(input)
    expect(builder.insert).not.toHaveBeenCalled()
    expect(builder.delete).not.toHaveBeenCalled()
    expect(builder.eq).toHaveBeenCalledWith('id', 'al1')
  })

  it('reads no allowances in a household with one member', async () => {
    useMembers.mockReturnValue({ loading: false, members: [makeMember()] })
    const { result } = renderHook(() => useMemberAllowances(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.allowances).toEqual([]))
  })

  it('loads until the members do', async () => {
    useMembers.mockReturnValue({ loading: true, members: null })
    const { result } = renderHook(() => useMemberAllowances(), { wrapper: makeWrapper() })
    await waitFor(() => expect(builder.select).toHaveBeenCalled())
    expect(result.current.loading).toBe(true)
    expect(result.current.allowances).toBeNull()
  })
})
