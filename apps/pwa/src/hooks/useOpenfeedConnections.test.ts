import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeWrapper } from '../test/queryWrapper'
import { useOpenfeedConnections } from './useOpenfeedConnections'

const { builder, invoke } = await vi.hoisted(async () => {
  const { makeSupabaseBuilder } = await import('../test/supabaseBuilder')
  return {
    builder: makeSupabaseBuilder(['select']),
    invoke: (await import('vitest')).vi.fn(),
  }
})

vi.mock('../lib/supabase', () => ({
  supabase: { from: vi.fn(() => builder), functions: { invoke } },
}))

const connection = { member_id: 'm1', status: 'active', institution_names: ['ANZ'] }
const original = window.location

/** Replaces `window.location` with one that records where the page is sent. */
function trackLocation() {
  const location = {
    href: '',
    search: original.search,
    pathname: original.pathname,
    hash: original.hash,
  }
  Object.defineProperty(window, 'location', { configurable: true, value: location })
  return location
}

/** Answers each function by name. */
function answer(replies: Record<string, unknown>) {
  invoke.mockImplementation((name: string) => Promise.resolve(replies[name]))
}

const called = () => invoke.mock.calls.map(([name]) => name as string)
const refused = (code: string) => ({
  data: null,
  error: Object.assign(new Error('generic'), { context: Response.json({ code }) }),
})

const mount = () => renderHook(() => useOpenfeedConnections(), { wrapper: makeWrapper() })

beforeEach(() => {
  vi.clearAllMocks()
  builder.result = { data: [connection], error: null }
})

afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: original })
  window.history.replaceState(null, '', '/')
})

describe('useOpenfeedConnections', () => {
  it('loads the readable columns and completes nothing on a plain mount', async () => {
    const { result } = mount()
    await waitFor(() => expect(result.current.connections).toEqual([connection]))
    expect(builder.select).toHaveBeenCalledWith(
      'member_id, status, institution_names, balances_unavailable, last_synced_at, created_at, updated_at',
    )
    expect(invoke).not.toHaveBeenCalled()
  })

  it('leaves connections null when the load fails', async () => {
    builder.result = { data: null, error: new Error('boom') }
    const { result } = mount()
    await waitFor(() => expect(builder.select).toHaveBeenCalled())
    expect(result.current.connections).toBeNull()
  })

  it('sends the member to openfeed, staying busy as the page leaves', async () => {
    const location = trackLocation()
    answer({ 'openfeed-connect': { data: { url: 'https://auth.example/x' }, error: null } })
    const { result } = mount()
    await act(() => result.current.connect())
    expect(invoke).toHaveBeenCalledWith('openfeed-connect', { body: { platform: 'web' } })
    expect(location.href).toBe('https://auth.example/x')
    expect(result.current.busy).toBe(true)
  })

  it('reports a refused connect by its code, until dismissed', async () => {
    answer({ 'openfeed-connect': refused('bank_connections_unavailable') })
    const { result } = mount()
    await act(() => result.current.connect())
    expect(result.current.result).toEqual({
      status: 'failed',
      code: 'bank_connections_unavailable',
    })
    expect(result.current.busy).toBe(false)
    act(() => result.current.dismissResult())
    expect(result.current.result).toBeNull()
  })

  it('completes a returned sign-in, then syncs', async () => {
    window.history.replaceState(null, '', '/settings/connections?code=c&state=s&iss=i')
    answer({
      'openfeed-connect-complete': { data: { status: 'connected' }, error: null },
      'openfeed-sync': { data: {}, error: null },
    })
    const { result } = mount()
    await waitFor(() => expect(called()).toEqual(['openfeed-connect-complete', 'openfeed-sync']))
    expect(invoke).toHaveBeenCalledWith('openfeed-connect-complete', {
      body: { code: 'c', state: 's', iss: 'i' },
    })
    await waitFor(() => expect(result.current.busy).toBe(false))
    expect(result.current.result).toEqual({ status: 'connected' })
    expect(window.location.search).toBe('')
  })

  it('goes on to the consent page a first-time member needs', async () => {
    window.history.replaceState(null, '', '/settings/connections?code=c&state=s&iss=i')
    answer({
      'openfeed-connect-complete': {
        data: { status: 'consent_required', url: 'https://consent.example/y' },
        error: null,
      },
    })
    let location: ReturnType<typeof trackLocation> | undefined
    invoke.mockImplementationOnce(() => {
      location = trackLocation()
      return Promise.resolve({
        data: { status: 'consent_required', url: 'https://consent.example/y' },
        error: null,
      })
    })
    mount()
    await waitFor(() => expect(location?.href).toBe('https://consent.example/y'))
    expect(called()).toEqual(['openfeed-connect-complete'])
  })

  it('syncs nothing after a declined consent or a failed completion', async () => {
    window.history.replaceState(null, '', '/settings/connections?consented=false')
    answer({ 'openfeed-connect-complete': { data: { status: 'declined' }, error: null } })
    const declined = mount()
    await waitFor(() => expect(declined.result.current.result).toEqual({ status: 'declined' }))

    window.history.replaceState(null, '', '/settings/connections?grantId=g&consented=true')
    answer({ 'openfeed-connect-complete': refused('connection_expired') })
    const failed = mount()
    await waitFor(() =>
      expect(failed.result.current.result).toEqual({
        status: 'failed',
        code: 'connection_expired',
      }),
    )
    expect(called()).not.toContain('openfeed-sync')
  })

  it.each([
    [true, null],
    [false, { status: 'consent_remains' }],
  ])('disconnects, with the consent revoked: %s', async (revoked, expected) => {
    answer({ 'openfeed-disconnect': { data: { connected: false, revoked }, error: null } })
    const { result } = mount()
    await waitFor(() => expect(result.current.connections).not.toBeNull())
    builder.result = { data: [], error: null }
    await act(() => result.current.disconnect())
    expect(result.current.result).toEqual(expected)
    await waitFor(() => expect(result.current.connections).toEqual([]))
  })

  it('reports a failed disconnect', async () => {
    answer({ 'openfeed-disconnect': { data: null, error: new Error('down') } })
    const { result } = mount()
    await act(() => result.current.disconnect())
    expect(result.current.result).toEqual({ status: 'failed', code: null })
  })
})
