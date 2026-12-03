import { MemoryRouter } from 'react-router-dom'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SpendRulesData, UseSpendRulesResult } from '../hooks/useSpendRules'
import { NO_CONDITIONS, type CurrentSpendRule } from '../lib/spendRules'
import { makeBudgetLine } from '../test/fixtures'
import { fireEvent, render, screen, waitFor, within } from '../test/render'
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
  words: {
    categories: [
      { id: 'home', name: 'Home', parent_id: null },
      { id: 'groceries', name: 'Groceries', parent_id: 'home' },
    ] as SpendRulesData['words']['categories'],
    accounts: [{ id: 'a1', name: 'Spending' }],
  },
  today: '2026-12-03',
  localDay: (postedAt) => postedAt.slice(0, 10),
}

function setup(overrides: Partial<SpendRulesData> = {}) {
  hooks.result = {
    data: { ...data, ...overrides },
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

  it('edits every condition, previews a backdate, and saves', async () => {
    const user = userEvent.setup()
    const result = setup()
    const moves = Array.from({ length: 21 }, (_, index) => ({
      transaction_id: `t${index}`,
      posted_at: '2026-11-20T02:00:00Z',
      amount_cents: 1_00,
      from_target_kind: 'not_budgeted',
      from_budget_line_id: null,
      from_allowance_member_id: null,
      to_target_kind: 'budget_line',
      to_budget_line_id: 'groceries',
      to_allowance_member_id: null,
    }))
    vi.mocked(result.preview).mockResolvedValue(moves as never)
    await user.click(screen.getAllByRole('button', { name: 'Edit rule' })[0]!)
    expect(screen.getByRole('textbox', { name: 'Payee' })).toHaveValue('coles')
    await user.click(screen.getByRole('radio', { name: 'Is' }))
    await user.click(screen.getAllByLabelText('Up category is one of')[0]!)
    await user.click(await screen.findByRole('option', { name: 'Groceries' }))
    await user.click(screen.getAllByLabelText('Account is one of')[0]!)
    await user.click(await screen.findByRole('option', { name: 'Spending' }))
    await user.click(screen.getByRole('radio', { name: 'Exactly' }))
    await user.type(screen.getByRole('textbox', { name: 'Amount' }), '12')
    await user.click(screen.getByRole('radio', { name: 'Between' }))
    await user.type(screen.getByRole('textbox', { name: 'Lowest amount' }), '10')
    await user.type(screen.getByRole('textbox', { name: 'Highest amount' }), '20')
    await user.type(
      screen.getByRole('textbox', { name: 'Up message, Up note or Nest note contains' }),
      'lunch',
    )
    await user.click(screen.getByRole('switch', { name: /Also apply to earlier/ }))
    const from = screen.getByRole('textbox', { name: 'From' })
    await user.clear(from)
    await user.type(from, '1 Aug 2026')
    await user.click(screen.getByRole('button', { name: 'Preview changes' }))
    expect(await screen.findByText('21 earlier transactions would move:')).toBeInTheDocument()
    expect(screen.getByText('and 1 more')).toBeInTheDocument()
    expect(result.preview).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'coles', target: undefined }),
    )
    await user.click(screen.getByRole('button', { name: 'Save rule' }))
    await waitFor(() =>
      expect(result.update).toHaveBeenCalledWith(
        'coles',
        {
          description_pattern: 'coles',
          description_match: 'equals',
          up_category_ids: ['groceries'],
          account_ids: ['a1'],
          amount_cents: null,
          amount_min_cents: 10_00,
          amount_max_cents: 20_00,
          text_pattern: 'lunch',
        },
        expect.any(String),
        new Set(),
      ),
    )
  })

  it('names the rules ahead and puts a new rule ahead of them', async () => {
    const user = userEvent.setup()
    const result = setup({
      rules: [...data.rules, rule('woolworths', { budget_line_id: 'dining' })],
    })
    await user.click(screen.getByRole('button', { name: 'Add rule' }))
    await user.type(screen.getByRole('textbox', { name: 'Payee' }), 'woolworths')
    expect(screen.getByText('A rule ahead takes 1 transaction it matches:')).toBeInTheDocument()
    await user.click(screen.getByRole('switch', { name: /Put this rule ahead/ }))
    await user.click(screen.getByRole('button', { name: 'Add rule' }))
    await waitFor(() =>
      expect(result.create).toHaveBeenCalledWith(
        { kind: 'budget_line', id: 'groceries' },
        expect.anything(),
        null,
        new Set(['woolworths']),
      ),
    )
  })

  it('names a refused save and a refused stop', async () => {
    const user = userEvent.setup()
    const result = setup()
    vi.mocked(result.create).mockRejectedValue({ message: 'spend_rule_retired' })
    await user.click(screen.getByRole('button', { name: 'Add rule' }))
    const payee = screen.getByRole('textbox', { name: 'Payee' })
    fireEvent.submit(payee.closest('form')!)
    expect(result.create).not.toHaveBeenCalled()
    await user.type(payee, 'x')
    await user.click(screen.getByRole('button', { name: 'Add rule' }))
    expect(
      await screen.findByText('This rule has stopped. Add a new one instead.'),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    vi.mocked(result.retire).mockRejectedValue(null)
    await user.click(screen.getAllByRole('button', { name: 'Stop rule' })[0]!)
    const stop = screen
      .getAllByRole('button', { name: 'Stop rule' })
      .find((button) => button.getAttribute('type') === 'submit')!
    await user.click(stop)
    expect(
      await screen.findByText('Could not save this rule. Please try again.'),
    ).toBeInTheDocument()
  })

  it('ignores a second submit while one is in flight', async () => {
    const user = userEvent.setup()
    const result = setup()
    vi.mocked(result.retire).mockReturnValue(new Promise(() => {}))
    vi.mocked(result.create).mockReturnValue(new Promise(() => {}))
    await user.click(screen.getAllByRole('button', { name: 'Stop rule' })[0]!)
    const form = screen.getByText('Stop this rule').closest('form')!
    fireEvent.submit(form)
    fireEvent.submit(form)
    expect(result.retire).toHaveBeenCalledTimes(1)
  })
})
