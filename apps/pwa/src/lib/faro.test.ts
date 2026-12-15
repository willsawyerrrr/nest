import { describe, expect, it } from 'vitest'
import { scrubUrls } from './faro'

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
