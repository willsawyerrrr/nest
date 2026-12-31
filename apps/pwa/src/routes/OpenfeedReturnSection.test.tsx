import { afterEach, expect, it, vi } from 'vitest'
import { render, screen } from '../test/render'
import { OpenfeedReturnSection } from './OpenfeedReturnSection'

const original = window.location
afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: original })
})

it('hands openfeed’s answer to the native app, with a link as the fallback', () => {
  const replace = vi.fn()
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { search: '?code=c&state=s', replace },
  })
  render(<OpenfeedReturnSection />)

  const url = 'dev.willsawyerrrr.nest:/openfeed/return?code=c&state=s'
  expect(replace).toHaveBeenCalledWith(url)
  expect(screen.getByRole('link', { name: 'Open Nest' })).toHaveAttribute('href', url)
})
