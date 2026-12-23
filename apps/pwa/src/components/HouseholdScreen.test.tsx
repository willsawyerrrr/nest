import { describe, expect, it, vi } from 'vitest'
import { makePayCycle } from '../test/fixtures'
import { fireEvent, render, screen, waitFor, within } from '../test/render'
import { HouseholdScreen } from './HouseholdScreen'

function renderHousehold(overrides: Partial<Parameters<typeof HouseholdScreen>[0]> = {}) {
  return render(
    <HouseholdScreen
      householdName="The Sawyers"
      email="will@example.com"
      onSignOut={vi.fn()}
      payCycle={makePayCycle()}
      inviteCode={null}
      inviteCodeExpiresAt={null}
      onCreateInviteCode={vi.fn()}
      onRevokeInviteCode={vi.fn()}
      canLeave={false}
      onLeave={vi.fn()}
      onRenameHousehold={vi.fn()}
      {...overrides}
    />,
  )
}

const activeCode = {
  inviteCode: 'abcd1234',
  inviteCodeExpiresAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
}

describe('HouseholdScreen', () => {
  it('renders the page title, household name, and signed-in email', () => {
    renderHousehold()

    expect(screen.getByRole('heading', { name: 'Household' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'The Sawyers' })).toBeInTheDocument()
    expect(screen.getByText(/will@example\.com/)).toBeInTheDocument()
  })

  it('invokes onSignOut when the button is clicked', () => {
    const onSignOut = vi.fn()
    renderHousehold({ onSignOut })

    fireEvent.click(screen.getByRole('button', { name: /sign out/i }))

    expect(onSignOut).toHaveBeenCalledOnce()
  })

  it('offers to create a code and shows none when there is no active code', () => {
    renderHousehold()

    expect(screen.getByRole('button', { name: /create invite code/i })).toBeInTheDocument()
    expect(screen.queryByText('abcd1234')).not.toBeInTheDocument()
    expect(screen.queryByText(/Invite code:/)).not.toBeInTheDocument()
  })

  it('treats an expired code as no active code', () => {
    renderHousehold({
      inviteCode: 'abcd1234',
      inviteCodeExpiresAt: new Date(Date.now() - 86_400_000).toISOString(),
    })

    expect(screen.getByRole('button', { name: /create invite code/i })).toBeInTheDocument()
    expect(screen.queryByText('abcd1234')).not.toBeInTheDocument()
  })

  it('invokes onCreateInviteCode from the create button', () => {
    const onCreateInviteCode = vi.fn()
    renderHousehold({ onCreateInviteCode })

    fireEvent.click(screen.getByRole('button', { name: /create invite code/i }))

    expect(onCreateInviteCode).toHaveBeenCalledOnce()
  })

  it('shows an active code with copy, expiry, regenerate, and revoke', () => {
    renderHousehold(activeCode)

    expect(screen.getByText('abcd1234')).toBeInTheDocument()
    const card = screen.getByText('abcd1234').closest('.mantine-Card-root') as HTMLElement
    expect(within(card).getByRole('button', { name: /copy/i })).toBeInTheDocument()
    expect(within(card).getByRole('button', { name: /regenerate/i })).toBeInTheDocument()
    expect(within(card).getByRole('button', { name: /revoke/i })).toBeInTheDocument()
    expect(screen.getByText(/Expires in \d+ days/)).toBeInTheDocument()
    expect(screen.getByText(/Share this code with others/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /create invite code/i })).not.toBeInTheDocument()
  })

  it('describes a code lapsing within a day', () => {
    renderHousehold({
      inviteCode: 'abcd1234',
      inviteCodeExpiresAt: new Date(Date.now() + 3 * 3_600_000).toISOString(),
    })

    expect(screen.getByText(/Expires within a day/)).toBeInTheDocument()
  })

  it('invokes onCreateInviteCode from the regenerate button', () => {
    const onCreateInviteCode = vi.fn()
    renderHousehold({ ...activeCode, onCreateInviteCode })

    fireEvent.click(screen.getByRole('button', { name: /regenerate/i }))

    expect(onCreateInviteCode).toHaveBeenCalledOnce()
  })

  it('invokes onRevokeInviteCode from the revoke button', () => {
    const onRevokeInviteCode = vi.fn()
    renderHousehold({ ...activeCode, onRevokeInviteCode })

    fireEvent.click(screen.getByRole('button', { name: /revoke/i }))

    expect(onRevokeInviteCode).toHaveBeenCalledOnce()
  })

  it('offers no leave action to the household’s only member', () => {
    renderHousehold()

    expect(screen.queryByRole('button', { name: /leave household/i })).not.toBeInTheDocument()
  })

  it('confirms what moves and what stays before leaving', async () => {
    const onLeave = vi.fn(() => Promise.resolve())
    renderHousehold({ canLeave: true, onLeave })

    expect(
      screen.getByText('Leave The Sawyers and take your own money with you into a new household.'),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Leave household' }))

    const dialog = await screen.findByRole('dialog', { name: 'Leave household?' })
    expect(within(dialog).getByText(/Your income, payslips, tax and super/)).toBeInTheDocument()
    expect(within(dialog).getByText(/stay with The Sawyers\./)).toBeInTheDocument()
    expect(
      within(dialog).getByText(/Joint income is split by each person’s share\./),
    ).toBeInTheDocument()
    expect(onLeave).not.toHaveBeenCalled()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Leave' }))

    expect(onLeave).toHaveBeenCalledOnce()
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Leave household?' })).not.toBeInTheDocument(),
    )
  })

  it('stays put when the leave is cancelled', async () => {
    const onLeave = vi.fn(() => Promise.resolve())
    renderHousehold({ canLeave: true, onLeave })

    fireEvent.click(screen.getByRole('button', { name: 'Leave household' }))
    const dialog = await screen.findByRole('dialog', { name: 'Leave household?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))

    expect(onLeave).not.toHaveBeenCalled()
  })

  it('reports a failed leave until dismissed', async () => {
    const onLeave = vi.fn(() => Promise.reject(new Error('leave_failed')))
    renderHousehold({ canLeave: true, onLeave })

    fireEvent.click(screen.getByRole('button', { name: 'Leave household' }))
    const dialog = await screen.findByRole('dialog', { name: 'Leave household?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Leave' }))

    expect(await screen.findByText('Couldn’t leave the household')).toBeInTheDocument()
    expect(screen.getByText('Something went wrong. Please try again.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText('Couldn’t leave the household')).not.toBeInTheDocument()
  })

  it('renames the household from a dialog seeded with the current name', async () => {
    const onRenameHousehold = vi.fn(() => Promise.resolve())
    renderHousehold({ onRenameHousehold })

    fireEvent.click(screen.getByRole('button', { name: 'Rename household' }))
    const dialog = await screen.findByRole('dialog', { name: 'Rename household' })
    expect(within(dialog).getByText(/Every member sees the new name/)).toBeInTheDocument()
    const input = within(dialog).getByRole('textbox', { name: 'Household name' })
    expect(input).toHaveValue('The Sawyers')

    fireEvent.change(input, { target: { value: '  The Burrow  ' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    expect(onRenameHousehold).toHaveBeenCalledWith('  The Burrow  ')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('disables Save for a blank name', async () => {
    renderHousehold()

    fireEvent.click(screen.getByRole('button', { name: 'Rename household' }))
    const dialog = await screen.findByRole('dialog', { name: 'Rename household' })
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Household name' }), {
      target: { value: '   ' },
    })

    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled()
  })

  it('ignores Enter on a blank name', async () => {
    const onRenameHousehold = vi.fn(() => Promise.resolve())
    renderHousehold({ onRenameHousehold })

    fireEvent.click(screen.getByRole('button', { name: 'Rename household' }))
    const dialog = await screen.findByRole('dialog', { name: 'Rename household' })
    const input = within(dialog).getByRole('textbox', { name: 'Household name' })
    fireEvent.change(input, { target: { value: '   ' } })
    fireEvent.submit(input)

    expect(onRenameHousehold).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Rename household' })).toBeInTheDocument()
  })

  it('keeps the dialog open with an error when the rename fails', async () => {
    const onRenameHousehold = vi.fn(() => Promise.reject(new Error('nope')))
    renderHousehold({ onRenameHousehold })

    fireEvent.click(screen.getByRole('button', { name: 'Rename household' }))
    const dialog = await screen.findByRole('dialog', { name: 'Rename household' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      "Couldn't rename the household",
    )
  })
})
