import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { supabase } from '../lib/supabase'
import { useUpConnection } from './useUpConnection'

vi.mock('../lib/supabase', () => ({
  supabase: { functions: { invoke: vi.fn() } },
}))

const invoke = vi.mocked(supabase.functions.invoke)

describe('useUpConnection', () => {
  beforeEach(() => {
    invoke.mockReset()
    invoke.mockResolvedValue({ data: null, error: null })
  })

  it('connect sends the token and history range to up-connect, then refreshes members', async () => {
    const reload = vi.fn().mockResolvedValue(undefined)
    const { result } = renderHook(() => useUpConnection(reload))

    await act(async () => {
      await result.current.connect('up:yeah:secret', 'all_time')
    })

    expect(invoke).toHaveBeenCalledWith('up-connect', {
      body: { token: 'up:yeah:secret', history: 'all_time' },
    })
    expect(reload).toHaveBeenCalledOnce()
    expect(result.current.busy).toBe(false)
  })

  it('disconnect calls up-disconnect, then refreshes members', async () => {
    const reload = vi.fn().mockResolvedValue(undefined)
    const { result } = renderHook(() => useUpConnection(reload))

    await act(async () => {
      await result.current.disconnect()
    })

    expect(invoke).toHaveBeenCalledWith('up-disconnect', { body: {} })
    expect(reload).toHaveBeenCalledOnce()
  })

  it('surfaces an edge-function error and does not refresh', async () => {
    const reload = vi.fn().mockResolvedValue(undefined)
    invoke.mockResolvedValue({ data: null, error: new Error('rejected') })
    const { result } = renderHook(() => useUpConnection(reload))

    await expect(result.current.connect('bad', 'none')).rejects.toThrow('rejected')
    expect(reload).not.toHaveBeenCalled()
  })

  it('surfaces a disconnect error and does not refresh', async () => {
    const reload = vi.fn().mockResolvedValue(undefined)
    invoke.mockResolvedValue({ data: null, error: new Error('rejected') })
    const { result } = renderHook(() => useUpConnection(reload))

    await expect(result.current.disconnect()).rejects.toThrow('rejected')
    expect(reload).not.toHaveBeenCalled()
  })
})
