import { MemoryRouter } from 'react-router-dom'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SpendRulesData, UseSpendRulesResult } from '../hooks/useSpendRules'
import { NO_CONDITIONS, type CurrentSpendRule } from '../lib/spendRules'
import { makeBudgetLine } from '../test/fixtures'
import { render, screen, waitFor, within } from '../test/render'
import { SpendRulesModal } from './SpendRulesModal'

const hooks = vi.hoisted(() => ({ result: null as UseSpendRulesResult | null }))

vi.mock('../hooks/useSpendRules', async (importActual) => ({
  ...(await importActual<typeof import('../hooks/useSpendRules')>()),
  useSpendRules: () => hooks.result,
}))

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

const lines = [makeBudgetLine({ id: 'groceries', name: 'Groceries' })]

const data: SpendRulesData = {
  rules: [rule('coles'), rule('uber', { budget_line_id: 'dining' }), rule('aldi')],
  itemRules: [
    {
      budget_line_id: 'groceries',
      description_pattern: 'Groceries',
      amount_min_cents: 90_00,
      amount_max_cents: 110_00,
      account_id: null,
      starts_on: null,
      retired_on: null,
    },
  ],
  lines,
  transactions: [
    {
      id: 't1',
      description: 'Woolworths Metro',
      amount_cents: -45_10,
      posted_at: '2026-11-20T02:00:00Z',
      account_id: 'spending',
      covered_from_account_id: null,
      external_category: null,
      up_message: null,
      up_note: null,
      notes: null,
    },
  ],
  resolutions: [
    {
      transaction_id: 't1',
      reason: 'default',
      rule_id: null,
      target_kind: 'not_budgeted',
      budget_line_id: null,
      allowance_member_id: null,
    },
  ],
  names: { lines, members: [], currentMemberId: 'm1' },
  words: { categories: [], accounts: [] },
  today: '2026-12-03',
  localDay: (postedAt) => postedAt.slice(0, 10),
}

function setup() {
  hooks.result = {
    data,
    failed: false,
    create: vi.fn().mockResolvedValue(null),
    update: vi.fn().mockResolvedValue(null),
    retire: vi.fn().mockResolvedValue(undefined),
    preview: vi.fn().mockResolvedValue([]),
    reorder: vi.fn().mockResolvedValue(null),
  }
  render(
    <MemoryRouter initialEntries={['/budget']}>
      <SpendRulesModal
        rules={{ target: { kind: 'budget_line', id: 'groceries' }, title: 'Rules for Groceries' }}
        onClose={vi.fn()}
      />
    </MemoryRouter>,
  )
  return hooks.result
}

describe('SpendRulesModal', () => {
  beforeEach(() => {
    hooks.result = null
  })

  it('shows the item’s own rule above its rules, and links to the rule order', () => {
    setup()
    const item = screen.getByTestId('item-spend-rule')
    expect(within(item).getByText('Payee contains “Groceries”')).toBeInTheDocument()
    expect(within(item).getByText('Amount is $90.00 to $110.00')).toBeInTheDocument()
    expect(screen.getAllByTestId('spend-rule-row')).toHaveLength(2)
    expect(screen.queryByText('Payee contains “uber”')).toBeNull()
    expect(screen.getByRole('link', { name: 'Rule order' })).toHaveAttribute(
      'href',
      '/budget/rules/order',
    )
  })

  it('moves a rule among the target’s own, keeping the others in place', async () => {
    const result = setup()
    await userEvent.click(screen.getAllByRole('button', { name: 'Move rule down' })[0]!)
    expect(result.reorder).toHaveBeenCalledWith(['aldi', 'uber', 'coles'])
  })

  it('previews a new rule’s matches and adds it', async () => {
    const result = setup()
    await userEvent.click(screen.getByRole('button', { name: 'Add rule' }))
    await userEvent.type(screen.getByRole('textbox', { name: 'Payee' }), 'woolworths')
    expect(
      screen.getByText('Would count 1 transaction from the last 90 days here'),
    ).toBeInTheDocument()
    expect(screen.getByText('20 Nov 2026 · now Not budgeted')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Add rule' }))
    await waitFor(() =>
      expect(result.create).toHaveBeenCalledWith(
        { kind: 'budget_line', id: 'groceries' },
        expect.objectContaining({ description_pattern: 'woolworths' }),
        null,
        new Set(),
      ),
    )
  })

  it('previews a backdated stop before stopping the rule', async () => {
    const result = setup()
    await userEvent.click(screen.getAllByRole('button', { name: 'Stop rule' })[0]!)
    await userEvent.click(screen.getByRole('switch', { name: /Also apply to earlier/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Preview changes' }))
    expect(result.preview).toHaveBeenCalledWith({
      id: 'coles',
      retire: true,
      applyFrom: '2026-07-01',
    })
    expect(await screen.findByText('No earlier transactions would move.')).toBeInTheDocument()
    const submit = screen
      .getAllByRole('button', { name: 'Stop rule' })
      .find((button) => button.getAttribute('type') === 'submit')
    await userEvent.click(submit!)
    await waitFor(() => expect(result.retire).toHaveBeenCalledWith('coles', '2026-07-01'))
  })
})
