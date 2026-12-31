import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { render, screen } from '../test/render'
import { GetStartedCard } from './GetStartedCard'

describe('GetStartedCard', () => {
  it('links each step to its screen and names whether it is done', () => {
    render(
      <MemoryRouter>
        <GetStartedCard
          steps={[
            { title: 'Add your income', description: 'Your pay.', to: '/inflows', done: true },
            { title: 'Add your budget', description: 'Your bills.', to: '/budget', done: false },
          ]}
        />
      </MemoryRouter>,
    )
    expect(screen.getByRole('heading', { name: 'Get started' })).toBeInTheDocument()
    expect(screen.getByText('Set these up to see where your money goes.')).toBeInTheDocument()

    const income = screen.getByRole('link', { name: /^Add your income \(done\)/ })
    expect(income).toHaveAttribute('href', '/inflows')
    expect(income.querySelector('.tabler-icon-check')).not.toBeNull()

    const budget = screen.getByRole('link', { name: /^Add your budget \(not done\)/ })
    expect(budget).toHaveAttribute('href', '/budget')
    expect(budget.querySelector('.tabler-icon-check')).toBeNull()
  })
})
