import { MemoryRouter } from 'react-router-dom'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ReviewError, type UpCategory } from '../lib/transactionReview'
import { makeCountsToward, makeReviewTransaction } from '../test/fixtures'
import { render, screen, setWideViewport, waitFor, within } from '../test/render'
import { TransactionReviewScreen } from './TransactionReviewScreen'

const categories: UpCategory[] = [
  { id: 'good-life', name: 'Good Life', parent_id: null },
  { id: 'home', name: 'Home', parent_id: null },
  { id: 'restaurants-and-cafes', name: 'Restaurants & Cafes', parent_id: 'good-life' },
  { id: 'gifts-and-charity', name: 'Gifts & Charity', parent_id: 'good-life' },
  { id: 'groceries', name: 'Groceries', parent_id: 'home' },
]

const onReview = vi.fn()
const onReviewMany = vi.fn()
const onCategoriseMany = vi.fn()

function renderScreen(props: Partial<Parameters<typeof TransactionReviewScreen>[0]> = {}) {
  return render(
    <MemoryRouter>
      <TransactionReviewScreen
        transactions={[makeReviewTransaction()]}
        focused={null}
        categories={categories}
        accountNames={{ a1: 'Spending' }}
        onReview={onReview}
        onReviewMany={onReviewMany}
        onCategoriseMany={onCategoriseMany}
        {...props}
      />
    </MemoryRouter>,
  )
}

async function expand(name: RegExp | string = /Cafe Lune/) {
  await userEvent.click(screen.getByRole('button', { name }))
}

beforeEach(() => {
  vi.clearAllMocks()
  onReview.mockResolvedValue(undefined)
  onReviewMany.mockResolvedValue({ failed: [] })
  onCategoriseMany.mockResolvedValue({ failed: [] })
})

