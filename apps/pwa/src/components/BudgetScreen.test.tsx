import { MemoryRouter } from 'react-router-dom'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { budgetSpendPeriods } from '../lib/spend'
import {
  makeActualSpend,
  makeBudgetLine,
  makeMemberAllowance,
  makeTemporaryItem,
} from '../test/fixtures'
import { render, screen, waitFor, within } from '../test/render'
import { BudgetScreen } from './BudgetScreen'

const TODAY = '2026-06-01'

function renderScreen(overrides: Partial<Parameters<typeof BudgetScreen>[0]> = {}) {
  const props: Parameters<typeof BudgetScreen>[0] = {
    today: TODAY,
    lines: [makeBudgetLine({ id: 'l1', line_group: 'needs', name: 'Rent' })],
    goals: [],
    accounts: [],
    breakdowns: [],
    temporaryItems: [makeTemporaryItem({ id: 't1', name: 'Holiday' })],
    members: [],
    allowances: [],
    currentMemberId: 'm1',
    onUpdateAllowance: vi.fn(),
    onCreateLine: vi.fn(),
    onUpdateLine: vi.fn(),
    onUpdateDerivedLine: vi.fn(),
    onDeleteLine: vi.fn(),
    onCreateItem: vi.fn(),
    onUpdateItem: vi.fn(),
    onDeleteItem: vi.fn(),
    ...overrides,
  }
  render(
    <MemoryRouter>
      <BudgetScreen {...props} />
    </MemoryRouter>,
  )
  return props
}

