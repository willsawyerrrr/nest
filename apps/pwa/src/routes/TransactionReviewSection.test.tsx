import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '../test/render'
import { TransactionReviewSection } from './TransactionReviewSection'

const hooks = vi.hoisted(() => ({
  useTransactionReview: vi.fn(),
  useAccountDirectory: vi.fn(),
  useDeductedTransactionIds: vi.fn(),
  useCountsToward: vi.fn(),
  screenProps: null as Record<string, unknown> | null,
}))

vi.mock('../components/LoadingScreen', () => ({
  LoadingScreen: () => <div data-testid="loading" />,
}))
vi.mock('../hooks/useTransactionReview', () => ({
  useTransactionReview: hooks.useTransactionReview,
}))
vi.mock('../hooks/useAccountDirectory', () => ({
  useAccountDirectory: hooks.useAccountDirectory,
}))
vi.mock('../hooks/useCountsToward', () => ({ useCountsToward: hooks.useCountsToward }))
vi.mock('../hooks/useDeductionTransactions', () => ({
  useDeductedTransactionIds: hooks.useDeductedTransactionIds,
}))
vi.mock('../components/TransactionReviewScreen', () => ({
  TransactionReviewScreen: (props: Record<string, unknown>) => {
    hooks.screenProps = props
    return <div data-testid="review-screen" />
  },
}))

const review = vi.fn()
const counts = { byId: new Map(), perform: vi.fn() }

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <TransactionReviewSection />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  hooks.useTransactionReview.mockReturnValue({
    loading: false,
    transactions: [],
    focused: null,
    categories: [],
    review,
  })
  hooks.useAccountDirectory.mockReturnValue({
    accounts: [{ id: 'a1', name: '💸 Spending' }],
    loading: false,
  })
  hooks.useDeductedTransactionIds.mockReturnValue({ ids: new Set(['t9']), loading: false })
  hooks.useCountsToward.mockReturnValue(counts)
})

describe('TransactionReviewSection', () => {
  it('shows the loading screen until every read lands', () => {
    hooks.useAccountDirectory.mockReturnValue({ accounts: null, loading: true })
    renderAt('/transactions/review')
    expect(screen.getByTestId('loading')).toBeInTheDocument()
  })

  it('passes the focus id through and names accounts without their emoji', () => {
    renderAt('/transactions/review?id=abc')
    expect(hooks.useTransactionReview).toHaveBeenCalledWith('abc')
    expect(screen.getByTestId('review-screen')).toBeInTheDocument()
    expect(hooks.screenProps).toMatchObject({
      transactions: [],
      focused: null,
      categories: [],
      accountNames: { a1: 'Spending' },
      deductedIds: new Set(['t9']),
      onReview: review,
      countsToward: counts.byId,
      onSpendChoice: counts.perform,
    })
  })

  it('reads where the listed and focused transactions count', () => {
    const listed = { id: 't1' }
    const focused = { id: 't2' }
    hooks.useTransactionReview.mockReturnValue({
      loading: false,
      transactions: [listed],
      focused,
      categories: [],
      review,
    })
    renderAt('/transactions/review?id=t2')
    expect(hooks.useCountsToward).toHaveBeenCalledWith([listed, focused])
  })

  it('focuses nothing without an id', () => {
    renderAt('/transactions/review')
    expect(hooks.useTransactionReview).toHaveBeenCalledWith(null)
  })

  it('treats unloaded reads as empty', () => {
    hooks.useTransactionReview.mockReturnValue({
      loading: false,
      transactions: null,
      focused: null,
      categories: null,
      review,
    })
    hooks.useAccountDirectory.mockReturnValue({ accounts: null, loading: false })
    renderAt('/transactions/review')
    expect(hooks.screenProps).toMatchObject({ transactions: [], categories: [], accountNames: {} })
  })
})
