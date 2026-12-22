import { MemoryRouter } from 'react-router-dom'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { makeActualSpend, makeBudgetLine, makeMemberAllowance } from '../test/fixtures'
import { render, screen, waitFor, within } from '../test/render'
import { AllowanceScreen } from './AllowanceScreen'

const TODAY = '2026-06-01'

function renderScreen(overrides: Partial<Parameters<typeof AllowanceScreen>[0]> = {}) {
  const props = {
    memberName: 'Ada',
    today: TODAY,
    allowance: makeMemberAllowance(),
    lines: [],
    goals: [],
    accounts: [],
    onCreate: vi.fn().mockResolvedValue(undefined),
    onUpdate: vi.fn().mockResolvedValue(undefined),
    onDelete: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  }
  render(
    <MemoryRouter>
      <AllowanceScreen {...props} />
    </MemoryRouter>,
  )
  return props
}

describe('AllowanceScreen', () => {
  it('lists only the items drawn from the allowance, linking back to the budget', () => {
    renderScreen({
      lines: [
        makeBudgetLine({ id: 'l1', name: 'Gym', allowance_member_id: 'm1' }),
        makeBudgetLine({ id: 'l2', name: 'Rent', allowance_member_id: null }),
      ],
    })
    expect(screen.getByRole('heading', { name: 'Ada’s allowance' })).toBeInTheDocument()
    expect(screen.getByText('Gym')).toBeInTheDocument()
    expect(screen.queryByText('Rent')).toBeNull()
    expect(screen.getByRole('link', { name: /budget/i })).toHaveAttribute('href', '/budget')
  })

  it('shows the allowance’s spend with what is drawn from it, and each item’s', () => {
    renderScreen({
      lines: [makeBudgetLine({ id: 'l1', name: 'Gym', allowance_member_id: 'm1' })],
      actual: makeActualSpend(),
    })
    expect(screen.getByText('This fortnight · $120.00 of $200.00')).toBeInTheDocument()
    expect(screen.getByText('This fortnight · $120.00 of $500.00')).toBeInTheDocument()
  })

  it('opens the allowance’s and a drawn item’s rules', async () => {
    const user = userEvent.setup()
    const onOpenRules = vi.fn()
    renderScreen({
      lines: [makeBudgetLine({ id: 'l1', name: 'Gym', allowance_member_id: 'm1' })],
      onOpenRules,
    })
    await user.click(screen.getByRole('button', { name: 'Rules for Ada’s allowance' }))
    expect(onOpenRules).toHaveBeenCalledWith({
      target: { kind: 'allowance', id: 'm1' },
      title: 'Rules for Ada’s allowance',
    })
    await user.click(screen.getByRole('button', { name: 'Rules for Gym' }))
    expect(onOpenRules).toHaveBeenLastCalledWith({
      target: { kind: 'budget_line', id: 'l1' },
      title: 'Rules for Gym',
    })
  })

  it('says when nothing is drawn yet', () => {
    renderScreen()
    expect(screen.getByText('Nothing drawn from your allowance yet.')).toBeInTheDocument()
  })

  it('adds an item drawn from the allowance by default', async () => {
    const user = userEvent.setup()
    const { onCreate } = renderScreen()
    await user.click(screen.getByRole('button', { name: 'Add allowance item' }))
    const form = screen.getByRole('textbox', { name: /name/i }).closest('form') as HTMLElement
    await user.type(within(form).getByLabelText(/name/i), 'Coffee')
    await user.type(within(form).getByLabelText(/amount/i), '5')
    await user.click(within(form).getByRole('button', { name: /add item/i }))
    await waitFor(() =>
      expect(onCreate).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Coffee', allowance_member_id: 'm1' }),
      ),
    )
  })

  it('edits an item in place', async () => {
    const user = userEvent.setup()
    const { onUpdate } = renderScreen({
      lines: [makeBudgetLine({ id: 'l1', name: 'Gym', allowance_member_id: 'm1' })],
    })
    await user.click(screen.getByRole('button', { name: /edit/i }))
    await user.click(screen.getByRole('button', { name: /save/i }))
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith('l1', expect.any(Object)))
  })

  it('cancels an open add form', async () => {
    const user = userEvent.setup()
    renderScreen()
    await user.click(screen.getByRole('button', { name: 'Add allowance item' }))
    await user.click(screen.getByRole('button', { name: /cancel/i }))
    expect(screen.getByRole('button', { name: 'Add allowance item' })).toBeInTheDocument()
  })

  it('deletes an item after confirmation', async () => {
    const user = userEvent.setup()
    const { onDelete } = renderScreen({
      lines: [makeBudgetLine({ id: 'l1', name: 'Gym', allowance_member_id: 'm1' })],
    })
    await user.click(screen.getByRole('button', { name: /delete/i }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /delete/i }))
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith('l1'))
  })

  it('shows an empty bar for a zero allowance', () => {
    renderScreen({ allowance: makeMemberAllowance({ amount_cents: 0 }) })
    expect(screen.getByRole('progressbar', { name: 'Ada’s allowance drawn' })).toHaveAttribute(
      'aria-valuenow',
      '0',
    )
  })
  it('stops an item spending has counted toward, with no default to hand on', async () => {
    const user = userEvent.setup()
    const onRetire = vi.fn().mockResolvedValue(undefined)
    renderScreen({
      lines: [makeBudgetLine({ id: 'l1', name: 'Gym', allowance_member_id: 'm1' })],
      countedSpendIds: new Set(['l1']),
      onRetire,
    })
    expect(screen.queryByRole('button', { name: /delete/i })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Stop budgeting for Gym' }))
    expect(screen.queryByRole('combobox', { name: 'New default item' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Stop budgeting' }))
    await waitFor(() =>
      expect(onRetire).toHaveBeenCalledWith('l1', { retireOn: TODAY, newDefaultLineId: null }),
    )
  })

  it('lists an item not yet started without counting it as drawn', () => {
    renderScreen({
      lines: [
        makeBudgetLine({
          id: 'l1',
          name: 'Gym',
          allowance_member_id: 'm1',
          starts_on: '2026-07-01',
        }),
      ],
    })
    expect(screen.getByText('Starts 1 July 2026')).toBeInTheDocument()
    expect(screen.getByRole('progressbar', { name: 'Ada’s allowance drawn' })).toHaveAttribute(
      'aria-valuenow',
      '0',
    )
  })

  it('changes an item from a date', async () => {
    const user = userEvent.setup()
    const onChangeFrom = vi.fn().mockResolvedValue(undefined)
    const { onUpdate } = renderScreen({
      lines: [
        makeBudgetLine({
          id: 'l1',
          name: 'Gym',
          line_group: 'discretionary',
          amount_cents: 10_00,
          allowance_member_id: 'm1',
        }),
      ],
      onChangeFrom,
    })
    await user.click(screen.getByRole('button', { name: /edit/i }))
    await user.click(screen.getByRole('switch', { name: /change from a date/i }))
    await user.click(screen.getByRole('button', { name: 'Save from that day' }))

    await waitFor(() =>
      expect(onChangeFrom).toHaveBeenCalledWith(
        'l1',
        TODAY,
        expect.objectContaining({ name: 'Gym', allowance_member_id: 'm1' }),
      ),
    )
    expect(onUpdate).not.toHaveBeenCalled()
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Save from that day' })).toBeNull(),
    )
  })

  it('shows the plan in the period picked, the drawn share unchanged', async () => {
    const user = userEvent.setup()
    renderScreen({
      lines: [
        makeBudgetLine({ id: 'l1', name: 'Gym', allowance_member_id: 'm1', amount_cents: 60_00 }),
      ],
    })
    const drawn = () => screen.getByRole('progressbar').getAttribute('aria-valuenow')
    expect(drawn()).toBe('30')
    await user.click(screen.getByRole('radio', { name: 'Month' }))
    expect(screen.getByText(/\$433\.33 \/ mo/)).toBeInTheDocument()
    expect(screen.getByText('Drawn $130.00 / mo · Left $303.33 / mo')).toBeInTheDocument()
    expect(screen.getByLabelText('Items monthly subtotal')).toHaveTextContent('$130.00 / mo')
    expect(drawn()).toBe('30')
  })
})
