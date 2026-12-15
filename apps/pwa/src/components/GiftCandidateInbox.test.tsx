import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type {
  DismissedGiftCandidate,
  GiftCandidate,
  GiftLinkRecipient,
} from '../lib/giftCandidates'
import { render, screen } from '../test/render'
import { GiftCandidateInbox } from './GiftCandidateInbox'

const bookshop: GiftCandidate = {
  transactionId: 't1',
  description: 'Bookshop',
  amountCents: 45_00,
  postedOn: '2026-11-20',
  pending: false,
}
const setAside: DismissedGiftCandidate = {
  ...bookshop,
  transactionId: 't2',
  description: 'Red Cross',
  dismissalId: 'd2',
}
const alice: GiftLinkRecipient = {
  value: 'r1',
  label: 'Alice',
  occasions: [
    { value: 'b1', label: 'Birthday' },
    { value: 'b2', label: 'Christmas' },
  ],
}
const bob: GiftLinkRecipient = {
  value: 'r2',
  label: 'Bob',
  occasions: [{ value: 'b3', label: 'Christmas' }],
}
const choices = [alice, bob]

function renderInbox(overrides: Partial<Parameters<typeof GiftCandidateInbox>[0]> = {}) {
  return render(
    <GiftCandidateInbox
      candidates={[bookshop]}
      dismissed={[]}
      recipientChoices={choices}
      recipients={[]}
      discretionaryBudgetId={null}
      onLink={vi.fn()}
      onDismiss={vi.fn()}
      onRestore={vi.fn()}
      {...overrides}
    />,
  )
}

/** Taps the section header, revealing the candidates behind it. */
async function expandInbox(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /from your card/i }))
}

