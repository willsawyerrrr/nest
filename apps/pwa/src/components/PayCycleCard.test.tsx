import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { makePayCycle } from '../test/fixtures'
import { render, screen, waitFor, within } from '../test/render'
import { PayCycleCard } from './PayCycleCard'
import { PayCycleOffer } from './PayCycleModal'

const COMING = {
  valid_from: '2026-12-15',
  cadence: 'monthly',
  payday_anchor: '2026-12-15',
} as const
const SAVE_ERROR = 'Your pay cycle couldn’t be changed. Please try again.'

async function openChange(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Change pay cycle' }))
  return within(await screen.findByRole('dialog', { name: 'Change pay cycle' }))
}

describe('PayCycleCard', () => {
  it('shows the cycle, and nothing of it to change until it loads', () => {
    const { unmount } = render(<PayCycleCard payCycle={makePayCycle({ loaded: false })} />)
    expect(screen.queryByText('Fortnightly')).toBeNull()
    expect(screen.getByRole('button', { name: 'Change pay cycle' })).toBeDisabled()
    unmount()
    render(<PayCycleCard payCycle={makePayCycle()} />)
    expect(screen.getByText('Fortnightly')).toBeInTheDocument()
    expect(screen.getByText('No payday set')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Cancel this change' })).toBeNull()
  })

  it('cancels a coming change, reporting a failure until dismissed', async () => {
    const user = userEvent.setup()
    const cancelPending = vi.fn(() => Promise.reject(new Error('down')))
    render(<PayCycleCard payCycle={makePayCycle({ pending: COMING, cancelPending })} />)
    expect(screen.getByText('Changes to monthly on 15 Dec 2026')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel this change' }))
    expect(await screen.findByText('Couldn’t cancel the change')).toBeInTheDocument()
    expect(screen.getByText(SAVE_ERROR)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText('Couldn’t cancel the change')).toBeNull()
  })

  it('changes the cadence from the next payday', async () => {
    const user = userEvent.setup()
    const payCycle = makePayCycle({ nextPayday: '2026-11-26' })
    render(<PayCycleCard payCycle={payCycle} />)
    const dialog = await openChange(user)
    expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled()
    await user.click(dialog.getByRole('radio', { name: 'Weekly' }))
    expect(dialog.getByText('Starts on 26 Nov 2026')).toBeInTheDocument()
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    expect(payCycle.change).toHaveBeenCalledWith('weekly', '2026-11-26')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('needs a payday, opens on the cycle to come and keeps a failed change open', async () => {
    const user = userEvent.setup()
    const change = vi.fn(() => Promise.reject(new Error('down')))
    render(<PayCycleCard payCycle={makePayCycle({ pending: COMING, change })} />)
    const dialog = await openChange(user)
    expect(dialog.getByRole('radio', { name: 'Monthly' })).toBeChecked()
    await user.click(dialog.getByRole('radio', { name: 'Weekly' }))
    expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled()
    await user.type(dialog.getByRole('textbox', { name: 'Payday' }), '19 Nov 2026')
    await user.tab()
    expect(dialog.getByText('Starts today')).toBeInTheDocument()
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    expect(change).toHaveBeenCalledWith('weekly', '2026-11-19')
    expect(await dialog.findByRole('alert')).toHaveTextContent(SAVE_ERROR)
    await user.click(dialog.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})

describe('PayCycleOffer', () => {
  const offer = {
    inflowName: 'New job',
    cadence: 'monthly',
    current: 'fortnightly',
    firstPayday: '2026-12-15',
  } as const

  it('shows nothing without an offer', () => {
    render(<PayCycleOffer payCycle={makePayCycle()} />)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('switches from the inflow’s first payday', async () => {
    const user = userEvent.setup()
    const payCycle = makePayCycle({ offer })
    render(<PayCycleOffer payCycle={payCycle} />)
    const dialog = within(
      await screen.findByRole('dialog', { name: 'Switch to a monthly pay cycle?' }),
    )
    expect(dialog.getByText(/^New job is saved\./)).toBeInTheDocument()
    expect(dialog.queryByRole('radio')).toBeNull()
    expect(dialog.getByText('Starts on 15 Dec 2026')).toBeInTheDocument()
    await user.click(dialog.getByRole('button', { name: 'Switch to monthly' }))
    expect(payCycle.change).toHaveBeenCalledWith('monthly', '2026-12-15')
    expect(payCycle.dismissOffer).toHaveBeenCalled()
  })

  it('asks for an unknown payday, and declining changes nothing', async () => {
    const user = userEvent.setup()
    const payCycle = makePayCycle({ offer: { ...offer, firstPayday: null } })
    render(<PayCycleOffer payCycle={payCycle} />)
    expect(await screen.findByRole('button', { name: 'Switch to monthly' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Stay fortnightly' }))
    expect(payCycle.dismissOffer).toHaveBeenCalled()
    expect(payCycle.change).not.toHaveBeenCalled()
  })
})
