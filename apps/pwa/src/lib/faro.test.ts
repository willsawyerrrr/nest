import type { TransportItem } from '@grafana/faro-web-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { initFaro, scrubItem, scrubUrls } from './faro'

const { initializeFaro, TracingInstrumentation } = vi.hoisted(() => ({
  initializeFaro: vi.fn(),
  TracingInstrumentation: vi.fn(),
}))

vi.mock('@grafana/faro-web-sdk', () => ({
  getWebInstrumentations: (options: unknown) => [{ web: options }],
  initializeFaro,
}))
vi.mock('@grafana/faro-web-tracing', () => ({ TracingInstrumentation }))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

describe('scrubUrls', () => {
  it('redacts the EOFY share token', () => {
    expect(scrubUrls('https://nest.example/share/eofy/abc123?x=1')).toBe(
      'https://nest.example/share/eofy/[redacted]?x=1',
    )
  })

  it('redacts auth tokens and codes in a query or fragment', () => {
    expect(
      scrubUrls('https://nest.example/#access_token=a.b.c&expires_in=3600&refresh_token=r1'),
    ).toBe('https://nest.example/#access_token=[redacted]&expires_in=3600&refresh_token=[redacted]')
    expect(scrubUrls('https://nest.example/oauth/consent?code=xyz&state=s')).toBe(
      'https://nest.example/oauth/consent?code=[redacted]&state=s',
    )
  })

  it('leaves other URLs alone', () => {
    const url = 'https://db.example/rest/v1/budget_line?select=*&household_id=eq.1'
    expect(scrubUrls(url)).toBe(url)
  })
})

describe('scrubItem', () => {
  it('scrubs every string in an item', () => {
    const item = {
      type: 'event',
      payload: { attributes: { url: 'https://nest.example/share/eofy/t0k' } },
      meta: { page: { url: 'https://nest.example/?code=c' } },
    } as unknown as TransportItem
    expect(scrubItem(item)).toEqual({
      type: 'event',
      payload: { attributes: { url: 'https://nest.example/share/eofy/[redacted]' } },
      meta: { page: { url: 'https://nest.example/?code=[redacted]' } },
    })
  })
})

describe('initFaro', () => {
  it('does nothing without a collector URL', () => {
    vi.stubEnv('VITE_FARO_URL', '')
    initFaro()
    expect(initializeFaro).not.toHaveBeenCalled()
  })

  it('starts Faro, propagating traces only to the edge functions', () => {
    vi.stubEnv('VITE_FARO_URL', 'https://faro.example/collect/key')
    vi.stubEnv('VITE_SUPABASE_URL', 'https://db.example.co')
    initFaro()
    expect(initializeFaro).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://faro.example/collect/key',
        app: expect.objectContaining({ name: 'nest-pwa' }),
        instrumentations: [{ web: { captureConsole: false } }, expect.anything()],
        beforeSend: scrubItem,
      }),
    )
    const [[options]] = TracingInstrumentation.mock.calls as [
      [{ instrumentationOptions: { propagateTraceHeaderCorsUrls: [RegExp] } }],
    ]
    const [pattern] = options.instrumentationOptions.propagateTraceHeaderCorsUrls
    expect(pattern.test('https://db.example.co/functions/v1/eofy-share')).toBe(true)
    expect(pattern.test('https://db.example.co/rest/v1/budget_line')).toBe(false)
    expect(pattern.test('https://dbXexample.co/functions/v1/x')).toBe(false)
  })
})
