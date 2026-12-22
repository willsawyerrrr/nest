import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeMember } from '../test/fixtures'
import { render, screen, within } from '../test/render'
import { RetirementProjection } from './RetirementProjection'

const bornOn = (date_of_birth: string | null) =>
  makeMember({ id: 'm1', name: 'Will', user_id: 'u1', date_of_birth })

const entry = {
  member: bornOn('1991-12-01'),
  currentBalanceCents: 100_000_00,
  netAnnualContributionCents: 20_000_00,
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-01T00:00:00Z'))
})
afterEach(() => {
  vi.useRealTimers()
  localStorage.clear()
})

describe('RetirementProjection', () => {
  it('points to the member profile when no date of birth is recorded', () => {
    render(
      <RetirementProjection entries={[{ ...entry, member: bornOn(null) }]} preservationAge={60} />,
    )
    expect(
      screen.getByText(/add will.s date of birth in members & tax profiles/i),
    ).toBeInTheDocument()
    expect(screen.queryByText(/projected at retirement/i)).not.toBeInTheDocument()
  })

  it('defaults the retirement age to the preservation age', () => {
    render(<RetirementProjection entries={[entry]} preservationAge={67} />)
    expect(screen.getByLabelText(/retirement age/i)).toHaveValue('67')
  })

  it("projects the balance from the member's date of birth", () => {
    render(<RetirementProjection entries={[entry]} preservationAge={60} />)

    expect(screen.queryByLabelText(/current age/i)).not.toBeInTheDocument()
    expect(screen.getByText('25')).toBeInTheDocument() // years to retirement
    expect(screen.getByText(/projected at retirement/i)).toBeInTheDocument()
  })

  it("takes the age on the household's local day", () => {
    // 1 December in Sydney, still 30 November in UTC.
    vi.setSystemTime(new Date('2026-11-30T14:00:00Z'))
    render(<RetirementProjection entries={[entry]} preservationAge={60} />)
    expect(screen.getByText('25')).toBeInTheDocument()
  })

  it('persists edited assumptions', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<RetirementProjection entries={[entry]} preservationAge={60} />)

    const returnInput = screen.getByLabelText(/expected return/i)
    await user.clear(returnInput)
    await user.type(returnInput, '9')

    unmount()
    render(<RetirementProjection entries={[entry]} preservationAge={60} />)
    expect(screen.getByLabelText(/expected return/i)).toHaveValue('9%')
  })

  it('persists every edited assumption', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<RetirementProjection entries={[entry]} preservationAge={60} />)

    const retirementAge = screen.getByLabelText(/retirement age/i)
    await user.clear(retirementAge)
    await user.type(retirementAge, '65')

    const inflation = screen.getByLabelText(/inflation/i)
    await user.clear(inflation)
    await user.type(inflation, '3')

    const growth = screen.getByLabelText(/contribution growth/i)
    await user.clear(growth)
    await user.type(growth, '4')

    unmount()
    render(<RetirementProjection entries={[entry]} preservationAge={60} />)
    expect(screen.getByLabelText(/retirement age/i)).toHaveValue('65')
    expect(screen.getByLabelText(/inflation/i)).toHaveValue('3%')
    expect(screen.getByLabelText(/contribution growth/i)).toHaveValue('4%')
  })

  it('projects a nil balance without dividing by zero when there is nothing to grow', () => {
    const emptyEntry = { ...entry, currentBalanceCents: 0, netAnnualContributionCents: 0 }
    render(<RetirementProjection entries={[emptyEntry]} preservationAge={60} />)

    // Nominal and today's-dollars both project to $0.00; the growth bar stays empty.
    expect(screen.getAllByText('$0.00').length).toBeGreaterThan(0)
  })

  it('shows both real and nominal projected balances', () => {
    render(
      <RetirementProjection
        entries={[{ ...entry, member: bornOn('1967-12-01') }]}
        preservationAge={60}
      />,
    )

    // One year of growth keeps the figures close but distinct (real < nominal).
    const nominal = screen.getByText('Nominal').closest('div')!
    expect(within(nominal).getByText(/\$/)).toBeInTheDocument()
    expect(screen.getByText(/today.s dollars/i)).toBeInTheDocument()
  })
})
