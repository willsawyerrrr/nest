import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BackfillOffer, BackfillRange } from '../lib/backfillReview'
import { render, screen } from '../test/render'
import { BackfillReviewOffer } from './BackfillReviewOffer'

const { state, answer } = vi.hoisted(() => ({
  state: { offer: null as unknown, ranges: [] as unknown[] },
  answer: vi.fn(),
}))

vi.mock('../hooks/useBackfillReview', () => ({
  useBackfillReview: (range: BackfillRange) => {
    state.ranges.push(range)
    const offer = state.offer as BackfillOffer | null
    return { offer, selected: range.from || range.to ? 412 : (offer?.transactions ?? 0), answer }
  },
}))

beforeEach(() => {
  vi.clearAllMocks()
  state.offer = { transactions: 1204, firstOn: '2019-03-03', lastOn: '2025-06-30' }
  state.ranges = []
  answer.mockImplementation(() => {
    state.offer = null
    return Promise.resolve(412)
  })
})

describe('BackfillReviewOffer', () => {
  it('renders nothing with nothing to offer', () => {
    state.offer = null
    render(<BackfillReviewOffer />)
    expect(screen.queryByText('Mark older transactions reviewed?')).not.toBeInTheDocument()
  })

  it('says how many the history brought in and marks them all by default', async () => {
    render(<BackfillReviewOffer />)
    expect(
      screen.getByText(/brought in 1,204 transactions to review, from 3 Mar 2019 to 30 June 2025/),
    ).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Mark 1,204 reviewed' }))
    expect(answer).toHaveBeenCalledWith({ from: null, to: null })
    expect(await screen.findByText('Marked 412 transactions reviewed.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText('Marked 412 transactions reviewed.')).not.toBeInTheDocument()
  })

  it.each([
    ['Up to', 'Last day to mark', { from: null, to: '2025-06-30' }],
    ['Since', 'First day to mark', { from: '2019-03-03', to: null }],
  ])('narrows to a day with %s', async (scope, label, range) => {
    render(<BackfillReviewOffer />)
    await userEvent.click(screen.getByRole('radio', { name: scope }))
    expect(screen.getByLabelText(label)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Mark 412 reviewed' }))
    expect(answer).toHaveBeenCalledWith(range)
  })

  it('marks up to the day picked', async () => {
    render(<BackfillReviewOffer />)
    await userEvent.click(screen.getByRole('radio', { name: 'Up to' }))
    const day = screen.getByLabelText('Last day to mark')
    await userEvent.clear(day)
    await userEvent.type(day, '1 Jan 2022')
    await userEvent.tab()
    await userEvent.click(screen.getByRole('button', { name: 'Mark 412 reviewed' }))
    expect(answer).toHaveBeenCalledWith({ from: null, to: '2022-01-01' })
  })

  it('keeps them to review without a notice', async () => {
    render(<BackfillReviewOffer />)
    await userEvent.click(screen.getByRole('button', { name: 'Keep them to review' }))
    expect(answer).toHaveBeenCalledWith(null)
    expect(screen.queryByText(/Marked/)).not.toBeInTheDocument()
  })

  it('stays open when the answer does not save', async () => {
    answer.mockRejectedValue(new Error('denied'))
    render(<BackfillReviewOffer />)
    await userEvent.click(screen.getByRole('button', { name: 'Mark 1,204 reviewed' }))
    expect(await screen.findByText("That didn't save. Try again.")).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Mark 1,204 reviewed' })).toBeEnabled()
  })
})
