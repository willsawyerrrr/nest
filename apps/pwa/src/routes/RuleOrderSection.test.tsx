import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '../test/render'
import { RuleOrderSection } from './RuleOrderSection'

const hooks = vi.hoisted(() => ({
  screenProps: null as Record<string, unknown> | null,
  move: vi.fn(),
}))

vi.mock('../hooks/useSpendRules', () => ({
  useSpendRules: () => ({ data: null, failed: false, reorder: vi.fn() }),
  useRuleMove: () => ({ failure: null, move: hooks.move }),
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
    ;(hooks.screenProps!.onMove as (order: string[]) => void)(['r2', 'r1'])
    expect(hooks.move).toHaveBeenCalledWith(['r2', 'r1'])
  })

  it('returns to Spending otherwise', () => {
    renderAt({ from: '/elsewhere' })
    expect(hooks.screenProps).toMatchObject({ backTo: '/spending', backLabel: 'Spending' })
    renderAt(null)
    expect(hooks.screenProps).toMatchObject({ backTo: '/spending', backLabel: 'Spending' })
  })
})
