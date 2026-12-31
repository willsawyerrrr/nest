import { afterEach, describe, expect, it } from 'vitest'
import { nativeReturnUrl, takeOpenfeedReturn } from './openfeedReturn'

afterEach(() => window.history.replaceState(null, '', '/'))

describe('takeOpenfeedReturn', () => {
  it.each([
    ['?code=c&state=s&iss=https%3A%2F%2Fi', { code: 'c', state: 's', iss: 'https://i' }],
    ['?error=access_denied&state=s', { error: 'access_denied', state: 's' }],
    ['?grantId=g&consented=true', { grantId: 'g', consented: 'true' }],
    ['?consented=false&reason=x', { consented: 'false', reason: 'x' }],
  ])('takes %s off the address bar', (search, expected) => {
    window.history.replaceState(null, '', `/settings/connections${search}&keep=1#here`)
    expect(takeOpenfeedReturn()).toEqual(expected)
    expect(window.location.href).toMatch(/\/settings\/connections\?keep=1#here$/)
    expect(takeOpenfeedReturn()).toBeNull()
  })

  it('leaves any other address alone', () => {
    window.history.replaceState(null, '', '/settings/connections?code=c')
    expect(takeOpenfeedReturn()).toBeNull()
    expect(window.location.search).toBe('?code=c')
  })
})

it('hands the answer to the native app', () => {
  expect(nativeReturnUrl('?code=c')).toBe('dev.willsawyerrrr.nest:/openfeed/return?code=c')
})
