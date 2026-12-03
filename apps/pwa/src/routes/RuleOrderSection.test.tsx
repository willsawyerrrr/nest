import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '../test/render'
import { RuleOrderSection } from './RuleOrderSection'

const hooks = vi.hoisted(() => ({ screenProps: null as Record<string, unknown> | null }))

vi.mock('../hooks/useSpendRules', () => ({
  useSpendRules: () => ({ data: null, failed: false, reorder: vi.fn() }),
  useRuleMove: () => ({ failure: null, move: vi.fn() }),
}))
vi.mock('../components/RuleOrderScreen', () => ({
  RuleOrderScreen: (props: Record<string, unknown>) => {
    hooks.screenProps = props
    return <div data-testid="rule-order" />
  },
}))

function renderAt(state: unknown) {
  render(
    <MemoryRouter initialEntries={[{ pathname: '/budget/rules/order', state }]}>
      <Routes>
        <Route path="/budget/rules/order" element={<RuleOrderSection />} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('RuleOrderSection', () => {
  it('returns to the screen that opened it', () => {
    renderAt({ from: '/transactions/payees' })
    expect(screen.getByTestId('rule-order')).toBeInTheDocument()
    expect(hooks.screenProps).toMatchObject({ backTo: '/transactions/payees', backLabel: 'Payees' })
  })

  it('returns to Budget otherwise', () => {
    renderAt({ from: '/elsewhere' })
    expect(hooks.screenProps).toMatchObject({ backTo: '/budget', backLabel: 'Budget' })
    renderAt(null)
    expect(hooks.screenProps).toMatchObject({ backTo: '/budget', backLabel: 'Budget' })
  })
})
