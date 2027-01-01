import { describe, expect, it, vi } from 'vitest'
import { makeAccount, makeMember } from '../test/fixtures'
import { fireEvent, render, screen, setWideViewport, waitFor, within } from '../test/render'
import { AccountsScreen } from './AccountsScreen'

const members = [makeMember({ id: 'm1', name: 'Alex' })]

const accounts = [
  makeAccount({
    id: 'sp',
    name: "💳 Alex's Spending",
    type: 'transaction',
    owner_member_id: 'm1',
    balance_cents: 250_00,
  }),
  makeAccount({ id: 'sv', name: '🏖️ Holiday', type: 'savings', balance_cents: 1_000_00 }),
  makeAccount({
    id: 'old',
    name: 'Old saver',
    type: 'savings',
    balance_cents: 0,
    deleted_from_source_at: '2026-10-01T00:00:00Z',
    exclude_from_net_worth: true,
  }),
  makeAccount({
    id: 'hl',
    name: 'Home loan',
    type: 'home_loan',
    source: 'openfeed',
    institution_name: 'CommBank',
    balance_cents: -400_000_00,
  }),
]

describe('AccountsScreen', () => {
  it('groups accounts by type with each group total', () => {
    render(
      <AccountsScreen
        accounts={accounts}
        members={members}
        currentMemberId="m1"
        onRename={vi.fn()}
      />,
    )

    const sections = screen
      .getAllByRole('region')
      .map((section) => section.getAttribute('aria-label'))
    expect(sections).toEqual(['Spending', 'Savings', 'Home loan'])
    expect(
      within(screen.getByRole('region', { name: 'Savings' })).getAllByText('$1,000.00'),
    ).toHaveLength(2)
  })

  it('shows each account with its owner, source and status badges on mobile cards', () => {
    render(
      <AccountsScreen
        accounts={accounts}
        members={members}
        currentMemberId="m1"
        onRename={vi.fn()}
      />,
    )

    expect(screen.getAllByTestId('account-card')).toHaveLength(4)
    expect(screen.getByText("Alex's Spending")).toBeInTheDocument()
    expect(screen.getByText('Alex · Up')).toBeInTheDocument()
    expect(screen.getByText('Joint · CommBank')).toBeInTheDocument()
    expect(screen.getByText('Deleted at source')).toBeInTheDocument()
    expect(screen.getByText('Not in net worth')).toBeInTheDocument()
  })

  it('renders dense rows on a wide viewport', () => {
    setWideViewport()
    render(
      <AccountsScreen
        accounts={accounts}
        members={members}
        currentMemberId="m1"
        onRename={vi.fn()}
      />,
    )

    expect(screen.getAllByTestId('account-row')).toHaveLength(4)
    const row = screen.getAllByTestId('account-row')[0]!
    expect(within(row).getByText('Alex')).toBeInTheDocument()
    expect(within(row).getByText('Up')).toBeInTheDocument()
    expect(within(row).getByText('$250.00')).toBeInTheDocument()
  })

  it('tints negative balances only', () => {
    render(
      <AccountsScreen
        accounts={accounts}
        members={members}
        currentMemberId="m1"
        onRename={vi.fn()}
      />,
    )

    const loan = within(screen.getByRole('region', { name: 'Home loan' }))
    expect(loan.getAllByText('-$400,000.00')[0]).toHaveStyle({
      color: expect.stringContaining('negative') as string,
    })
    expect(screen.getAllByText('$250.00')[0]?.getAttribute('style')).not.toContain('positive')
  })

  it('says so when there are no accounts', () => {
    render(
      <AccountsScreen accounts={[]} members={members} currentMemberId="m1" onRename={vi.fn()} />,
    )
    expect(screen.getByText(/No accounts yet/)).toBeInTheDocument()
  })
})

describe('renaming an account', () => {
  const mine = makeAccount({
    id: 'mine',
    name: 'Bills',
    source: 'openfeed',
    source_name: 'CommBank Everyday Offset 1234',
    owner_member_id: 'm1',
  })

  function open(onRename = vi.fn<(id: string, name: string) => Promise<void>>()) {
    onRename.mockResolvedValue()
    render(
      <AccountsScreen
        accounts={[mine]}
        members={members}
        currentMemberId="m1"
        onRename={onRename}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Rename Bills' }))
    return { onRename, field: screen.getByRole('textbox', { name: 'Name' }) }
  }

  it('offers it only for the member’s own openfeed accounts', () => {
    const others = [
      { ...mine, id: 'theirs', name: 'Theirs', owner_member_id: 'm2' },
      { ...mine, id: 'up', name: 'Up saver', source: 'up' as const, source_name: null },
    ]
    render(
      <AccountsScreen
        accounts={[mine, ...others]}
        members={members}
        currentMemberId="m1"
        onRename={vi.fn()}
      />,
    )
    expect(screen.getAllByRole('button', { name: /^Rename/ })).toHaveLength(1)
  })

  it('saves the trimmed name and closes', async () => {
    const { onRename, field } = open()
    expect(field).toHaveValue('Bills')
    fireEvent.change(field, { target: { value: '  Holiday ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(field).not.toBeInTheDocument())
    expect(onRename).toHaveBeenCalledWith('mine', 'Holiday')
  })

  it('closes without saving on Cancel', () => {
    const { onRename, field } = open()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(field).not.toBeInTheDocument()
    expect(onRename).not.toHaveBeenCalled()
  })

  it('restores the bank’s name when left blank', async () => {
    const { onRename, field } = open()
    fireEvent.change(field, { target: { value: ' ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(onRename).toHaveBeenCalledWith('mine', 'CommBank Everyday Offset 1234'),
    )
  })

  it('refuses a name that is too long', () => {
    const { field } = open()
    fireEvent.change(field, { target: { value: 'x'.repeat(61) } })
    expect(screen.getByText('Use up to 60 characters.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  })

  it('keeps the form open when the save fails', async () => {
    const { onRename, field } = open()
    onRename.mockRejectedValue(new Error('offline'))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText(/Could not rename this account/)).toBeInTheDocument()
    expect(field).toBeInTheDocument()
  })
})
