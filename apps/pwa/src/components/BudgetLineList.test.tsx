import { MemoryRouter } from 'react-router-dom'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BudgetLine } from '../hooks/useBudgetLines'
import { LIFESPAN_COPY } from '../lib/budgetLineLifespan'
import { makeBudgetLine as line, makeInstalmentLine } from '../test/fixtures'
import { render, screen, setWideViewport, waitFor, within } from '../test/render'
import { enter } from '../test/userInput'
import { BudgetLineList } from './BudgetLineList'

const TODAY = '2026-06-01'

const lines = [
  line({
    id: 'a',
    line_group: 'needs',
    name: 'Rent',
    amount_cents: 100_00,
    frequency: 'fortnightly',
  }),
  line({ id: 'b', line_group: 'needs', name: 'Power', amount_cents: 50_00, frequency: 'weekly' }),
  line({
    id: 'c',
    line_group: 'wants',
    name: 'Streaming',
    amount_cents: 30_00,
    frequency: 'monthly',
  }),
]

describe('BudgetLineList', () => {
  beforeEach(() => window.localStorage.clear())
  afterEach(() => window.localStorage.clear())

  it('renders every group with a fortnightly subtotal', () => {
    render(
      <BudgetLineList
        today={TODAY}
        lines={lines}
        goals={[]}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
      />,
    )

    for (const label of ['Needs', 'Wants', 'Discretionary', 'Savings', 'Investments']) {
      expect(screen.getByRole('heading', { name: label })).toBeInTheDocument()
    }

    // Rent $100/fn + Power $50/week ($100/fn) = $200.00/fn.
    expect(screen.getByLabelText('Needs fortnightly subtotal')).toHaveTextContent('$200.00 / fn')
    // Streaming $30/month → annual $360 → $13.85/fn.
    expect(screen.getByLabelText('Wants fortnightly subtotal')).toHaveTextContent('$13.85 / fn')
    expect(screen.getByLabelText('Savings fortnightly subtotal')).toHaveTextContent('$0.00 / fn')
  })

  it('groups each line under its group and shows its normalized fortnightly amount', () => {
    render(
      <BudgetLineList
        today={TODAY}
        lines={lines}
        goals={[]}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
      />,
    )

    const power = screen.getByText('Power').closest('.mantine-Card-root') as HTMLElement
    expect(within(power).getByText('$50.00')).toBeInTheDocument()
    expect(within(power).getByText('Weekly')).toBeInTheDocument()
    expect(within(power).getByText('$100.00')).toBeInTheDocument()
  })

  it.each([false, true])('lists a Maybuy’s instalments read-only (wide: %s)', (wide) => {
    if (wide) setWideViewport()
    render(
      <BudgetLineList
        today={TODAY}
        lines={[makeInstalmentLine()]}
        goals={[{ id: 'maybuy', name: 'Switch', maybuy_status: 'active' }]}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
        onRetire={vi.fn()}
      />,
    )
    expect(screen.getByText('Maybuy instalments')).toBeInTheDocument()
    expect(screen.getByText('Managed in Up')).toBeInTheDocument()
    expect(screen.getByText('Ends 12 Jan 2027')).toBeInTheDocument()
    expect(screen.getByTitle('Goal: Switch')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /stop budgeting/i })).not.toBeInTheDocument()
  })

  it.each([false, true])(
    'shows when any item ends, and offers no second stop (wide: %s)',
    (wide) => {
      if (wide) setWideViewport()
      render(
        <BudgetLineList
          today="2027-01-02"
          lines={[line({ id: 'storage', name: 'Storage', retired_on: '2027-01-10' })]}
          goals={[]}
          countedSpendIds={new Set(['storage'])}
          onCreate={vi.fn()}
          onUpdate={vi.fn()}
          onDelete={vi.fn()}
          onRetire={vi.fn()}
        />,
      )
      expect(screen.getByText('Ends 9 Jan 2027')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /stop budgeting/i })).not.toBeInTheDocument()
    },
  )

  describe('an item with something coming', () => {
    const ending = line({
      id: 'runna',
      line_group: 'wants',
      name: 'Runna',
      amount_cents: 29_99,
      frequency: 'monthly',
      retired_on: '2027-01-10',
    })
    const next = line({
      id: 'runna-annual',
      line_group: 'wants',
      name: 'Runna',
      amount_cents: 199_99,
      frequency: 'annual',
      starts_on: '2027-01-10',
      replaces_id: 'runna',
    })
    function setup(lines: BudgetLine[]) {
      const handlers = {
        onKeep: vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined),
        onChangeFrom: vi.fn().mockResolvedValue(undefined),
      }
      render(
        <BudgetLineList
          today="2027-01-02"
          lines={lines}
          goals={[]}
          countedSpendIds={new Set(['runna'])}
          onCreate={vi.fn()}
          onUpdate={vi.fn()}
          onDelete={vi.fn()}
          onRetire={vi.fn()}
          {...handlers}
        />,
      )
      return handlers
    }

    it.each([false, true])('shows once, naming its coming change (wide: %s)', (wide) => {
      if (wide) setWideViewport()
      setup([ending, next])
      expect(screen.getAllByText('Runna')).toHaveLength(1)
      expect(screen.getByText('From 10 Jan 2027: $199.99 annually')).toBeInTheDocument()
      expect(screen.queryByText(/^(Ends|Starts) /)).not.toBeInTheDocument()
    })

    it('cancels the coming change', async () => {
      const user = userEvent.setup()
      const { onKeep } = setup([ending, next])
      await user.click(screen.getByRole('button', { name: 'Upcoming change to Runna' }))
      await user.click(screen.getByRole('button', { name: 'Cancel change' }))
      expect(await screen.findByText(/^Could not keep budgeting/)).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Cancel change' }))
      await waitFor(() =>
        expect(screen.queryByRole('button', { name: 'Cancel change' })).toBeNull(),
      )
      expect(onKeep).toHaveBeenCalledWith('runna')
    })

    it('replaces the coming change, starting from its details and day', async () => {
      const user = userEvent.setup()
      const { onChangeFrom } = setup([ending, next])
      await user.click(screen.getByRole('button', { name: 'Upcoming change to Runna' }))
      await user.click(screen.getByRole('button', { name: 'Edit change' }))
      expect(screen.queryByRole('switch')).not.toBeInTheDocument()
      const amount = screen.getByRole('textbox', { name: 'Amount' })
      await user.clear(amount)
      await user.type(amount, '180')
      await user.click(screen.getByRole('button', { name: 'Save change' }))
      await waitFor(() =>
        expect(onChangeFrom).toHaveBeenCalledWith(
          'runna',
          '2027-01-10',
          expect.objectContaining({ amount_cents: 180_00, frequency: 'annual' }),
        ),
      )
    })

    it('clears a coming end', async () => {
      const user = userEvent.setup()
      const { onKeep } = setup([ending])
      await user.click(screen.getByRole('button', { name: 'Keep budgeting for Runna' }))
      await user.click(screen.getByRole('button', { name: 'Keep budgeting' }))
      await waitFor(() => expect(onKeep).toHaveBeenCalledWith('runna'))
    })
  })

  it('shows an empty hint for a group with no lines', () => {
    render(
      <BudgetLineList
        today={TODAY}
        lines={lines}
        goals={[]}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
      />,
    )
    expect(screen.getByText(/no investments items yet/i)).toBeInTheDocument()
  })

  it('identifies each line’s route on desktop: the funding account, and the goal for savings', () => {
    setWideViewport()
    render(
      <BudgetLineList
        today={TODAY}
        lines={[
          line({ id: 'n', line_group: 'needs', name: 'Rent', destination_account_id: 'acc1' }),
          line({ id: 's', line_group: 'savings', name: 'Deposit saver', goal_id: 'g1' }),
        ]}
        goals={[{ id: 'g1', name: 'House deposit' }]}
        accounts={[{ id: 'acc1', name: 'Everyday' }]}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
      />,
    )

    expect(screen.getByText('Everyday')).toBeInTheDocument()
    expect(screen.getByText('House deposit')).toBeInTheDocument()
  })

  it('shows each line’s route badge on the mobile card', () => {
    render(
      <BudgetLineList
        today={TODAY}
        lines={[
          line({ id: 'n', line_group: 'needs', name: 'Rent', destination_account_id: 'acc1' }),
          line({ id: 's', line_group: 'savings', name: 'Deposit saver', goal_id: 'g1' }),
        ]}
        goals={[{ id: 'g1', name: 'House deposit' }]}
        accounts={[{ id: 'acc1', name: 'Everyday' }]}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
      />,
    )

    const rent = screen.getByText('Rent').closest('.mantine-Card-root') as HTMLElement
    expect(within(rent).getByText('Everyday')).toBeInTheDocument()
    const saver = screen.getByText('Deposit saver').closest('.mantine-Card-root') as HTMLElement
    expect(within(saver).getByText('House deposit')).toBeInTheDocument()
  })

  it('uses an account/goal emoji as the route icon and strips it from the label on desktop', () => {
    setWideViewport()
    render(
      <BudgetLineList
        today={TODAY}
        lines={[
          line({ id: 'n', line_group: 'needs', name: 'Rent', destination_account_id: 'acc1' }),
          line({ id: 's', line_group: 'savings', name: 'Deposit saver', goal_id: 'g1' }),
        ]}
        goals={[{ id: 'g1', name: '🏦 House deposit' }]}
        accounts={[{ id: 'acc1', name: '🏖️ Holiday' }]}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
      />,
    )

    expect(screen.getByText('Holiday')).toBeInTheDocument()
    expect(screen.queryByText('🏖️ Holiday')).not.toBeInTheDocument()
    expect(screen.getByText('House deposit')).toBeInTheDocument()
    expect(screen.queryByText('🏦 House deposit')).not.toBeInTheDocument()
  })

  it('shows no route badge for an unrouted line', () => {
    render(
      <BudgetLineList
        today={TODAY}
        lines={[line({ id: 'n', line_group: 'needs', name: 'Rent' })]}
        goals={[]}
        accounts={[{ id: 'acc1', name: 'Everyday' }]}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
      />,
    )

    const rent = screen.getByText('Rent').closest('.mantine-Card-root') as HTMLElement
    expect(within(rent).queryByText('Everyday')).not.toBeInTheDocument()
  })

  it('edits a line in place', async () => {
    const user = userEvent.setup()
    render(
      <BudgetLineList
        today={TODAY}
        lines={lines}
        goals={[]}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
      />,
    )

    const rent = screen.getByText('Rent').closest('.mantine-Card-root') as HTMLElement
    await user.click(within(rent).getByRole('button', { name: /edit/i }))

    expect(screen.getByRole('button', { name: /save changes/i })).toBeInTheDocument()
    expect(screen.getByLabelText(/name/i)).toHaveValue('Rent')
  })

  it('saves a manual line edit', async () => {
    const user = userEvent.setup()
    const onUpdate = vi.fn().mockResolvedValue(undefined)
    render(
      <BudgetLineList
        today={TODAY}
        lines={lines}
        goals={[]}
        onCreate={vi.fn()}
        onUpdate={onUpdate}
        onDelete={vi.fn()}
      />,
    )

    const rent = screen.getByText('Rent').closest('.mantine-Card-root') as HTMLElement
    await user.click(within(rent).getByRole('button', { name: /edit/i }))
    const nameInput = screen.getByLabelText(/name/i)
    await user.clear(nameInput)
    await user.type(nameInput, 'Mortgage')
    await user.click(screen.getByRole('button', { name: /save changes/i }))

    await waitFor(() =>
      expect(onUpdate).toHaveBeenCalledWith('a', expect.objectContaining({ name: 'Mortgage' })),
    )
  })

  it('deletes a line after confirming', async () => {
    const user = userEvent.setup()
    const onDelete = vi.fn()
    render(
      <BudgetLineList
        today={TODAY}
        lines={lines}
        goals={[]}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
        onDelete={onDelete}
      />,
    )

    const rent = screen.getByText('Rent').closest('.mantine-Card-root') as HTMLElement
    await user.click(within(rent).getByRole('button', { name: /delete/i }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^delete$/i }))

    await waitFor(() => expect(onDelete).toHaveBeenCalledWith('a'))
  })

  it('creates a line from the universal add form', async () => {
    const user = userEvent.setup()
    const onCreate = vi.fn().mockResolvedValue(undefined)
    render(
      <BudgetLineList
        today={TODAY}
        lines={[]}
        goals={[]}
        onCreate={onCreate}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Add item' }))
    const form = screen.getByRole('textbox', { name: /name/i }).closest('form') as HTMLElement
    await user.type(within(form).getByLabelText(/name/i), 'Misc')
    await user.type(within(form).getByLabelText(/amount/i), '10')
    await user.click(within(form).getByRole('button', { name: 'Add item' }))

    await waitFor(() =>
      expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ name: 'Misc' })),
    )
  })

  it('creates a line from a per-group add form', async () => {
    const user = userEvent.setup()
    const onCreate = vi.fn().mockResolvedValue(undefined)
    render(
      <BudgetLineList
        today={TODAY}
        lines={[]}
        goals={[]}
        onCreate={onCreate}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
      />,
    )

    await user.click(screen.getByRole('button', { name: /add wants item/i }))
    const form = screen.getByRole('textbox', { name: /name/i }).closest('form') as HTMLElement
    await user.type(within(form).getByLabelText(/name/i), 'Dining')
    await user.type(within(form).getByLabelText(/amount/i), '50')
    await user.click(within(form).getByRole('button', { name: /add item/i }))

    await waitFor(() =>
      expect(onCreate).toHaveBeenCalledWith(
        expect.objectContaining({ line_group: 'wants', name: 'Dining' }),
      ),
    )
  })

  it('offers the funding accounts when editing a line', async () => {
    const user = userEvent.setup()
    render(
      <BudgetLineList
        today={TODAY}
        lines={lines}
        goals={[]}
        accounts={[{ id: 'acc1', name: 'Everyday' }]}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
      />,
    )

    const rent = screen.getByText('Rent').closest('.mantine-Card-root') as HTMLElement
    await user.click(within(rent).getByRole('button', { name: /edit/i }))
    await user.click(screen.getByRole('combobox', { name: /funded from/i }))

    expect(await screen.findByRole('option', { name: 'Everyday' })).toBeInTheDocument()
  })

  it('opens a per-group add form scoped to that group', async () => {
    const user = userEvent.setup()
    render(
      <BudgetLineList
        today={TODAY}
        lines={[]}
        goals={[]}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
      />,
    )

    await user.click(screen.getByRole('button', { name: /add wants item/i }))

    // The universal trigger stays put and the opened form adds its own submit button.
    expect(screen.getAllByRole('button', { name: 'Add item' })).toHaveLength(2)
    expect(screen.getByRole('combobox', { name: /group/i })).toHaveValue('Wants')
  })

  it('filters visible lines by name as the user searches', async () => {
    const user = userEvent.setup()
    render(
      <BudgetLineList
        today={TODAY}
        lines={lines}
        goals={[]}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
      />,
    )

    await user.type(screen.getByLabelText('Search budget items'), 'rent')

    expect(screen.getByText('Rent')).toBeInTheDocument()
    expect(screen.queryByText('Power')).not.toBeInTheDocument()
    expect(screen.queryByText('Streaming')).not.toBeInTheDocument()
    // The group's subtotal stays computed over every line, not the filtered set.
    expect(screen.getByLabelText('Needs fortnightly subtotal')).toHaveTextContent('$200.00 / fn')
  })

  it('clears the search with the clear button', async () => {
    const user = userEvent.setup()
    render(
      <BudgetLineList
        today={TODAY}
        lines={lines}
        goals={[]}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
      />,
    )

    const search = screen.getByLabelText('Search budget items')
    await user.type(search, 'rent')
    await user.click(screen.getByRole('button', { name: /clear search/i }))

    expect(search).toHaveValue('')
    expect(screen.getByText('Power')).toBeInTheDocument()
  })

  it('shows no route badge for a savings line with an unresolved goal', () => {
    render(
      <BudgetLineList
        today={TODAY}
        lines={[line({ id: 's', line_group: 'savings', name: 'Mystery saver', goal_id: 'gone' })]}
        goals={[{ id: 'g1', name: 'House deposit' }]}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
      />,
    )

    const card = screen.getByText('Mystery saver').closest('.mantine-Card-root') as HTMLElement
    expect(within(card).queryByText('House deposit')).not.toBeInTheDocument()
  })

  it('shows no route badge for a savings line with no linked goal', () => {
    render(
      <BudgetLineList
        today={TODAY}
        lines={[line({ id: 's', line_group: 'savings', name: 'Unlinked', goal_id: null })]}
        goals={[{ id: 'g1', name: 'House deposit' }]}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
      />,
    )

    const card = screen.getByText('Unlinked').closest('.mantine-Card-root') as HTMLElement
    expect(within(card).queryByText('House deposit')).not.toBeInTheDocument()
  })

  it('icons a savings line’s route from the goal’s linked saver on desktop', () => {
    setWideViewport()
    render(
      <BudgetLineList
        today={TODAY}
        lines={[line({ id: 's', line_group: 'savings', name: 'Deposit', goal_id: 'g1' })]}
        goals={[{ id: 'g1', name: 'House', linkedAccountId: 'acc1' }]}
        accounts={[{ id: 'acc1', name: 'Up House Saver' }]}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
      />,
    )

    expect(screen.getByText('House')).toBeInTheDocument()
  })

  it('sorts the lines within a group by name', async () => {
    const user = userEvent.setup()
    render(
      <BudgetLineList
        today={TODAY}
        lines={lines}
        goals={[]}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
      />,
    )

    // Default order lists Power before Rent (Rent inserted first, then Power).
    const namesBefore = screen.getAllByText(/Rent|Power/).map((node) => node.textContent)
    expect(namesBefore).toEqual(['Rent', 'Power'])

    await user.click(screen.getByRole('combobox', { name: /sort by/i }))
    await user.click(screen.getByRole('option', { name: 'Name' }))

    const namesAfter = screen.getAllByText(/Rent|Power/).map((node) => node.textContent)
    expect(namesAfter).toEqual(['Power', 'Rent'])
  })

  it('sorts the lines within a group by fortnightly amount', async () => {
    const user = userEvent.setup()
    render(
      <BudgetLineList
        today={TODAY}
        lines={[
          line({
            id: 'r',
            line_group: 'needs',
            name: 'Rent',
            amount_cents: 200_00,
            frequency: 'fortnightly',
          }),
          line({
            id: 'p',
            line_group: 'needs',
            name: 'Power',
            amount_cents: 50_00,
            frequency: 'weekly',
          }),
          line({
            id: 'q',
            line_group: 'needs',
            name: 'Quarterly',
            amount_cents: 300_00,
            frequency: 'every_n_weeks',
            interval_count: 4,
          }),
        ]}
        goals={[]}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
      />,
    )

    await user.click(screen.getByRole('combobox', { name: /sort by/i }))
    await user.click(screen.getByRole('option', { name: 'Amount' }))

    // Power $100/fn, Quarterly $150/fn (every 4 weeks), Rent $200/fn ascending.
    expect(screen.getAllByText(/Rent|Power|Quarterly/).map((node) => node.textContent)).toEqual([
      'Power',
      'Quarterly',
      'Rent',
    ])
  })

  it('renders a derived line read-only when derived edits are unsupported', () => {
    render(
      <MemoryRouter>
        <BudgetLineList
          today={TODAY}
          lines={[line({ id: 'g', line_group: 'wants', name: 'Presents', breakdown_id: 'b1' })]}
          goals={[]}
          breakdowns={[{ id: 'b1', name: 'Gifts', line_group: 'wants' }]}
          onCreate={vi.fn()}
          onUpdate={vi.fn()}
          onDelete={vi.fn()}
        />
      </MemoryRouter>,
    )

    const card = screen.getByText('Presents').closest('.mantine-Card-root') as HTMLElement
    // The chevron still links to the breakdown, but with no derived-edit handler
    // there is no inline edit pencil.
    expect(within(card).getByRole('link', { name: /open breakdown/i })).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: /edit/i })).not.toBeInTheDocument()
  })

  it('renders a route badge and a derived chevron in the dense desktop row', () => {
    const original = window.matchMedia
    window.matchMedia = ((query: string) =>
      ({
        matches: query.includes('48em'),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }) as unknown as MediaQueryList) as typeof window.matchMedia
    try {
      render(
        <MemoryRouter>
          <BudgetLineList
            today={TODAY}
            lines={[
              line({ id: 'n', line_group: 'needs', name: 'Rent', destination_account_id: 'acc1' }),
              line({ id: 'g', line_group: 'wants', name: 'Presents', breakdown_id: 'b1' }),
            ]}
            goals={[]}
            accounts={[{ id: 'acc1', name: 'Everyday' }]}
            breakdowns={[{ id: 'b1', name: 'Gifts', line_group: 'wants' }]}
            onCreate={vi.fn()}
            onUpdate={vi.fn()}
            onUpdateDerivedLine={vi.fn()}
            onDelete={vi.fn()}
          />
        </MemoryRouter>,
      )

      expect(screen.getByText('Everyday')).toBeInTheDocument()
      expect(screen.getByRole('link', { name: /open breakdown/i })).toBeInTheDocument()
    } finally {
      window.matchMedia = original
    }
  })

  it('persists the chosen sort across a remount', async () => {
    const user = userEvent.setup()
    const { unmount } = render(
      <BudgetLineList
        today={TODAY}
        lines={lines}
        goals={[]}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
      />,
    )

    await user.click(screen.getByRole('combobox', { name: /sort by/i }))
    await user.click(screen.getByRole('option', { name: 'Name' }))
    await user.click(screen.getByRole('button', { name: /toggle sort direction/i }))

    // Name descending lists Rent before Power within the Needs group.
    expect(screen.getAllByText(/Rent|Power/).map((node) => node.textContent)).toEqual([
      'Rent',
      'Power',
    ])

    unmount()
    render(
      <BudgetLineList
        today={TODAY}
        lines={lines}
        goals={[]}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
      />,
    )

    expect(screen.getByRole('combobox', { name: /sort by/i })).toHaveValue('Name')
    expect(screen.getAllByText(/Rent|Power/).map((node) => node.textContent)).toEqual([
      'Rent',
      'Power',
    ])
  })

  it('renders a derived line with an edit pencil beside its breakdown chevron', () => {
    render(
      <MemoryRouter>
        <BudgetLineList
          today={TODAY}
          lines={[line({ id: 'g', line_group: 'wants', name: 'Presents', breakdown_id: 'b1' })]}
          goals={[]}
          breakdowns={[{ id: 'b1', name: 'Gifts', line_group: 'wants' }]}
          onCreate={vi.fn()}
          onUpdate={vi.fn()}
          onUpdateDerivedLine={vi.fn()}
          onDelete={vi.fn()}
        />
      </MemoryRouter>,
    )
    const card = screen.getByText('Presents').closest('.mantine-Card-root') as HTMLElement
    // A chevron links through to the breakdown's editor.
    expect(within(card).getByRole('link', { name: /open breakdown/i })).toHaveAttribute(
      'href',
      '/breakdowns/b1',
    )
    // The breakdown chip is gone; the chevron and pencil are the affordances.
    expect(within(card).queryByText('Gifts')).not.toBeInTheDocument()
    // A derived line edits inline like a manual line, but never deletes from the budget.
    expect(within(card).getByRole('button', { name: /edit/i })).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: /delete/i })).not.toBeInTheDocument()
  })

  it('links a generic derived line to its breakdown and a gift line to the Gifts tab', () => {
    render(
      <MemoryRouter>
        <BudgetLineList
          today={TODAY}
          lines={[
            line({ id: 'meds', line_group: 'needs', name: 'Meds', breakdown_id: 'b-meds' }),
            line({
              id: 'gift',
              line_group: 'wants',
              name: 'Gifts for Sam',
              is_gift_line: true,
            }),
          ]}
          goals={[]}
          breakdowns={[{ id: 'b-meds', name: 'Meds', line_group: 'needs' }]}
          onCreate={vi.fn()}
          onUpdate={vi.fn()}
          onUpdateDerivedLine={vi.fn()}
          onDelete={vi.fn()}
        />
      </MemoryRouter>,
    )

    const generic = screen.getByText('Meds').closest('.mantine-Card-root') as HTMLElement
    expect(within(generic).getByRole('link', { name: /open breakdown/i })).toHaveAttribute(
      'href',
      '/breakdowns/b-meds',
    )

    const gift = screen.getByText('Gifts for Sam').closest('.mantine-Card-root') as HTMLElement
    expect(within(gift).queryByRole('link', { name: /open breakdown/i })).not.toBeInTheDocument()
    expect(within(gift).getByRole('link', { name: /open gifts/i })).toHaveAttribute(
      'href',
      '/gifts',
    )
  })

  it('opens the derived-line editor with the amount locked and no frequency input', async () => {
    const user = userEvent.setup()
    render(
      <MemoryRouter>
        <BudgetLineList
          today={TODAY}
          lines={[
            line({
              id: 'g',
              line_group: 'wants',
              name: 'Presents',
              amount_cents: 120_00,
              frequency: 'annual',
              breakdown_id: 'b1',
            }),
          ]}
          goals={[]}
          accounts={[{ id: 'acc1', name: 'Everyday' }]}
          breakdowns={[{ id: 'b1', name: 'Gifts', line_group: 'wants' }]}
          onCreate={vi.fn()}
          onUpdate={vi.fn()}
          onUpdateDerivedLine={vi.fn()}
          onDelete={vi.fn()}
        />
      </MemoryRouter>,
    )

    await user.click(screen.getByRole('button', { name: /edit/i }))

    // The name seeds from the owning breakdown.
    expect(screen.getByRole('textbox', { name: /name/i })).toHaveValue('Gifts')
    // The amount is breakdown-owned: linked out, never an editable input.
    expect(screen.queryByRole('spinbutton', { name: /amount/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: /frequency/i })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: /edit in breakdown/i })).toHaveAttribute(
      'href',
      '/breakdowns/b1',
    )
  })

  it('offers only the account-funded groups when editing a derived line', async () => {
    const user = userEvent.setup()
    render(
      <MemoryRouter>
        <BudgetLineList
          today={TODAY}
          lines={[line({ id: 'g', line_group: 'wants', name: 'Presents', breakdown_id: 'b1' })]}
          goals={[]}
          breakdowns={[{ id: 'b1', name: 'Gifts', line_group: 'wants' }]}
          onCreate={vi.fn()}
          onUpdate={vi.fn()}
          onUpdateDerivedLine={vi.fn()}
          onDelete={vi.fn()}
        />
      </MemoryRouter>,
    )

    await user.click(screen.getByRole('button', { name: /edit/i }))
    await user.click(screen.getByRole('combobox', { name: /group/i }))

    expect(screen.getByRole('option', { name: 'Needs' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Discretionary' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Savings' })).not.toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Investments' })).not.toBeInTheDocument()
  })

  it('saves a derived line’s name, group, and funding account', async () => {
    const user = userEvent.setup()
    const onUpdateDerivedLine = vi.fn().mockResolvedValue(undefined)
    render(
      <MemoryRouter>
        <BudgetLineList
          today={TODAY}
          lines={[line({ id: 'g', line_group: 'wants', name: 'Presents', breakdown_id: 'b1' })]}
          goals={[]}
          accounts={[{ id: 'acc1', name: 'Everyday' }]}
          breakdowns={[{ id: 'b1', name: 'Gifts', line_group: 'wants' }]}
          onCreate={vi.fn()}
          onUpdate={vi.fn()}
          onUpdateDerivedLine={onUpdateDerivedLine}
          onDelete={vi.fn()}
        />
      </MemoryRouter>,
    )

    await user.click(screen.getByRole('button', { name: /edit/i }))
    const nameInput = screen.getByRole('textbox', { name: /name/i })
    await user.clear(nameInput)
    await user.type(nameInput, 'Christmas gifts')
    await user.click(screen.getByRole('combobox', { name: /funded from/i }))
    await user.click(await screen.findByRole('option', { name: 'Everyday' }))
    await user.click(screen.getByRole('button', { name: /save changes/i }))

    expect(onUpdateDerivedLine).toHaveBeenCalledWith('g', {
      name: 'Christmas gifts',
      line_group: 'wants',
      destination_account_id: 'acc1',
    })
  })

  it('locks the funding picker when editing a gift member line', async () => {
    const user = userEvent.setup()
    render(
      <MemoryRouter>
        <BudgetLineList
          today={TODAY}
          lines={[
            line({
              id: 'g',
              line_group: 'wants',
              name: 'Gifts for Sam',
              is_gift_line: true,
              gift_recipient_member_id: 'm-sam',
              destination_account_id: 'will-txn',
            }),
          ]}
          goals={[]}
          accounts={[{ id: 'will-txn', name: 'Will’s Spending' }]}
          breakdowns={[]}
          onCreate={vi.fn()}
          onUpdate={vi.fn()}
          onUpdateDerivedLine={vi.fn()}
          onDelete={vi.fn()}
        />
      </MemoryRouter>,
    )

    await user.click(screen.getByRole('button', { name: /edit/i }))

    // The partition name shows read-only and the funding picker is replaced by a note.
    expect(screen.queryByRole('textbox', { name: /name/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: /funded from/i })).not.toBeInTheDocument()
    expect(screen.getByText(/automatically from the buyer's spending account/i)).toBeInTheDocument()
  })

  it('renders each line as a dense borderless row on desktop', () => {
    // From `sm` up the line drops the bordered card for a single table-like row.
    const original = window.matchMedia
    window.matchMedia = ((query: string) =>
      ({
        matches: query.includes('48em'),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }) as unknown as MediaQueryList) as typeof window.matchMedia
    try {
      render(
        <BudgetLineList
          today={TODAY}
          lines={lines}
          goals={[]}
          onCreate={vi.fn()}
          onUpdate={vi.fn()}
          onDelete={vi.fn()}
        />,
      )

      const power = screen.getByText('Power')
      expect(power.closest('.mantine-Card-root')).toBeNull()
      const row = power.closest('div')?.parentElement as HTMLElement
      expect(within(row).getByText('$50.00')).toBeInTheDocument()
      expect(within(row).getByText('Weekly')).toBeInTheDocument()
      expect(within(row).getByText('$100.00')).toBeInTheDocument()
      expect(within(row).getByRole('button', { name: /edit/i })).toBeInTheDocument()
      expect(within(row).getByRole('button', { name: /delete/i })).toBeInTheDocument()
    } finally {
      window.matchMedia = original
    }
  })

  it('opens an unscoped add form via the universal Add item button', async () => {
    const user = userEvent.setup()
    render(
      <BudgetLineList
        today={TODAY}
        lines={lines}
        goals={[]}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Add item' }))

    // The trigger stays put and the opened form adds its own submit button.
    expect(screen.getAllByRole('button', { name: 'Add item' })).toHaveLength(2)
    // Unlike the per-group button, it defaults to the first group, not a scoped one.
    expect(screen.getByRole('combobox', { name: /group/i })).toHaveValue('Needs')
  })

  it.each([
    ['wide', true],
    ['narrow', false],
  ])('links a line with a management URL to it in a new tab (%s)', (_label, wide) => {
    if (wide) {
      setWideViewport()
    }
    render(
      <BudgetLineList
        today={TODAY}
        lines={[
          line({
            id: 'n',
            line_group: 'wants',
            name: 'Netflix',
            management_url: 'https://www.netflix.com/account',
          }),
          line({ id: 'p', line_group: 'wants', name: 'Plain' }),
        ]}
        goals={[]}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
      />,
    )

    const link = screen.getByRole('link', { name: 'Manage Netflix subscription' })
    expect(link).toHaveAttribute('href', 'https://www.netflix.com/account')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.queryByRole('link', { name: 'Manage Plain subscription' })).toBeNull()
  })

  describe('with member allowances', () => {
    const allowances = [
      {
        name: 'Ada’s allowance',
        allowance: { memberId: 'm1', amountCents: 200_00, frequency: 'fortnightly' as const },
      },
    ]
    const discretionary = [
      line({ id: 'd1', line_group: 'discretionary', name: 'Books', amount_cents: 20_00 }),
      line({
        id: 'd2',
        line_group: 'discretionary',
        name: 'Gym',
        amount_cents: 60_00,
        allowance_member_id: 'm1',
      }),
    ]

    it('counts the allowance in Discretionary, not the lines drawn from it', () => {
      render(
        <BudgetLineList
          today={TODAY}
          lines={discretionary}
          goals={[]}
          allowances={allowances}
          onCreate={vi.fn()}
          onUpdate={vi.fn()}
          onDelete={vi.fn()}
        />,
      )

      // Books $20 + the $200 allowance; the $60 gym is drawn inside it.
      expect(screen.getByLabelText('Discretionary fortnightly subtotal')).toHaveTextContent(
        '$220.00 / fn',
      )
    })

    it('badges a drawn line with its allowance', () => {
      render(
        <BudgetLineList
          today={TODAY}
          lines={discretionary}
          goals={[]}
          allowances={allowances}
          ownAllowanceMemberId="m2"
          onCreate={vi.fn()}
          onUpdate={vi.fn()}
          onDelete={vi.fn()}
        />,
      )

      expect(screen.getByTitle('Drawn from Ada’s allowance')).toHaveTextContent('Ada’s allowance')
    })

    it('offers the member’s allowance when adding an item', async () => {
      const user = userEvent.setup()
      render(
        <BudgetLineList
          today={TODAY}
          lines={discretionary}
          goals={[]}
          allowances={allowances}
          ownAllowanceMemberId="m1"
          onCreate={vi.fn()}
          onUpdate={vi.fn()}
          onDelete={vi.fn()}
        />,
      )

      await user.click(screen.getByRole('button', { name: 'Add Discretionary item' }))
      expect(screen.getByRole('combobox', { name: /draw from allowance/i })).toBeInTheDocument()
    })

    it('leaves the signed-in member’s allowance items to the allowance page', () => {
      render(
        <BudgetLineList
          today={TODAY}
          lines={discretionary}
          goals={[]}
          allowances={allowances}
          ownAllowanceMemberId="m1"
          onCreate={vi.fn()}
          onUpdate={vi.fn()}
          onDelete={vi.fn()}
        />,
      )

      expect(screen.queryByText('Gym')).toBeNull()
      expect(screen.getByText('Books')).toBeInTheDocument()
      expect(screen.queryByRole('heading', { name: 'Your allowance' })).toBeNull()
      expect(screen.getByLabelText('Discretionary fortnightly subtotal')).toHaveTextContent(
        '$220.00 / fn',
      )
    })

    it('shows no picker for a co-member’s allowance, but counts its amount', async () => {
      const user = userEvent.setup()
      render(
        <BudgetLineList
          today={TODAY}
          lines={[]}
          goals={[]}
          allowances={allowances}
          ownAllowanceMemberId="m2"
          onCreate={vi.fn()}
          onUpdate={vi.fn()}
          onDelete={vi.fn()}
        />,
      )

      expect(screen.queryByRole('heading', { name: 'Your allowance' })).toBeNull()
      expect(screen.getByLabelText('Discretionary fortnightly subtotal')).toHaveTextContent(
        '$200.00 / fn',
      )
      await user.click(screen.getByRole('button', { name: 'Add Discretionary item' }))
      expect(screen.queryByRole('combobox', { name: /draw from allowance/i })).toBeNull()
    })
  })
  describe('lifespans', () => {
    const rent = line({ id: 'rent', line_group: 'needs', name: 'Rent', amount_cents: 100_00 })
    const gym = line({
      id: 'gym',
      line_group: 'needs',
      name: 'Gym',
      amount_cents: 40_00,
      starts_on: '2026-07-01',
    })
    const groceries = line({ id: 'groc', line_group: 'needs', name: 'Groceries' })

    it('lists a line not yet started with its start day, out of the subtotal', () => {
      render(
        <BudgetLineList
          today={TODAY}
          lines={[rent, gym]}
          goals={[]}
          onCreate={vi.fn()}
          onUpdate={vi.fn()}
          onDelete={vi.fn()}
        />,
      )
      expect(screen.getByText('Starts 1 July 2026')).toBeInTheDocument()
      expect(screen.getByLabelText('Needs fortnightly subtotal')).toHaveTextContent('$100.00 / fn')
    })

    it('stops a Temporary line only before its end', async () => {
      const user = userEvent.setup()
      render(
        <BudgetLineList
          today={TODAY}
          lines={[
            line({
              id: 'course',
              name: 'Course',
              line_group: 'temporary',
              starts_on: '2020-01-01',
              retired_on: '2026-06-02',
            }),
          ]}
          countedSpendIds={new Set(['course'])}
          goals={[]}
          onCreate={vi.fn()}
          onUpdate={vi.fn()}
          onDelete={vi.fn()}
          onRetire={vi.fn()}
        />,
      )
      await user.click(screen.getByRole('button', { name: 'Stop budgeting for Course' }))
      expect(screen.getByRole('button', { name: 'Stop budgeting' })).toBeEnabled()

      const stopOn = screen.getByRole('textbox', { name: 'Stop on' })
      await user.clear(stopOn)
      await enter(user, stopOn, '1 January 2099')
      await user.tab()
      expect(screen.getByText(LIFESPAN_COPY.changeAfterEnd)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Stop budgeting' })).toBeDisabled()
    })

    it('stops a line spending has counted toward instead of deleting it, naming the new default', async () => {
      const user = userEvent.setup()
      const onRetire = vi.fn().mockResolvedValue(undefined)
      render(
        <BudgetLineList
          today={TODAY}
          lines={[rent, groceries]}
          countedSpendIds={new Set(['rent'])}
          isDefaultFrom={(id) => id === 'rent'}
          goals={[]}
          onCreate={vi.fn()}
          onUpdate={vi.fn()}
          onDelete={vi.fn()}
          onRetire={onRetire}
        />,
      )
      const rentCard = screen.getByText('Rent').closest('.mantine-Card-root') as HTMLElement
      expect(within(rentCard).queryByRole('button', { name: 'Delete' })).toBeNull()
      await user.click(within(rentCard).getByRole('button', { name: 'Stop budgeting for Rent' }))

      expect(screen.getByRole('button', { name: 'Stop budgeting' })).toBeDisabled()
      await user.click(screen.getByRole('combobox', { name: 'New default item' }))
      await user.click(await screen.findByRole('option', { name: 'Groceries' }))
      await user.click(screen.getByRole('button', { name: 'Stop budgeting' }))

      await waitFor(() =>
        expect(onRetire).toHaveBeenCalledWith('rent', {
          retireOn: TODAY,
          newDefaultLineId: 'groc',
        }),
      )
    })

    it('stops a counted line that is not the default without naming a new one', async () => {
      const user = userEvent.setup()
      const onRetire = vi.fn().mockResolvedValue(undefined)
      render(
        <BudgetLineList
          today={TODAY}
          lines={[rent, groceries]}
          countedSpendIds={new Set(['rent'])}
          goals={[]}
          onCreate={vi.fn()}
          onUpdate={vi.fn()}
          onDelete={vi.fn()}
          onRetire={onRetire}
        />,
      )
      await user.click(screen.getByRole('button', { name: 'Stop budgeting for Rent' }))
      expect(screen.queryByRole('combobox', { name: 'New default item' })).toBeNull()
      await user.click(screen.getByRole('button', { name: 'Stop budgeting' }))

      await waitFor(() =>
        expect(onRetire).toHaveBeenCalledWith('rent', { retireOn: TODAY, newDefaultLineId: null }),
      )
    })

    it('offers neither delete nor stop on a counted line in planning mode', () => {
      render(
        <BudgetLineList
          today={TODAY}
          lines={[rent]}
          countedSpendIds={new Set(['rent'])}
          goals={[]}
          onCreate={vi.fn()}
          onUpdate={vi.fn()}
          onDelete={vi.fn()}
        />,
      )
      expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
      expect(screen.queryByRole('button', { name: /stop budgeting/i })).toBeNull()
      expect(screen.getByRole('button', { name: /edit/i })).toBeInTheDocument()
    })

    it('changes a line from a date with every field the form shows', async () => {
      const user = userEvent.setup()
      const onChangeFrom = vi.fn().mockResolvedValue(undefined)
      const onUpdate = vi.fn()
      render(
        <BudgetLineList
          today={TODAY}
          lines={[rent]}
          goals={[]}
          onCreate={vi.fn()}
          onUpdate={onUpdate}
          onDelete={vi.fn()}
          onChangeFrom={onChangeFrom}
        />,
      )
      await user.click(screen.getByRole('button', { name: /edit/i }))
      const amount = screen.getByLabelText(/amount/i)
      await user.clear(amount)
      await user.type(amount, '120')
      await user.click(screen.getByRole('switch', { name: /change from a date/i }))
      await user.click(screen.getByRole('button', { name: 'Save change' }))

      await waitFor(() =>
        expect(onChangeFrom).toHaveBeenCalledWith(
          'rent',
          TODAY,
          expect.objectContaining({ name: 'Rent', amount_cents: 120_00 }),
        ),
      )
      expect(onUpdate).not.toHaveBeenCalled()
    })
  })
})
