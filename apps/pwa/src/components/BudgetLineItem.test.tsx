import { describe, expect, it } from 'vitest'
import { makeBudgetLine } from '../test/fixtures'
import { render, screen, setWideViewport } from '../test/render'
import { BudgetLineItem } from './BudgetLineItem'

const supabase = makeBudgetLine({
  name: 'Supabase',
  amount_cents: 42_31,
  frequency: 'monthly',
  foreign_currency: 'USD',
  foreign_amount_cents: 27_50,
})

describe('BudgetLineItem', () => {
  it("shows a foreign line's price as charged beside its AUD amount", () => {
    render(<BudgetLineItem line={supabase} />)
    expect(screen.getByText('USD 27.50')).toBeInTheDocument()
    expect(screen.getByText('$42.31')).toBeInTheDocument()
  })

  it('shows the foreign price on the wide row', () => {
    setWideViewport()
    render(<BudgetLineItem line={supabase} />)
    expect(screen.getByText('USD 27.50')).toBeInTheDocument()
  })

  it('shows no foreign price on an AUD line', () => {
    render(<BudgetLineItem line={makeBudgetLine({ amount_cents: 42_31 })} />)
    expect(screen.queryByText(/USD/)).toBeNull()
  })
})
