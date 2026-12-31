import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { OpenfeedConnection, OpenfeedResult } from '../hooks/useOpenfeedConnections'
import { makeMember } from '../test/fixtures'
import { render, screen } from '../test/render'
import { ConnectOpenfeedCard, type ConnectOpenfeedCardProps } from './ConnectOpenfeedCard'

const members = [
  makeMember({ id: 'm1', name: 'Alex', user_id: 'u1' }),
  makeMember({ id: 'm2', name: 'Sam', user_id: 'u2' }),
]

const connection = (overrides: Partial<OpenfeedConnection> = {}): OpenfeedConnection => ({
  member_id: 'm1',
  status: 'active',
  institution_names: ['ANZ', 'ING'],
  balances_unavailable: 0,
  last_synced_at: null,
  created_at: '2027-01-01T00:00:00Z',
  updated_at: '2027-01-01T00:00:00Z',
  ...overrides,
})

function renderCard(overrides: Partial<ConnectOpenfeedCardProps['openfeed']> = {}) {
  return render(
    <ConnectOpenfeedCard
      currentUserId="u1"
      members={members}
      openfeed={{
        connections: [],
        busy: false,
        result: null,
        onConnect: vi.fn(),
        onDisconnect: vi.fn(),
        onDismissResult: vi.fn(),
        ...overrides,
      }}
    />,
  )
}

describe('ConnectOpenfeedCard', () => {
  it('says what is collected and connects', async () => {
    const onConnect = vi.fn()
    renderCard({ onConnect })
    expect(screen.getByText(/name, type and balance every hour/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Connect with openfeed' }))
    expect(onConnect).toHaveBeenCalledOnce()
    expect(screen.queryByRole('button', { name: 'Disconnect openfeed' })).not.toBeInTheDocument()
  })

  it.each([
    ['active', 0, 'Connected', 'Change shared accounts', null],
    ['active', 1, 'Connected', 'Change shared accounts', '1 balance not updated'],
    ['active', 2, 'Connected', 'Change shared accounts', '2 balances not updated'],
    ['paused', 0, 'Updates paused', 'Change shared accounts', 'Bank updates are paused'],
    [
      'needs_reconnect',
      0,
      'Needs reconnecting',
      'Reconnect',
      'Your bank connection needs reconnecting',
    ],
  ])('shows a %s connection missing %i balances', (status, count, badge, action, notice) => {
    renderCard({ connections: [connection({ status, balances_unavailable: count })] })
    expect(screen.getByText('ANZ, ING')).toBeInTheDocument()
    expect(screen.getByText(badge)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: action })).toBeInTheDocument()
    if (notice) {
      expect(screen.getByRole('alert')).toHaveTextContent(notice)
    } else {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    }
  })

  it('lists a co-member’s connection without a notice or a disconnect', () => {
    renderCard({
      connections: [
        connection({ member_id: 'm2', status: 'needs_reconnect', institution_names: [] }),
        connection({ member_id: 'gone' }),
      ],
    })
    expect(screen.getByText('Sam')).toBeInTheDocument()
    expect(screen.getByText('Unknown')).toBeInTheDocument()
    expect(screen.getByText('No accounts yet')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Connect with openfeed' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Disconnect openfeed' })).not.toBeInTheDocument()
  })

  it('disconnects once confirmed', async () => {
    const user = userEvent.setup()
    const onDisconnect = vi.fn()
    renderCard({ connections: [connection()], onDisconnect })

    await user.click(screen.getByRole('button', { name: 'Disconnect openfeed' }))
    await user.click(await screen.findByRole('button', { name: /cancel/i }))
    expect(onDisconnect).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Disconnect openfeed' }))
    expect(await screen.findByText(/deletes their balances/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Disconnect' }))
    expect(onDisconnect).toHaveBeenCalledOnce()
  })

  it.each<[OpenfeedResult, RegExp]>([
    [{ status: 'connected' }, /Bank connected/],
    [{ status: 'declined' }, /nothing was collected/],
    [
      { status: 'failed', code: 'bank_connections_unavailable' },
      /unavailable right now\. Try again later/,
    ],
    [{ status: 'failed', code: 'connection_expired' }, /attempt has expired/],
    [{ status: 'failed', code: 'connection_failed' }, /wasn’t connected/],
    [{ status: 'failed', code: null }, /openfeed is unavailable/],
    [{ status: 'consent_remains' }, /remove Nest in openfeed/],
  ])('shows the outcome %o until dismissed', async (result, copy) => {
    const onDismissResult = vi.fn()
    renderCard({ result, onDismissResult })
    expect(screen.getByRole('alert')).toHaveTextContent(copy)
    if (result.status === 'consent_remains') {
      expect(screen.getByRole('link', { name: 'Open openfeed' })).toHaveAttribute(
        'href',
        'https://app.openfeed.au',
      )
    }
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(onDismissResult).toHaveBeenCalledOnce()
  })
})
