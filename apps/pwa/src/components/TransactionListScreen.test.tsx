import { MemoryRouter } from 'react-router-dom'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TransactionFilters } from '../lib/transactionList'
import type { UpCategory } from '../lib/transactionReview'
import { makeCountsToward, makeMember, makeReviewTransaction } from '../test/fixtures'
import { render, screen, waitFor, within } from '../test/render'
import { TransactionListScreen } from './TransactionListScreen'

const categories: UpCategory[] = [
  { id: 'good-life', name: 'Good Life', parent_id: null },
  { id: 'restaurants-and-cafes', name: 'Restaurants & Cafes', parent_id: 'good-life' },
]

const NONE: TransactionFilters = {
  account: null,
  from: null,
  to: null,
  kind: null,
  status: null,
  category: null,
}

const onFiltersChange = vi.fn()
const onLoadMore = vi.fn()
const onReview = vi.fn()

function renderScreen(props: Partial<Parameters<typeof TransactionListScreen>[0]> = {}) {
  return render(
    <MemoryRouter>
      <TransactionListScreen
        transactions={[makeReviewTransaction()]}
        categories={categories}
        accountNames={{ a1: 'Spending', a2: 'Joint' }}
        members={[makeMember({ id: 'm1', name: 'Will' })]}
        filters={NONE}
        onFiltersChange={onFiltersChange}
        hasMore={false}
        loadingMore={false}
        onLoadMore={onLoadMore}
        onReview={onReview}
        {...props}
      />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  onReview.mockResolvedValue(undefined)
})

describe('TransactionListScreen', () => {
  it('says when there are no transactions at all', () => {
    renderScreen({ transactions: [] })
    expect(screen.getByText('No transactions yet.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument()
  })

  it('says when no transaction matches the filters, and clears them', async () => {
    renderScreen({ transactions: [], filters: { ...NONE, kind: 'income' } })
    expect(screen.getByText('No transactions match these filters.')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(onFiltersChange).toHaveBeenCalledWith(NONE)
  })

  it("tags each row with whose it is: the owner's name, or Joint", () => {
    renderScreen({
      transactions: [
        makeReviewTransaction({ id: 't1', member_id: 'm1' }),
        makeReviewTransaction({
          id: 't2',
          account_id: 'a2',
          member_id: null,
          performing_customer_name: '$alex',
        }),
      ],
    })
    const [own, joint] = screen.getAllByTestId('transaction-row')
    expect(within(own!).getByText('Will')).toBeInTheDocument()
    expect(within(joint!).getByText('Joint · $alex')).toBeInTheDocument()
  })

  it('names the saver Up covered a purchase from beside its account', () => {
    renderScreen({
      accountNames: { a1: 'Spending', s1: 'Rainy Day' },
      transactions: [makeReviewTransaction({ covered_from_account_id: 's1' })],
    })
    const row = screen.getByTestId('transaction-row')
    expect(
      within(row).getByText('Spending · Covered from Rainy Day · 20 Nov 2026'),
    ).toBeInTheDocument()
  })

  it('shows the row summary and opens the review form', async () => {
    renderScreen({ transactions: [makeReviewTransaction({ status: 'pending' })] })
    const row = screen.getByTestId('transaction-row')
    expect(within(row).getByText('-$42.50')).toBeInTheDocument()
    expect(within(row).getByText('Pending')).toBeInTheDocument()
    expect(within(row).getByText('Good Life › Restaurants & Cafes')).toBeInTheDocument()

    await userEvent.click(within(row).getByRole('button', { name: /Cafe Lune/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Looks right' }))
    expect(onReview).toHaveBeenCalledWith('t1', { note: '' })
  })

  it('changes a filter', async () => {
    renderScreen()
    await userEvent.click(screen.getByRole('combobox', { name: 'Kind' }))
    await userEvent.click(await screen.findByRole('option', { name: 'Transfer' }))
    expect(onFiltersChange).toHaveBeenCalledWith({ ...NONE, kind: 'transfer' })
  })

  it('changes the account, status and category filters', async () => {
    renderScreen()
    await userEvent.click(screen.getByRole('combobox', { name: 'Account' }))
    await userEvent.click(await screen.findByRole('option', { name: 'Spending' }))
    expect(onFiltersChange).toHaveBeenLastCalledWith({ ...NONE, account: 'a1' })

    await userEvent.click(screen.getByRole('combobox', { name: 'Status' }))
    await userEvent.click(await screen.findByRole('option', { name: 'Settled' }))
    expect(onFiltersChange).toHaveBeenLastCalledWith({ ...NONE, status: 'settled' })

    await userEvent.click(screen.getByRole('combobox', { name: 'Category' }))
    await userEvent.click(await screen.findByRole('option', { name: 'Restaurants & Cafes' }))
    expect(onFiltersChange).toHaveBeenLastCalledWith({ ...NONE, category: 'restaurants-and-cafes' })
  })

  it('changes the date range', async () => {
    renderScreen()
    await userEvent.type(screen.getByRole('textbox', { name: 'From' }), '1 Nov 2026{Enter}')
    expect(onFiltersChange).toHaveBeenLastCalledWith({ ...NONE, from: expect.any(String) })
    await userEvent.type(screen.getByRole('textbox', { name: 'To' }), '20 Nov 2026{Enter}')
    expect(onFiltersChange).toHaveBeenLastCalledWith({ ...NONE, to: expect.any(String) })
  })

  it('points to Gifts after a transaction is filed as one, and dismisses the notice', async () => {
    renderScreen()
    await userEvent.click(screen.getByRole('button', { name: /Cafe Lune/ }))
    await userEvent.click(screen.getByRole('button', { name: "It's a gift" }))
    const notice = await screen.findByRole('link', { name: 'Open Gifts' })
    await userEvent.click(
      within(notice.closest('[role="alert"]') as HTMLElement).getByRole('button'),
    )
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: 'Open Gifts' })).not.toBeInTheDocument(),
    )
  })

  it('offers Load more only while an older page may remain', async () => {
    const { rerender } = renderScreen()
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument()

    rerender(
      <MemoryRouter>
        <TransactionListScreen
          transactions={[makeReviewTransaction()]}
          categories={categories}
          accountNames={{ a1: 'Spending' }}
          members={[]}
          filters={NONE}
          onFiltersChange={onFiltersChange}
          hasMore
          loadingMore={false}
          onLoadMore={onLoadMore}
          onReview={onReview}
        />
      </MemoryRouter>,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }))
    expect(onLoadMore).toHaveBeenCalled()
  })

  it('says where a spend transaction counts and saves a pick', async () => {
    const onSpendChoice = vi.fn().mockResolvedValue(null)
    renderScreen({ countsToward: new Map([['t1', makeCountsToward()]]), onSpendChoice })
    expect(screen.getByText('Counts toward Groceries')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /Cafe Lune/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Counts toward' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Your allowance' }))
    expect(onSpendChoice).toHaveBeenCalledWith('t1', {
      kind: 'choose',
      target: { kind: 'allowance', id: 'm1' },
    })
  })
})
