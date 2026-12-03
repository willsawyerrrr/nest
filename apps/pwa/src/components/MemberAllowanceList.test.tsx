import { MemoryRouter } from 'react-router-dom'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { makeBudgetLine, makeMemberAllowance } from '../test/fixtures'
import { render, screen, waitFor } from '../test/render'
import { MemberAllowanceList } from './MemberAllowanceList'

const members = [
  { id: 'm1', name: 'Ada' },
  { id: 'm2', name: 'Bob' },
]

function renderList(overrides: Partial<Parameters<typeof MemberAllowanceList>[0]> = {}) {
  const props = {
    members,
    allowances: [makeMemberAllowance()],
    currentMemberId: 'm1',
    lines: [],
    onUpdate: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  }
  render(
    <MemoryRouter>
      <MemberAllowanceList {...props} />
    </MemoryRouter>,
  )
  return props
}

describe('MemberAllowanceList', () => {
  it('lists each member’s allowance with no way to delete it', () => {
    renderList({
      allowances: [makeMemberAllowance(), makeMemberAllowance({ id: 'al2', member_id: 'm2' })],
    })
    expect(screen.getByText('Ada’s allowance')).toBeInTheDocument()
    expect(screen.getByText('Bob’s allowance')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
    expect(screen.queryByRole('button', { name: /set .*allowance/i })).toBeNull()
  })

  it('links only the signed-in member’s allowance through to its items', () => {
    renderList({
      allowances: [makeMemberAllowance(), makeMemberAllowance({ id: 'al2', member_id: 'm2' })],
    })
    const links = screen.getAllByRole('link', { name: 'Open allowance items' })
    expect(links).toHaveLength(1)
    expect(links[0]).toHaveAttribute('href', '/allowance')
  })

  it('offers rules for the signed-in member’s allowance only', async () => {
    const onRules = vi.fn()
    renderList({
      allowances: [makeMemberAllowance(), makeMemberAllowance({ id: 'al2', member_id: 'm2' })],
      onRules,
    })
    expect(screen.queryByRole('button', { name: 'Rules for Bob’s allowance' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Rules for Ada’s allowance' }))
    expect(onRules).toHaveBeenCalledWith('m1', 'Ada’s allowance')
  })

  it('shows nothing for a member whose allowance has not loaded', () => {
    renderList({ allowances: [] })
    expect(screen.queryByText(/allowance$/i)).toBeNull()
  })

  it('shows an unset allowance as an empty bar', () => {
    render(
      <MemoryRouter>
        <MemberAllowanceList
          members={members}
          allowances={[makeMemberAllowance({ amount_cents: 0 })]}
          currentMemberId="m1"
          lines={[]}
          onUpdate={vi.fn()}
        />
      </MemoryRouter>,
    )
    expect(screen.getByRole('progressbar', { name: 'Ada’s allowance drawn' })).toHaveAttribute(
      'aria-valuenow',
      '0',
    )
  })

  it('shows what is drawn and what is left', () => {
    renderList({
      allowances: [makeMemberAllowance()],
      lines: [
        makeBudgetLine({
          line_group: 'discretionary',
          amount_cents: 60_00,
          allowance_member_id: 'm1',
        }),
        makeBudgetLine({ line_group: 'discretionary', amount_cents: 999_00 }),
      ],
    })

    expect(screen.getByText('Ada’s allowance')).toBeInTheDocument()
    expect(screen.getByText(/drawn \$60\.00 \/ fn/i)).toBeInTheDocument()
    expect(screen.getByText('Left')).toBeInTheDocument()
    expect(screen.getByText('$140.00')).toBeInTheDocument()
  })

  it('shows a co-member’s allowance as its amount and cadence only', () => {
    renderList({
      currentMemberId: 'm2',
      allowances: [makeMemberAllowance()],
    })

    expect(screen.getByText('Ada’s allowance')).toBeInTheDocument()
    expect(screen.getAllByText('$200.00').length).toBeGreaterThan(0)
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(screen.queryByText(/^drawn /i)).toBeNull()
    expect(screen.queryByText('Left')).toBeNull()
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument()
  })

  it('shows a co-member’s allowance like a budget item, with its funding account and fortnightly amount', () => {
    renderList({
      currentMemberId: 'm2',
      accounts: [{ id: 'acc1', name: 'Everyday' }],
      allowances: [makeMemberAllowance({ destination_account_id: 'acc1' })],
    })

    expect(screen.getByText('Everyday')).toBeInTheDocument()
    expect(screen.getAllByText(/\/ fn/i).length).toBeGreaterThan(0)
  })

  it('opens a co-member’s allowance for editing from its budget item', async () => {
    const user = userEvent.setup()
    renderList({ currentMemberId: 'm2' })

    await user.click(screen.getByRole('button', { name: 'Edit' }))
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeInTheDocument()
  })

  it('edits an allowance in place', async () => {
    const user = userEvent.setup()
    const { onUpdate } = renderList({ allowances: [makeMemberAllowance()] })

    await user.click(screen.getByRole('button', { name: 'Edit' }))
    const amount = screen.getByLabelText(/ada’s allowance/i)
    await user.clear(amount)
    await user.type(amount, '250')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() =>
      expect(onUpdate).toHaveBeenCalledWith(
        'al1',
        expect.objectContaining({ amount_cents: 250_00 }),
      ),
    )
  })

  it('cancels an open form', async () => {
    const user = userEvent.setup()
    renderList()

    await user.click(screen.getByRole('button', { name: 'Edit' }))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument()
  })
})