describe('TransactionReviewScreen', () => {
  it('shows the empty state when nothing awaits review', () => {
    renderScreen({ transactions: [] })
    expect(screen.getByText('Nothing to review.')).toBeInTheDocument()
  })

  it('summarises each row: amount, account, date, category, pending, and Up words', () => {
    renderScreen({
      transactions: [
        makeReviewTransaction({
          status: 'pending',
          up_note: 'Split with Sam',
          up_message: 'Thanks!',
        }),
      ],
    })
    const row = screen.getByTestId('transaction-row')
    expect(within(row).getByText('Cafe Lune')).toBeInTheDocument()
    expect(within(row).getByText('-$42.50')).toBeInTheDocument()
    expect(within(row).getByText('Spending · 20 Nov 2026')).toBeInTheDocument()
    expect(within(row).getByText('Good Life › Restaurants & Cafes')).toBeInTheDocument()
    expect(within(row).getByText('Pending')).toBeInTheDocument()
    expect(within(row).getByText('Up note: Split with Sam')).toBeInTheDocument()
    expect(within(row).getByText('Up message: Thanks!')).toBeInTheDocument()
    expect(within(row).getByRole('link', { name: 'Open in Up' })).toHaveAttribute(
      'href',
      'up://transaction/up-t1',
    )
  })

  it('names the saver Up covered a purchase from', () => {
    renderScreen({
      accountNames: { a1: 'Spending', s1: 'Rainy Day' },
      transactions: [
        makeReviewTransaction({ id: 't1', covered_from_account_id: 's1' }),
        makeReviewTransaction({ id: 't2', covered_from_account_id: 'hidden' }),
      ],
    })
    const [named, hidden] = screen.getAllByTestId('transaction-row')
    expect(
      within(named!).getByText('Spending · Covered from Rainy Day · 20 Nov 2026'),
    ).toBeInTheDocument()
    expect(
      within(hidden!).getByText('Spending · Covered from a saver · 20 Nov 2026'),
    ).toBeInTheDocument()
  })

  it('marks a transfer', () => {
    renderScreen({ transactions: [makeReviewTransaction({ kind: 'transfer' })] })
    expect(within(screen.getByTestId('transaction-row')).getByText('Transfer')).toBeInTheDocument()
  })

  it('marks a transaction whose category was flagged wrong', () => {
    renderScreen({
      transactions: [makeReviewTransaction({ category_flagged_wrong_at: '2026-11-21T00:00:00Z' })],
    })
    expect(
      within(screen.getByTestId('transaction-row')).getByText('Wrong category'),
    ).toBeInTheDocument()
  })

  it('renders the dense row on wide screens', () => {
    setWideViewport()
    renderScreen()
    expect(screen.getByTestId('transaction-row')).toBeInTheDocument()
  })

  it('starts collapsed and expands to the review form', async () => {
    renderScreen()
    expect(screen.queryByRole('button', { name: 'Looks right' })).not.toBeInTheDocument()
    await expand()
    expect(screen.getByRole('button', { name: 'Looks right' })).toBeInTheDocument()
  })

  it('confirms with the note it was given', async () => {
    renderScreen({ transactions: [makeReviewTransaction({ notes: 'Old' })] })
    await expand()
    const note = screen.getByLabelText('Nest note')
    expect(note).toHaveValue('Old')
    await userEvent.clear(note)
    await userEvent.type(note, 'Birthday dinner')
    await userEvent.click(screen.getByRole('button', { name: 'Looks right' }))
    expect(onReview).toHaveBeenCalledWith('t1', { note: 'Birthday dinner' })
  })

  it('saves a category change through Save, which needs a change', async () => {
    renderScreen()
    await expand()
    const save = screen.getByRole('button', { name: 'Save' })
    expect(save).toBeDisabled()

    await userEvent.click(screen.getByRole('combobox', { name: 'Category' }))
    await userEvent.click(await screen.findByRole('option', { name: 'Groceries' }))

    expect(screen.getByRole('button', { name: 'Looks right' })).toBeDisabled()
    await userEvent.click(save)
    expect(onReview).toHaveBeenCalledWith('t1', { note: '', categoryId: 'groceries' })
  })

  it('saves a note change alone without touching the category', async () => {
    renderScreen()
    await expand()
    await userEvent.type(screen.getByLabelText('Nest note'), 'Work lunch')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(onReview).toHaveBeenCalledWith('t1', { note: 'Work lunch' })
  })

  it('files a gift and points on to the Gifts inbox', async () => {
    renderScreen()
    await expand()
    await userEvent.click(screen.getByRole('button', { name: "It's a gift" }))
    expect(onReview).toHaveBeenCalledWith('t1', { note: '', categoryId: 'gifts-and-charity' })
    expect(await screen.findByRole('link', { name: 'Open Gifts' })).toHaveAttribute(
      'href',
      '/gifts',
    )
  })

  it('offers to create a deduction from an outflow', async () => {
    renderScreen()
    await expand()
    expect(screen.getByRole('link', { name: 'Create deduction' })).toHaveAttribute(
      'href',
      '/deductions?transaction=t1',
    )
  })

  it('offers no deduction from an inflow', async () => {
    renderScreen({ transactions: [makeReviewTransaction({ amount_cents: 42_50 })] })
    await expand()
    expect(screen.queryByRole('link', { name: 'Create deduction' })).not.toBeInTheDocument()
  })

  it('marks a transaction that has a deduction and blocks a second', async () => {
    renderScreen({ deductedIds: new Set(['t1']) })
    expect(screen.getByText('Deduction')).toBeInTheDocument()
    await expand()
    expect(screen.queryByRole('link', { name: 'Create deduction' })).not.toBeInTheDocument()
  })

  it('offers no gift action on a transaction already filed as one', async () => {
    renderScreen({
      transactions: [makeReviewTransaction({ external_category: 'gifts-and-charity' })],
    })
    await expand()
    expect(screen.queryByRole('button', { name: "It's a gift" })).not.toBeInTheDocument()
  })

  it('renders its own copy for a failure, linking to Connections when the fix is there', async () => {
    onReview.mockRejectedValue(new ReviewError('up_not_connected'))
    renderScreen()
    await expand()
    await userEvent.click(screen.getByRole('button', { name: "It's a gift" }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Connect Up in Connections to change a category.',
    )
    expect(screen.getByRole('link', { name: 'Open Connections' })).toHaveAttribute(
      'href',
      '/settings/connections',
    )
    expect(screen.queryByRole('link', { name: 'Open Gifts' })).not.toBeInTheDocument()
  })

  it('falls back to generic copy for an unexpected failure', async () => {
    onReview.mockRejectedValue(new Error('boom'))
    renderScreen()
    await expand()
    await userEvent.click(screen.getByRole('button', { name: 'Looks right' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not save this review. Try again.',
    )
  })

  it('leads with the focused transaction, expanded, even once reviewed', () => {
    renderScreen({
      focused: makeReviewTransaction({
        id: 't2',
        description: 'Bookshop',
        reviewed_at: '2026-11-21T00:00:00Z',
      }),
    })
    const rows = screen.getAllByTestId('transaction-row')
    expect(within(rows[0]!).getByText('Bookshop')).toBeInTheDocument()
    expect(within(rows[0]!).getByText('Reviewed')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Bookshop/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(screen.getByRole('button', { name: /Cafe Lune/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
  })

  it('does not repeat a focused transaction already in the list', () => {
    renderScreen({ focused: makeReviewTransaction() })
    expect(screen.getAllByTestId('transaction-row')).toHaveLength(1)
  })

  it('disables the picker and gift action for an uncategorisable transaction', async () => {
    renderScreen({
      transactions: [makeReviewTransaction({ is_categorizable: false, external_category: null })],
    })
    expect(screen.getByText('Uncategorised')).toBeInTheDocument()
    await expand()
    expect(screen.getByRole('combobox', { name: 'Category' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: "It's a gift" })).not.toBeInTheDocument()
  })

  it('omits Open in Up when Up gave no link, and says when the list is capped', () => {
    renderScreen({
      transactions: Array.from({ length: 100 }, (_, index) =>
        makeReviewTransaction({ id: `t${index}`, deep_link_url: null }),
      ),
    })
    expect(screen.queryByRole('link', { name: 'Open in Up' })).not.toBeInTheDocument()
    expect(screen.getByText(/Showing the newest 100/)).toBeInTheDocument()
  })

  it('clears the gift notice when closed', async () => {
    renderScreen()
    await expand()
    await userEvent.click(screen.getByRole('button', { name: "It's a gift" }))
    const notice = await screen.findByRole('link', { name: 'Open Gifts' })
    const close = within(notice.closest('[role="alert"]') as HTMLElement).getByRole('button')
    await userEvent.click(close)
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: 'Open Gifts' })).not.toBeInTheDocument(),
    )
  })

  describe('bulk review', () => {
    const three = [
      makeReviewTransaction({ id: 't1', description: 'Cafe Lune' }),
      makeReviewTransaction({ id: 't2', description: 'Grocer' }),
      makeReviewTransaction({ id: 't3', description: 'Bakery' }),
    ]

    it('selects rows one by one and counts them', async () => {
      renderScreen({ transactions: three })
      expect(screen.getByRole('checkbox', { name: 'Select all' })).not.toBeChecked()
      expect(screen.queryByRole('button', { name: 'Mark reviewed' })).not.toBeInTheDocument()

      await userEvent.click(screen.getByRole('checkbox', { name: 'Select Grocer' }))

      expect(screen.getByRole('checkbox', { name: '1 selected' })).toBePartiallyChecked()
      expect(screen.getByRole('button', { name: 'Mark reviewed' })).toBeInTheDocument()
    })

    it('selects every unreviewed row, leaving a reviewed focused one out', async () => {
      const focused = makeReviewTransaction({
        id: 'f',
        description: 'Done',
        reviewed_at: '2026-11-21',
      })
      renderScreen({ transactions: three, focused })
      expect(screen.queryByRole('checkbox', { name: 'Select Done' })).not.toBeInTheDocument()

      await userEvent.click(screen.getByRole('checkbox', { name: 'Select all' }))
      expect(screen.getByRole('checkbox', { name: '3 selected' })).toBeChecked()

      await userEvent.click(screen.getByRole('button', { name: 'Mark reviewed' }))
      expect(onReviewMany).toHaveBeenCalledWith(['t1', 't2', 't3'])
      await waitFor(() =>
        expect(screen.getByRole('checkbox', { name: 'Select all' })).not.toBeChecked(),
      )
    })

    it('sets one category on the selection', async () => {
      renderScreen({ transactions: three })
      await userEvent.click(screen.getByRole('checkbox', { name: 'Select Cafe Lune' }))
      await userEvent.click(screen.getByRole('checkbox', { name: 'Select Bakery' }))
      const apply = screen.getByRole('button', { name: 'Apply' })
      expect(apply).toBeDisabled()

      await userEvent.click(screen.getByRole('combobox', { name: 'Category for selected' }))
      await userEvent.click(await screen.findByRole('option', { name: 'Groceries' }))
      await userEvent.click(apply)

      expect(onCategoriseMany).toHaveBeenCalledWith(['t1', 't3'], 'groceries')
    })

    it('names the ones that failed and keeps them selected', async () => {
      onCategoriseMany.mockResolvedValue({
        failed: [
          { id: 't2', code: 'up_rate_limited' },
          { id: 't3', code: 'up_auth_failed' },
        ],
      })
      renderScreen({ transactions: three })
      await userEvent.click(screen.getByRole('checkbox', { name: 'Select all' }))
      await userEvent.click(screen.getByRole('combobox', { name: 'Category for selected' }))
      await userEvent.click(await screen.findByRole('option', { name: 'Groceries' }))
      await userEvent.click(screen.getByRole('button', { name: 'Apply' }))

      expect(
        await screen.findByText("2 couldn't be saved and are still waiting for review"),
      ).toBeInTheDocument()
      expect(
        screen.getByText('Grocer: Up is busy right now. Try again in a minute.'),
      ).toBeInTheDocument()
      expect(
        screen.getByText('Bakery: Up rejected your token. Reconnect Up in Connections.'),
      ).toBeInTheDocument()
      expect(screen.getByRole('link', { name: 'Open Connections' })).toBeInTheDocument()
      expect(screen.getByRole('checkbox', { name: '2 selected' })).toBePartiallyChecked()
      expect(screen.getByRole('checkbox', { name: 'Select Cafe Lune' })).not.toBeChecked()
    })

    it('points a bulk move into gifts on to the Gifts inbox', async () => {
      renderScreen({ transactions: three })
      await userEvent.click(screen.getByRole('checkbox', { name: 'Select Grocer' }))
      await userEvent.click(screen.getByRole('combobox', { name: 'Category for selected' }))
      await userEvent.click(await screen.findByRole('option', { name: 'Gifts & Charity' }))
      await userEvent.click(screen.getByRole('button', { name: 'Apply' }))

      expect(await screen.findByRole('link', { name: 'Open Gifts' })).toBeInTheDocument()
    })

    it('deselects a row', async () => {
      renderScreen({ transactions: three })
      const grocer = screen.getByRole('checkbox', { name: 'Select Grocer' })
      await userEvent.click(grocer)
      await userEvent.click(grocer)

      expect(grocer).not.toBeChecked()
      expect(screen.getByRole('checkbox', { name: 'Select all' })).not.toBeChecked()
    })

    it('names every selected row when the action itself fails, and closes the alert', async () => {
      onReviewMany.mockRejectedValue(new Error('offline'))
      renderScreen({ transactions: three })
      await userEvent.click(screen.getByRole('checkbox', { name: 'Select Bakery' }))
      await userEvent.click(screen.getByRole('button', { name: 'Mark reviewed' }))

      expect(
        await screen.findByText("1 couldn't be saved and is still waiting for review"),
      ).toBeInTheDocument()
      expect(screen.getByText('Bakery: Could not save this review. Try again.')).toBeInTheDocument()

      const alert = screen.getByRole('alert')
      await userEvent.click(within(alert).getByRole('button'))
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })
  })

  it('says where a spend transaction counts, flags a new payee, and picks a target', async () => {
    const onSpendChoice = vi.fn().mockResolvedValue(null)
    renderScreen({
      countsToward: new Map([
        ['t1', makeCountsToward({ prompt: { kind: 'new_payee', payee: 'Cafe Lune' } })],
      ]),
      onSpendChoice,
    })
    const row = screen.getByTestId('transaction-row')
    expect(within(row).getByText('Counts toward Groceries')).toBeInTheDocument()
    expect(within(row).getByText('New payee')).toBeInTheDocument()
    await expand()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Always send Cafe Lune there' }))
    await userEvent.click(screen.getByRole('button', { name: 'Counts toward' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Not budgeted' }))
    expect(onSpendChoice).toHaveBeenCalledWith('t1', {
      kind: 'choose',
      target: { kind: 'not_budgeted' },
    })
  })

  it('offers no picker without a way to save a choice', async () => {
    renderScreen({ countsToward: new Map([['t1', makeCountsToward()]]) })
    await expand()
    expect(screen.queryByRole('button', { name: 'Counts toward' })).not.toBeInTheDocument()
  })
})
