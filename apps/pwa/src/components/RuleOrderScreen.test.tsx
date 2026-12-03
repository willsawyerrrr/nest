import { MemoryRouter } from 'react-router-dom'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { NO_CONDITIONS, type CurrentSpendRule } from '../lib/spendRules'
import { render, screen } from '../test/render'
import { RuleOrderScreen } from './RuleOrderScreen'

function rule(id: string, overrides: Partial<CurrentSpendRule> = {}): CurrentSpendRule {
  return {
    ...NO_CONDITIONS,
    id,
    target_kind: 'budget_line',
    budget_line_id: 'groceries',
    allowance_member_id: null,
    sort_order: 0,
    created_at: '',
    first_valid_from: null,
    description_pattern: id,
    description_match: 'contains',
    ...overrides,
  }
}

const data = {
  rules: [
    rule('woolworths'),
    rule('uber', { target_kind: 'allowance', budget_line_id: null, allowance_member_id: 'm1' }),
  ],
  names: { lines: [{ id: 'groceries', name: 'Groceries' }], members: [], currentMemberId: 'm1' },
  words: { categories: [], accounts: [] },
}

function renderScreen(props: Partial<Parameters<typeof RuleOrderScreen>[0]> = {}) {
  const onMove = vi.fn()
  render(
    <MemoryRouter>
      <RuleOrderScreen
        data={data}
        failed={false}
        failure={null}
        backTo="/budget"
        backLabel="Budget"
        onMove={onMove}
        {...props}
      />
    </MemoryRouter>,
  )
  return onMove
}

describe('RuleOrderScreen', () => {
  it('lists every rule with its target, in order', () => {
    renderScreen()
    expect(screen.getByRole('heading', { name: 'Rule order' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Budget' })).toHaveAttribute('href', '/budget')
    expect(screen.getByText('Groceries')).toBeInTheDocument()
    expect(screen.getByText('Your allowance')).toBeInTheDocument()
    expect(screen.getByText('Payee contains “uber”')).toBeInTheDocument()
  })

  it('moves a rule across targets', async () => {
    const onMove = renderScreen()
    const [first, second] = screen.getAllByRole('button', { name: 'Move rule down' })
    expect(second).toBeDisabled()
    await userEvent.click(first!)
    expect(onMove).toHaveBeenCalledWith(['uber', 'woolworths'])
    const [top, bottom] = screen.getAllByRole('button', { name: 'Move rule up' })
    expect(top).toBeDisabled()
    await userEvent.click(bottom!)
    expect(onMove).toHaveBeenLastCalledWith(['uber', 'woolworths'])
  })

  it('says when there are no rules, and why a move failed', () => {
    renderScreen({ data: { ...data, rules: [] }, failure: 'Could not reorder the rules.' })
    expect(screen.getByText('No rules yet.')).toBeInTheDocument()
    expect(screen.getByText('Could not reorder the rules.')).toBeInTheDocument()
  })
})
