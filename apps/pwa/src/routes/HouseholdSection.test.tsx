import type { Session } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import type { Household } from '../hooks/useHousehold'
import { makePayCycle } from '../test/fixtures'
import { fireEvent, render, screen, within } from '../test/render'
import { HouseholdSection } from './HouseholdSection'

const hooks = vi.hoisted(() => ({
  signOut: vi.fn(),
  members: [{ id: 'm1' }, { id: 'm2' }] as unknown[] | null,
}))
vi.mock('../lib/nativeAuthBridge', () => ({ signOut: hooks.signOut }))
vi.mock('../hooks/usePayCycle', () => ({ usePayCycle: () => makePayCycle() }))
vi.mock('../hooks/useMembers', () => ({ useMembers: () => ({ members: hooks.members }) }))

const household = {
  id: 'h1',
  name: 'The Sawyers',
  invite_code: 'abcd1234',
  invite_code_expires_at: new Date(Date.now() + 5 * 86_400_000).toISOString(),
} as unknown as Household

function renderSection(overrides: Partial<Parameters<typeof HouseholdSection>[0]> = {}) {
  const session = { user: { id: 'u1', email: 'will@example.com' } } as unknown as Session
  return render(
    <HouseholdSection
      household={household}
      session={session}
      onCreateInviteCode={vi.fn()}
      onRevokeInviteCode={vi.fn()}
      onLeaveHousehold={vi.fn()}
      onRenameHousehold={vi.fn()}
      {...overrides}
    />,
  )
}

describe('HouseholdSection', () => {
  it('renders the household name and signed-in email', () => {
    renderSection()

    expect(screen.getByRole('heading', { name: 'The Sawyers' })).toBeInTheDocument()
    expect(screen.getByText(/will@example\.com/)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Pay cycle' })).toBeInTheDocument()
  })

  it('defaults the email to an empty string when absent', () => {
    const session = { user: { id: 'u1' } } as unknown as Session
    renderSection({ session })

    expect(screen.getByText(/Signed in as/)).toBeInTheDocument()
  })

  it('signs out through the auth bridge', () => {
    renderSection()

    screen.getByRole('button', { name: /sign out/i }).click()

    expect(hooks.signOut).toHaveBeenCalledOnce()
  })

  it('wires the invite code and callbacks through to the screen', () => {
    const onCreateInviteCode = vi.fn()
    const onRevokeInviteCode = vi.fn()
    renderSection({ onCreateInviteCode, onRevokeInviteCode })

    expect(screen.getByText('abcd1234')).toBeInTheDocument()

    screen.getByRole('button', { name: /regenerate/i }).click()
    expect(onCreateInviteCode).toHaveBeenCalledOnce()

    screen.getByRole('button', { name: /revoke/i }).click()
    expect(onRevokeInviteCode).toHaveBeenCalledOnce()
  })

  it('offers to leave while the household has another member', () => {
    hooks.members = [{ id: 'm1' }, { id: 'm2' }]
    renderSection()

    expect(screen.getByRole('button', { name: 'Leave household' })).toBeInTheDocument()
  })

  it('offers no leave to the only member, or before members load', () => {
    hooks.members = [{ id: 'm1' }]
    const { unmount } = renderSection()
    expect(screen.queryByRole('button', { name: 'Leave household' })).not.toBeInTheDocument()
    unmount()

    hooks.members = null
    renderSection()
    expect(screen.queryByRole('button', { name: 'Leave household' })).not.toBeInTheDocument()
  })

  it('renames the household it shows', async () => {
    const onRenameHousehold = vi.fn(() => Promise.resolve())
    renderSection({ onRenameHousehold })

    fireEvent.click(screen.getByRole('button', { name: 'Rename household' }))
    const dialog = await screen.findByRole('dialog', { name: 'Rename household' })
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Household name' }), {
      target: { value: 'The Burrow' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    expect(onRenameHousehold).toHaveBeenCalledWith('h1', 'The Burrow')
  })
})
