import { describe, expect, it } from 'vitest'
import { render, screen } from '../test/render'
import { GroupSection } from './GroupSection'

describe('GroupSection', () => {
  it('renders the title, its subtotal for the period, and its children', () => {
    render(
      <GroupSection title="Needs" subtotalCents={12345} period="monthly">
        <div>child content</div>
      </GroupSection>,
    )

    expect(screen.getByRole('heading', { name: 'Needs' })).toBeInTheDocument()
    expect(screen.getByLabelText('Needs monthly subtotal')).toHaveTextContent('$123.45 / mo')
    expect(screen.getByText('child content')).toBeInTheDocument()
  })
})
