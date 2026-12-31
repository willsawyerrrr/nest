import { describe, expect, it } from 'vitest'
import { render, screen } from '../test/render'
import { PrivacySection } from './PrivacySection'

describe('PrivacySection', () => {
  it('shows the policy with a way to contact the operator and to complain', () => {
    render(<PrivacySection />)

    expect(screen.getByRole('heading', { level: 1, name: 'Privacy policy' })).toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: /^privacy@/ })[0]).toHaveAttribute(
      'href',
      expect.stringMatching(/^mailto:/),
    )
    expect(
      screen.getByRole('link', { name: 'Office of the Australian Information Commissioner' }),
    ).toHaveAttribute('href', expect.stringContaining('oaic.gov.au'))
  })

  it('says what openfeed shares and what disconnecting it deletes', () => {
    render(<PrivacySection />)

    expect(screen.getByText(/names, types and balances, but not their transactions/)).toBeVisible()
    expect(screen.getByText(/deletes the balances it received/)).toBeVisible()
  })
})