describe('GiftCandidateInbox', () => {
  it('lists each candidate with its description, amount, and date', async () => {
    const user = userEvent.setup()
    renderInbox()

    await expandInbox(user)
    expect(screen.getByText('Bookshop')).toBeVisible()
    expect(screen.getByText('$45.00')).toBeVisible()
    expect(screen.getByText('20 Nov 2026')).toBeVisible()
  })

  it('starts collapsed, counting the candidates waiting in its header', async () => {
    const user = userEvent.setup()
    renderInbox({
      candidates: [bookshop, { ...bookshop, transactionId: 't3', description: 'Florist' }],
    })

    expect(screen.getByRole('heading', { name: 'From your card (2)' })).toBeVisible()
    expect(screen.getByText('Bookshop')).not.toBeVisible()

    await expandInbox(user)
    expect(screen.getByText('Bookshop')).toBeVisible()
  })

  it('drops the count when every candidate has been set aside', () => {
    renderInbox({ candidates: [], dismissed: [setAside] })
    expect(screen.getByRole('heading', { name: 'From your card' })).toBeVisible()
  })

  it('renders nothing when there is neither a candidate nor a set-aside one', () => {
    renderInbox({ candidates: [], dismissed: [] })
    expect(screen.queryByRole('heading', { name: /from your card/i })).not.toBeInTheDocument()
  })

  it('names an undescribed candidate as a card purchase', async () => {
    const user = userEvent.setup()
    renderInbox({ candidates: [{ ...bookshop, description: '' }] })

    await expandInbox(user)
    expect(screen.getByText('Card purchase')).toBeVisible()
  })

  it('marks a held transaction as pending and warns its amount can change', async () => {
    const user = userEvent.setup()
    renderInbox({ candidates: [{ ...bookshop, pending: true }] })

    await expandInbox(user)
    expect(screen.getByText('Pending')).toBeVisible()
    expect(screen.getByText(/amount can change when it settles/i)).toBeVisible()
  })

  it('links a candidate to a chosen recipient and occasion, carrying the transaction and an edited description', async () => {
    const user = userEvent.setup()
    const onLink = vi.fn()
    renderInbox({ onLink })

    await expandInbox(user)
    await user.click(screen.getByRole('button', { name: 'Link to a gift' }))
    await user.click(screen.getByRole('combobox', { name: 'Recipient' }))
    await user.click(await screen.findByRole('option', { name: 'Alice' }))
    await user.click(screen.getByRole('combobox', { name: 'Occasion' }))
    await user.click(await screen.findByRole('option', { name: 'Christmas' }))
    await user.clear(screen.getByLabelText('Description'))
    await user.type(screen.getByLabelText('Description'), '  Novel  ')
    await user.click(screen.getByRole('button', { name: 'Link purchase' }))

    expect(onLink).toHaveBeenCalledWith([
      {
        gift_budget_id: 'b2',
        gift_discretionary_budget_id: null,
        recipient_id: null,
        amount_cents: 45_00,
        description: 'Novel',
        purchased_on: '2026-11-20',
        transaction_id: 't1',
      },
    ])
  })

  it('holds the occasion inert, and the purchase back, until a recipient is chosen', async () => {
    const user = userEvent.setup()
    const onLink = vi.fn()
    renderInbox({ onLink })

    await expandInbox(user)
    await user.click(screen.getByRole('button', { name: 'Link to a gift' }))

    const occasion = screen.getByRole('combobox', { name: 'Occasion' })
    expect(occasion).toBeDisabled()
    expect(occasion).toHaveAttribute('placeholder', 'Choose a recipient first')
    expect(screen.getByRole('button', { name: 'Link purchase' })).toBeDisabled()

    await user.click(screen.getByRole('combobox', { name: 'Recipient' }))
    await user.click(await screen.findByRole('option', { name: 'Alice' }))
    expect(screen.getByRole('combobox', { name: 'Occasion' })).toBeEnabled()
  })

  it("starts on a recipient's only occasion, so one gift per person is a single choice", async () => {
    const user = userEvent.setup()
    const onLink = vi.fn()
    renderInbox({ onLink })

    await expandInbox(user)
    await user.click(screen.getByRole('button', { name: 'Link to a gift' }))
    await user.click(screen.getByRole('combobox', { name: 'Recipient' }))
    await user.click(await screen.findByRole('option', { name: 'Bob' }))

    expect(screen.getByRole('combobox', { name: 'Occasion' })).toHaveValue('Christmas')
    await user.click(screen.getByRole('button', { name: 'Link purchase' }))
    expect(onLink).toHaveBeenCalledWith([expect.objectContaining({ gift_budget_id: 'b3' })])
  })

  it('starts on the only recipient there is, with their only occasion', async () => {
    const user = userEvent.setup()
    renderInbox({ recipientChoices: [bob] })

    await expandInbox(user)
    await user.click(screen.getByRole('button', { name: 'Link to a gift' }))
    expect(screen.getByRole('combobox', { name: 'Recipient' })).toHaveValue('Bob')
    expect(screen.getByRole('combobox', { name: 'Occasion' })).toHaveValue('Christmas')
  })

  it('starts the occasion afresh when the recipient changes', async () => {
    const user = userEvent.setup()
    const onLink = vi.fn()
    renderInbox({ onLink })

    // Bob's sole occasion is chosen for him, then Alice — who has two — is
    // picked instead, so no occasion of Bob's can be submitted against her.
    await expandInbox(user)
    await user.click(screen.getByRole('button', { name: 'Link to a gift' }))
    await user.click(screen.getByRole('combobox', { name: 'Recipient' }))
    await user.click(await screen.findByRole('option', { name: 'Bob' }))
    await user.click(screen.getByRole('combobox', { name: 'Recipient' }))
    await user.click(await screen.findByRole('option', { name: 'Alice' }))

    expect(screen.getByRole('combobox', { name: 'Occasion' })).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Link purchase' })).toBeDisabled()
  })

  it('prefills Up wording, and closes the form on cancel', async () => {
    const user = userEvent.setup()
    const onLink = vi.fn()
    renderInbox({ onLink })

    await expandInbox(user)
    await user.click(screen.getByRole('button', { name: 'Link to a gift' }))
    expect(screen.getByLabelText('Description')).toHaveValue('Bookshop')

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: 'Link to a gift' })).toBeInTheDocument()
    expect(onLink).not.toHaveBeenCalled()
  })

  it('links a candidate as unassigned while there is no gift budget', async () => {
    const user = userEvent.setup()
    const onLink = vi.fn()
    renderInbox({ recipientChoices: [], onLink })

    await expandInbox(user)
    await user.click(screen.getByRole('button', { name: 'Link to a gift' }))
    expect(screen.getByRole('radio', { name: 'Unassigned' })).toBeChecked()
    await user.click(screen.getByRole('radio', { name: 'A gift' }))
    expect(screen.getByText(/no gift budgets yet/i)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Link purchase' })).toBeDisabled()

    await user.click(screen.getByRole('radio', { name: 'Unassigned' }))
    await user.click(screen.getByRole('button', { name: 'Link purchase' }))
    expect(onLink).toHaveBeenCalledWith([
      expect.objectContaining({ gift_budget_id: null, gift_discretionary_budget_id: null }),
    ])
  })

  it('splits a candidate across a gift and the ad hoc buffer, saving once the portions add up', async () => {
    const user = userEvent.setup()
    const onLink = vi.fn()
    renderInbox({
      recipientChoices: [bob],
      recipients: [
        {
          id: 'r1',
          name: 'Alice',
          member_id: null,
          household_id: 'h',
          created_at: '',
          updated_at: '',
        },
      ],
      discretionaryBudgetId: 'gdb1',
      onLink,
    })

    await expandInbox(user)
    await user.click(screen.getByRole('button', { name: 'Link to a gift' }))
    expect(screen.queryByLabelText('Amount')).not.toBeInTheDocument()
    expect(screen.getByText(/portions add up to \$45\.00/i)).toBeVisible()

    await user.click(screen.getByRole('button', { name: 'Add portion' }))
    const amounts = screen.getAllByLabelText('Amount')
    expect(amounts[0]).toHaveValue('$45.00')
    expect(amounts[1]).toHaveValue('$0.00')
    expect(screen.getAllByLabelText('Description')[1]).toHaveValue('Bookshop')

    await user.clear(amounts[1]!)
    await user.type(amounts[1]!, '50')
    expect(screen.getByText('Over by $50.00')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Link purchase' })).toBeDisabled()

    await user.clear(amounts[0]!)
    await user.type(amounts[0]!, '30')
    await user.clear(amounts[1]!)
    await user.type(amounts[1]!, '10')
    expect(screen.getByText('Left to split $5.00')).toBeVisible()
    await user.clear(amounts[1]!)
    await user.type(amounts[1]!, '15')
    expect(screen.getByText('Left to split $0.00')).toBeVisible()

    await user.click(screen.getAllByRole('radio', { name: 'Ad hoc' })[1]!)
    await user.click(
      screen.getByRole('combobox', { name: /recipient/i, description: /record-keeping/i }),
    )
    await user.click(await screen.findByRole('option', { name: 'Alice' }))
    await user.click(screen.getByRole('button', { name: 'Link purchase' }))

    expect(onLink).toHaveBeenCalledWith([
      expect.objectContaining({ gift_budget_id: 'b3', amount_cents: 30_00, transaction_id: 't1' }),
      expect.objectContaining({
        gift_budget_id: null,
        gift_discretionary_budget_id: 'gdb1',
        recipient_id: 'r1',
        amount_cents: 15_00,
        transaction_id: 't1',
      }),
    ])
  })

  it('removes a portion, the last one standing taking the whole payment', async () => {
    const user = userEvent.setup()
    const onLink = vi.fn()
    renderInbox({ recipientChoices: [bob], onLink })

    await expandInbox(user)
    await user.click(screen.getByRole('button', { name: 'Link to a gift' }))
    await user.click(screen.getByRole('button', { name: 'Add portion' }))
    await user.click(screen.getAllByRole('button', { name: 'Remove portion' })[1]!)

    expect(screen.queryByRole('button', { name: 'Remove portion' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Link purchase' }))
    expect(onLink).toHaveBeenCalledWith([
      expect.objectContaining({ gift_budget_id: 'b3', amount_cents: 45_00 }),
    ])
  })

  it('asks for the ad hoc budget before a portion counts against it', async () => {
    const user = userEvent.setup()
    renderInbox({ recipientChoices: [bob] })

    await expandInbox(user)
    await user.click(screen.getByRole('button', { name: 'Link to a gift' }))
    await user.click(screen.getByRole('radio', { name: 'Ad hoc' }))
    expect(screen.getByText(/set the ad hoc gifts budget/i)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Link purchase' })).toBeDisabled()
  })

  it('sets a candidate aside as not a gift', async () => {
    const user = userEvent.setup()
    const onDismiss = vi.fn()
    renderInbox({ onDismiss })

    await expandInbox(user)
    await user.click(screen.getByRole('button', { name: 'Not a gift' }))
    expect(onDismiss).toHaveBeenCalledWith('t1')
  })

  it('reveals the set-aside candidates and undoes one', async () => {
    const user = userEvent.setup()
    const onRestore = vi.fn()
    renderInbox({ dismissed: [setAside], onRestore })

    await expandInbox(user)

    // The set-aside list stays collapsed until asked for, so a routine charity
    // donation does not clutter the inbox.
    expect(screen.getByText('Red Cross')).not.toBeVisible()

    await user.click(screen.getByRole('button', { name: 'Set aside (1)' }))
    expect(screen.getByText('Red Cross')).toBeVisible()

    await user.click(screen.getByRole('button', { name: 'Undo' }))
    expect(onRestore).toHaveBeenCalledWith('d2')

    await user.click(screen.getByRole('button', { name: 'Hide set aside' }))
    expect(screen.getByRole('button', { name: 'Set aside (1)' })).toBeInTheDocument()
  })

  it('keeps the section for an undo when every candidate was set aside', async () => {
    const user = userEvent.setup()
    renderInbox({ candidates: [], dismissed: [setAside] })

    await expandInbox(user)
    expect(screen.getByRole('button', { name: 'Set aside (1)' })).toBeVisible()
  })

  it('shows an error and keeps the form open when the link fails', async () => {
    const user = userEvent.setup()
    const onLink = vi.fn().mockRejectedValue(new Error('boom'))
    renderInbox({ onLink, recipientChoices: [bob] })

    await expandInbox(user)
    await user.click(screen.getByRole('button', { name: 'Link to a gift' }))
    await user.click(screen.getByRole('button', { name: 'Link purchase' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(/could not link this purchase/i)
  })
})