describe('BudgetScreen', () => {
  it('shows the fortnight’s actual spend beside the plan', () => {
    renderScreen({ actual: makeActualSpend() })
    expect(screen.getByText('Spent this fortnight')).toBeInTheDocument()
    expect(screen.getByLabelText('Reconciled fortnight')).toHaveTextContent(
      '12 Nov 2026 – 25 Nov 2026',
    )
    expect(screen.getByRole('button', { name: 'Next fortnight' })).toBeDisabled()
    expect(screen.getByText('$45.10 not budgeted (incl. $45.10 pending)')).toBeInTheDocument()
    expect(screen.getByLabelText('Needs actual spend $120.00 spent')).toBeInTheDocument()
    expect(screen.getByText('This fortnight · $120.00 of $500.00')).toBeInTheDocument()
  })

  it('steps to the previous fortnight and names a failed read', async () => {
    const user = userEvent.setup()
    const actual = makeActualSpend({ failed: true, isCurrent: false })
    renderScreen({ actual })
    await user.click(screen.getByRole('button', { name: 'Previous fortnight' }))
    await user.click(screen.getByRole('button', { name: 'Next fortnight' }))
    expect(actual.previous).toHaveBeenCalled()
    expect(actual.next).toHaveBeenCalled()
    expect(screen.getByText('Could not load spending. Please try again.')).toBeInTheDocument()
  })

  it('opens an item’s and Not budgeted’s rules', async () => {
    const user = userEvent.setup()
    const onOpenRules = vi.fn()
    renderScreen({ actual: makeActualSpend(), onOpenRules })
    await user.click(screen.getByRole('button', { name: 'Rules for Rent' }))
    expect(onOpenRules).toHaveBeenCalledWith({
      target: { kind: 'budget_line', id: 'l1' },
      title: 'Rules for Rent',
    })
    await user.click(screen.getByRole('button', { name: 'Not budgeted rules' }))
    expect(onOpenRules).toHaveBeenLastCalledWith({
      target: { kind: 'not_budgeted' },
      title: 'Not budgeted rules',
    })
  })

  it('opens the signed-in member’s allowance rules', async () => {
    const user = userEvent.setup()
    const onOpenRules = vi.fn()
    renderScreen({
      members: [{ id: 'm1', name: 'Ada' }],
      allowances: [makeMemberAllowance()],
      onOpenRules,
    })
    await user.click(screen.getByRole('button', { name: 'Rules for Ada’s allowance' }))
    expect(onOpenRules).toHaveBeenCalledWith({
      target: { kind: 'allowance', id: 'm1' },
      title: 'Rules for Ada’s allowance',
    })
  })

  it('offers no rules without a way to open them, as in planning mode', () => {
    renderScreen({ actual: makeActualSpend() })
    expect(screen.queryByRole('button', { name: 'Rules for Rent' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Not budgeted rules' })).toBeNull()
  })

  it('shows each allowance’s spend', () => {
    renderScreen({
      members: [
        { id: 'm1', name: 'Ada' },
        { id: 'm2', name: 'Bo' },
      ],
      allowances: [makeMemberAllowance(), makeMemberAllowance({ id: 'al2', member_id: 'm2' })],
      actual: makeActualSpend(),
    })
    expect(screen.getAllByText('This fortnight · $0.00 of $200.00')).toHaveLength(2)
  })

  it('lists the lines in the plan during an earlier fortnight, a stopped one read-only', () => {
    const periods = budgetSpendPeriods(
      { periodStart: '2026-10-29', periodEnd: '2026-11-11' },
      '2026-11-20',
    )
    renderScreen({
      allLines: [
        makeBudgetLine({ id: 'l1', line_group: 'needs', name: 'Rent' }),
        makeBudgetLine({
          id: 'l2',
          line_group: 'needs',
          name: 'Old gym',
          retired_on: '2026-11-05',
        }),
        makeBudgetLine({ id: 'l3', line_group: 'needs', name: 'Gone', retired_on: '2026-10-01' }),
      ],
      actual: makeActualSpend({ periods, byPeriod: new Map(), isCurrent: false }),
    })
    expect(screen.getByText('Spent that fortnight')).toBeInTheDocument()
    expect(screen.getByText('Old gym')).toBeInTheDocument()
    expect(screen.queryByText('Gone')).not.toBeInTheDocument()
    const card = screen.getByText('Old gym').closest('.mantine-Card-root') as HTMLElement
    expect(within(card).queryByRole('button', { name: /edit/i })).not.toBeInTheDocument()
  })

  it('renders the budget-line list and the temporary-item list', () => {
    renderScreen()
    expect(screen.getByRole('heading', { name: 'Budget' })).toBeInTheDocument()
    expect(screen.getByText('Rent')).toBeInTheDocument()
    expect(screen.getByText('Holiday')).toBeInTheDocument()
  })

  it('routes a budget-line delete through onDeleteLine', async () => {
    const user = userEvent.setup()
    const onDeleteLine = vi.fn()
    renderScreen({ onDeleteLine })

    const card = screen.getByText('Rent').closest('.mantine-Card-root') as HTMLElement
    await user.click(within(card).getByRole('button', { name: /delete/i }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^delete$/i }))

    await waitFor(() => expect(onDeleteLine).toHaveBeenCalledWith('l1'))
  })

  it('opens a prefilled Discretionary add form for a promoted wishlist item and clears it on save', async () => {
    const user = userEvent.setup()
    const onCreateLine = vi.fn().mockResolvedValue(undefined)
    const onPromoteConsumed = vi.fn()
    renderScreen({
      promoteDraft: { name: 'New couch', amountCents: 3_500_00 },
      onCreateLine,
      onPromoteConsumed,
    })

    expect(screen.getByText(/new budget item from your wishlist item/i)).toBeInTheDocument()
    const form = screen.getByText(/new budget item from your wishlist item/i).closest('div')!
    expect(within(form).getByLabelText(/name/i)).toHaveValue('New couch')

    await user.click(within(form).getByRole('button', { name: /add item/i }))
    await waitFor(() =>
      expect(onCreateLine).toHaveBeenCalledWith(
        expect.objectContaining({
          line_group: 'discretionary',
          name: 'New couch',
          amount_cents: 3_500_00,
        }),
      ),
    )
    expect(onPromoteConsumed).toHaveBeenCalledOnce()
  })

  it('clears a promoted wishlist budget draft when its form is cancelled', async () => {
    const user = userEvent.setup()
    const onPromoteConsumed = vi.fn()
    renderScreen({ promoteDraft: { name: 'New couch', amountCents: 3_500_00 }, onPromoteConsumed })

    const form = screen.getByText(/new budget item from your wishlist item/i).closest('div')!
    await user.click(within(form).getByRole('button', { name: /cancel/i }))
    expect(onPromoteConsumed).toHaveBeenCalledOnce()
  })

  it('routes a temporary-item delete through onDeleteItem', async () => {
    const user = userEvent.setup()
    const onDeleteItem = vi.fn()
    renderScreen({ onDeleteItem })

    const card = screen.getByText('Holiday').closest('.mantine-Card-root') as HTMLElement
    await user.click(within(card).getByRole('button', { name: /delete/i }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^delete$/i }))

    await waitFor(() => expect(onDeleteItem).toHaveBeenCalledWith('t1'))
  })

  it('lists each member’s allowance and offers it on a new Discretionary item', async () => {
    const user = userEvent.setup()
    renderScreen({
      members: [{ id: 'm1', name: 'Ada' }],
      allowances: [makeMemberAllowance()],
    })

    expect(screen.getByRole('heading', { name: 'Spending allowances' })).toBeInTheDocument()
    expect(screen.getByText('Ada’s allowance')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Add Discretionary item' }))
    await user.click(screen.getByRole('combobox', { name: /draw from allowance/i }))
    expect(await screen.findByRole('option', { name: 'Ada’s allowance' })).toBeInTheDocument()
  })

  it('lists the allowances inside the Discretionary group', () => {
    renderScreen({
      members: [{ id: 'm1', name: 'Ada' }],
      allowances: [makeMemberAllowance()],
    })

    const headings = screen.getAllByRole('heading').map((heading) => heading.textContent)
    const allowances = headings.indexOf('Spending allowances')
    expect(allowances).toBeGreaterThan(headings.indexOf('Discretionary'))
    expect(allowances).toBeLessThan(headings.indexOf('Savings'))
  })

  it('routes an allowance edit through onUpdateAllowance', async () => {
    const user = userEvent.setup()
    const onUpdateAllowance = vi.fn().mockResolvedValue(undefined)
    renderScreen({
      members: [{ id: 'm1', name: 'Ada' }],
      allowances: [makeMemberAllowance()],
      onUpdateAllowance,
    })

    const card = screen.getByText('Ada’s allowance').closest('.mantine-Card-root') as HTMLElement
    expect(within(card).queryByRole('button', { name: 'Delete' })).toBeNull()
    await user.click(within(card).getByRole('button', { name: 'Edit' }))
    const amount = screen.getByLabelText(/ada’s allowance/i)
    await user.clear(amount)
    await user.type(amount, '100')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() =>
      expect(onUpdateAllowance).toHaveBeenCalledWith(
        'al1',
        expect.objectContaining({ amount_cents: 100_00 }),
      ),
    )
  })

  it('offers the allowance on a promoted wishlist item', async () => {
    const user = userEvent.setup()
    renderScreen({
      promoteDraft: { name: 'Headphones', amountCents: 300_00 },
      members: [{ id: 'm1', name: 'Ada' }],
      allowances: [makeMemberAllowance()],
    })

    const form = screen.getByText(/new budget item from your wishlist item/i).closest('div')!
    await user.click(within(form).getByRole('combobox', { name: /draw from allowance/i }))
    expect(await screen.findByRole('option', { name: 'Ada’s allowance' })).toBeInTheDocument()
  })
})
