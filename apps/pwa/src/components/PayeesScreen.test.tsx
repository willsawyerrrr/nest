import { MemoryRouter } from 'react-router-dom'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { spendChoices } from '../lib/countsToward'
import type { PayeeSetupPresentation, PayeeSetupRow } from '../lib/payees'
import { makeSpendTargets } from '../test/fixtures'
import { render, screen, within } from '../test/render'
import { PayeesScreen } from './PayeesScreen'

const onSend = vi.fn()
const onDismiss = vi.fn()
const groceries = { kind: 'budget_line', id: 'l1' } as const

function row(overrides: Partial<PayeeSetupRow> = {}): PayeeSetupRow {
  return {
    id: 'woolworths',
    payee: 'Woolworths',
    spentCents: 120_00,
    detail: '3 payments · Counts toward Not budgeted · By default',
    suggestion: null,
    ...overrides,
  }
}

function renderScreen(presentation: Partial<PayeeSetupPresentation> = {}) {
  return render(
    <MemoryRouter>
      <PayeesScreen
        presentation={{
          toSort: [row()],
          sorted: [],
          choices: spendChoices(makeSpendTargets(), '2026-11-20'),
          ...presentation,
        }}
        onSend={onSend}
        onDismiss={onDismiss}
      />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  onSend.mockResolvedValue(null)
})

describe('PayeesScreen', () => {
  it('lists each payee to sort and sends one somewhere', async () => {
    renderScreen()
    const payee = screen.getByTestId('payee-row')
    expect(within(payee).getByText('Woolworths')).toBeInTheDocument()
    expect(within(payee).getByText('$120.00')).toBeInTheDocument()
    expect(screen.queryByText('Sorted by rules')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Send Woolworths to' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Groceries' }))
    expect(onSend).toHaveBeenCalledWith('Woolworths', groceries)
  })

  it('shows a refused send', async () => {
    onSend.mockResolvedValue('Could not save this rule. Please try again.')
    renderScreen()
    await userEvent.click(screen.getByRole('button', { name: 'Send Woolworths to' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Not budgeted' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save this rule.')
  })

  it('offers a suggested rule, or sets it aside', async () => {
    renderScreen({
      toSort: [row({ suggestion: { target: groceries, name: 'Groceries', count: 4 } })],
    })
    await userEvent.click(screen.getByRole('button', { name: 'Make it a rule' }))
    expect(onSend).toHaveBeenCalledWith('Woolworths', groceries)
    await userEvent.click(screen.getByRole('button', { name: 'Not now' }))
    expect(onDismiss).toHaveBeenCalledWith('Woolworths', groceries)
  })

  it('says when every payee is sorted, listing those rules place', () => {
    renderScreen({ toSort: [], sorted: [row({ id: 'gym', payee: 'Gym' })] })
    expect(screen.getByText('Every payee is sorted.')).toBeInTheDocument()
    expect(screen.getByText('Sorted by rules')).toBeInTheDocument()
    expect(screen.getByText('Gym')).toBeInTheDocument()
  })

  it('links to the rule order', () => {
    renderScreen()
    expect(screen.getByRole('link', { name: 'Rule order' })).toHaveAttribute(
      'href',
      '/budget/rules/order',
    )
  })
})
