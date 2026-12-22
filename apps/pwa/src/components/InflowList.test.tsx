import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { Inflow } from '../hooks/useInflows'
import { formatIsoDate, todayIso } from '../lib/dates'
import { makeInflow, makeMember, makeOneOffInflow } from '../test/fixtures'
import { render, screen, setWideViewport, waitFor, within } from '../test/render'
import { InflowList } from './InflowList'

const members = [makeMember({ id: 'm1', name: 'Will', user_id: 'u1' })]

const salary = makeInflow()

const wage = makeInflow({
  id: 'i2',
  name: 'Shifts',
  type: 'wage',
  schedule: 'weekly',
  amount_cents: null,
  hourly_rate_cents: 4500,
  hours_per_period: 38,
})

const reimbursement = makeInflow({
  id: 'i3',
  member_id: null,
  name: 'Travel',
  taxable: false,
  type: 'reimbursement',
  schedule: 'monthly',
  amount_cents: 80_00,
})

const everyNWeeks = makeInflow({
  id: 'i4',
  name: 'Side gig',
  type: 'other',
  schedule: 'every_n_weeks',
  interval_count: 4,
  amount_cents: 200_00,
})

const datedSalary = makeInflow({
  id: 'i5',
  name: 'Old salary',
  starts_on: '2026-07-01',
  ends_on: '2099-09-14',
})

function renderList(inflows: Inflow[]) {
  const onCreate = vi.fn().mockResolvedValue(undefined)
  const onUpdate = vi.fn().mockResolvedValue(undefined)
  const onDelete = vi.fn()
  render(
    <InflowList
      inflows={inflows}
      members={members}
      onCreate={onCreate}
      onUpdate={onUpdate}
      onDelete={onDelete}
    />,
  )
  return { onCreate, onUpdate, onDelete }
}

describe('InflowList', () => {
  it('shows an empty message and an add button when there are no inflows', () => {
    renderList([])
    expect(screen.getByText(/no inflows yet/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /add inflow/i })).toBeInTheDocument()
  })

  it('marks only non-taxable inflows, taxable being the default', () => {
    renderList([salary, wage, reimbursement])

    // The entered amount shows per inflow, with a wage as its rate × hours.
    expect(screen.getAllByText('$5,000.00').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('$45.00 × 38 hrs')).toBeInTheDocument()
    expect(screen.getByText('$80.00')).toBeInTheDocument()
    // Taxable is the expected default and is not labelled; only non-taxable is marked.
    expect(screen.queryByText('Taxable')).not.toBeInTheDocument()
    expect(screen.getByText('Non-taxable')).toBeInTheDocument()
    // The two taxable inflows show their member; the non-taxable one has no member tag.
    expect(screen.getAllByText('Will')).toHaveLength(2)
  })

  it('sinks inactive (ended) inflows to the bottom regardless of input order', () => {
    const active = makeInflow({ id: 'act', name: 'Current pay' })
    const ended = makeInflow({ id: 'old', name: 'Old pay', ends_on: '2000-01-01' })
    renderList([ended, active])
    const activeEl = screen.getByText('Current pay')
    const endedEl = screen.getByText('Old pay')
    // The active inflow precedes the ended one in the DOM even though it was passed last.
    expect(
      activeEl.compareDocumentPosition(endedEl) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('shows each inflow normalized to a fortnightly figure', () => {
    renderList([reimbursement])

    // Monthly $80 → annual $960 → $36.92/fn.
    expect(screen.getByText('$36.92')).toBeInTheDocument()
    expect(screen.getByText(/\/ fn/)).toBeInTheDocument()
  })

  it('captions the cycle a yearly-amount inflow’s money actually lands on', () => {
    renderList([
      makeInflow({
        id: 'i8',
        name: 'Day job',
        schedule: 'annual',
        amount_cents: 130_000_00,
        pay_schedule: 'fortnightly',
      }),
    ])

    // The badge names the period the $130,000 covers; the caption says how it arrives, so
    // the row does not read as one payment a year.
    expect(screen.getByText('Annually')).toBeInTheDocument()
    expect(screen.getByText('Paid fortnightly')).toBeInTheDocument()
  })

  it('captions an arbitrary pay cadence with its interval, beside the effective dates', () => {
    renderList([
      makeInflow({
        id: 'i9',
        name: 'On-call',
        schedule: 'annual',
        pay_schedule: 'every_n_weeks',
        pay_interval_count: 4,
        starts_on: '2026-09-15',
      }),
    ])
    expect(screen.getByText('Paid every 4 weeks · from 15 Sept 2026')).toBeInTheDocument()
  })

  it('captions pay that lands in only some periods, beside the cycle it lands on', () => {
    renderList([
      makeInflow({
        id: 'i11',
        name: 'On-call (T1)',
        schedule: 'annual',
        amount_cents: 6_600_00,
        pay_schedule: 'fortnightly',
        arrives_every_pay_period: false,
      }),
    ])

    // The $253.85 a fortnight beside it is a year's worth spread over the year, which
    // is what the plan projects — not what any one fortnight brings.
    expect(screen.getByText('Paid fortnightly · Only some pay periods')).toBeInTheDocument()
  })

  it('captions a joint inflow with its split between the two partners', () => {
    renderList([
      makeInflow({
        id: 'i-joint',
        name: 'Joint rental',
        type: 'other',
        schedule: 'annual',
        amount_cents: 24_000_00,
        is_joint: true,
        member_split_percent: 70,
      }),
    ])

    expect(screen.getByText('Joint · 70% / 30%')).toBeInTheDocument()
  })

  it('says nothing about a split for an inflow that is not joint', () => {
    renderList([makeInflow({ id: 'i-solo', type: 'other', schedule: 'annual' })])
    expect(screen.queryByText(/^Joint /)).not.toBeInTheDocument()
  })

  it('says nothing about arrival for an inflow that lands every period', () => {
    renderList([makeInflow({ id: 'i12' })])
    expect(screen.queryByText(/Only some pay periods/)).not.toBeInTheDocument()
  })

  it('says nothing about the pay cycle where the frequency badge already names it', () => {
    // The same cadence stated twice is the same fact, and the badge has said it.
    renderList([makeInflow({ id: 'i10', pay_schedule: 'fortnightly' })])
    expect(screen.queryByText(/^Paid /)).not.toBeInTheDocument()
  })

  it('captions an inflow with both effective dates as a date range', () => {
    renderList([datedSalary])
    expect(screen.getByText('1 July 2026 – 14 Sept 2099')).toBeInTheDocument()
  })

  it('captions a non-taxable inflow’s effective window the same as a taxable one', () => {
    renderList([
      makeInflow({
        id: 'i13',
        member_id: null,
        name: 'Project reimbursement',
        taxable: false,
        type: 'reimbursement',
        schedule: 'monthly',
        amount_cents: 80_00,
        starts_on: '2026-07-01',
        ends_on: '2027-06-30',
      }),
    ])
    expect(screen.getByText('1 July 2026 – 30 June 2027')).toBeInTheDocument()
  })

  it('captions an open-ended effective start as a from-date', () => {
    renderList([makeInflow({ id: 'i6', name: 'New salary', starts_on: '2026-09-15' })])
    expect(screen.getByText('from 15 Sept 2026')).toBeInTheDocument()
  })

  it('captions an open-ended effective end as an until-date', () => {
    renderList([makeInflow({ id: 'i7', name: 'Winding down', ends_on: '2099-06-30' })])
    expect(screen.getByText('until 30 June 2099')).toBeInTheDocument()
  })

  it('shows no effective-date caption for an all-year inflow', () => {
    renderList([salary])
    expect(screen.queryByText(/–|from |until /)).not.toBeInTheDocument()
  })

  it('renders the effective-date caption in the dense desktop row', () => {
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
      renderList([datedSalary])
      // The caption hangs below the main line as a sub-line within the row,
      // alongside the name, so it renders in the same row as the inflow.
      const row = screen
        .getByText('Old salary')
        .closest('[data-testid="inflow-row"]') as HTMLElement
      expect(within(row).getByText('1 July 2026 – 14 Sept 2099')).toBeInTheDocument()
    } finally {
      window.matchMedia = original
    }
  })

  it('marks an inflow whose end date has passed with an Inactive pill and no date caption', () => {
    renderList([makeInflow({ id: 'i8', name: 'Lapsed gig', ends_on: '2000-01-01' })])
    expect(screen.getByText('Inactive')).toBeInTheDocument()
    expect(screen.queryByText('until 1 Jan 2000')).not.toBeInTheDocument()
  })

  it('treats an inflow ending today as still active: its caption shows and no pill', () => {
    const today = todayIso()
    renderList([makeInflow({ id: 'i9', name: 'Last day', ends_on: today })])
    expect(screen.getByText(`until ${formatIsoDate(today)}`)).toBeInTheDocument()
    expect(screen.queryByText('Inactive')).not.toBeInTheDocument()
  })

  it('keeps a future-dated inflow active, with its caption and no Inactive pill', () => {
    renderList([datedSalary])
    expect(screen.getByText('1 July 2026 – 14 Sept 2099')).toBeInTheDocument()
    expect(screen.queryByText('Inactive')).not.toBeInTheDocument()
  })

  it('marks an ended inflow with an Inactive pill in the dense desktop row', () => {
    setWideViewport()
    renderList([makeInflow({ id: 'i10', name: 'Lapsed gig', ends_on: '2000-01-01' })])
    const row = screen.getByText('Lapsed gig').closest('[data-testid="inflow-row"]') as HTMLElement
    expect(within(row).getByText('Inactive')).toBeInTheDocument()
    expect(within(row).queryByText('until 1 Jan 2000')).not.toBeInTheDocument()
  })

  it('renders an every-N-weeks schedule as a friendly label, not the raw enum', () => {
    renderList([everyNWeeks])

    expect(screen.getByText('Every 4 weeks')).toBeInTheDocument()
    expect(screen.queryByText(/every_n_weeks/i)).not.toBeInTheDocument()
  })

  it('renders each inflow as a dense borderless row on desktop', () => {
    // From `sm` up the inflow drops the bordered card for a single table-like row.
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
      renderList([wage])

      const name = screen.getByText('Shifts')
      expect(name.closest('.mantine-Card-root')).toBeNull()
      // The dense desktop layout renders the inflow as a row, not a card.
      const row = name.closest('[data-testid="inflow-row"]') as HTMLElement
      expect(within(row).getByText('$45.00 × 38 hrs')).toBeInTheDocument()
      expect(within(row).getByText('Weekly')).toBeInTheDocument()
      expect(within(row).getByText('Will · Wage')).toBeInTheDocument()
      // Weekly $45 × 38 hrs = $1,710/wk → annual $88,920 → $3,420.00/fn.
      expect(within(row).getByText('$3,420.00')).toBeInTheDocument()
      expect(within(row).getByRole('button', { name: /edit/i })).toBeInTheDocument()
      expect(within(row).getByRole('button', { name: /delete/i })).toBeInTheDocument()
    } finally {
      window.matchMedia = original
    }
  })

  it('labels a non-taxable inflow in the desktop row subtitle', () => {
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
      renderList([reimbursement])

      const row = screen.getByText('Travel').closest('[data-testid="inflow-row"]') as HTMLElement
      expect(within(row).getByText('Non-taxable · Reimbursement')).toBeInTheDocument()
    } finally {
      window.matchMedia = original
    }
  })

  it('renders the add button after the inflow cards', () => {
    renderList([salary, wage])

    const addButton = screen.getByRole('button', { name: /add inflow/i })
    const lastCard = screen.getByText('Shifts')
    // The add affordance sits below the list, so it follows the last card in the DOM.
    expect(lastCard.compareDocumentPosition(addButton)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  })

  it('reveals an add form and creates on submit', async () => {
    const user = userEvent.setup()
    const { onCreate } = renderList([salary])

    await user.click(screen.getByRole('button', { name: /add inflow/i }))
    await user.type(screen.getByLabelText(/name/i), 'Bonus')
    await user.type(screen.getByRole('textbox', { name: /amount/i }), '250')
    await user.click(screen.getByRole('button', { name: /add inflow/i }))

    await waitFor(() =>
      expect(onCreate).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Bonus', taxable: true }),
      ),
    )
  })

  it('edits an inflow inline, in place of its card', async () => {
    const user = userEvent.setup()
    const { onUpdate } = renderList([salary])

    await user.click(screen.getByRole('button', { name: /edit/i }))
    // The display card is replaced by the inline form.
    expect(screen.queryByRole('button', { name: /^delete$/i })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /save changes/i })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /save changes/i }))
    await waitFor(() =>
      expect(onUpdate).toHaveBeenCalledWith('i1', expect.objectContaining({ name: 'Day job' })),
    )
  })

  it('cancels an inline edit and restores the card', async () => {
    const user = userEvent.setup()
    renderList([salary])

    await user.click(screen.getByRole('button', { name: /edit/i }))
    await user.click(screen.getByRole('button', { name: /cancel/i }))

    expect(screen.getByRole('button', { name: /edit/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /save changes/i })).not.toBeInTheDocument()
  })

  it('invokes the delete callback after confirming', async () => {
    const user = userEvent.setup()
    const { onDelete } = renderList([salary])

    await user.click(screen.getByRole('button', { name: /delete/i }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^delete$/i }))
    expect(onDelete).toHaveBeenCalledWith('i1')
  })

  it('keeps only one card in edit mode, leaving the others displayed', async () => {
    const user = userEvent.setup()
    renderList([salary, wage])

    const firstEdit = screen.getAllByRole('button', { name: /^edit$/i }).at(0)
    if (!firstEdit) {
      throw new Error('expected an edit button')
    }
    await user.click(firstEdit)

    expect(screen.getByRole('button', { name: /save changes/i })).toBeInTheDocument()
    // The other card stays in display mode with its own edit control.
    expect(screen.getAllByRole('button', { name: /^edit$/i })).toHaveLength(1)
    expect(screen.getByText('Shifts')).toBeInTheDocument()
  })

  it('captions a one-off with the day it lands and, for a taxable one, its treatment', () => {
    renderList([
      makeOneOffInflow({
        name: 'Redundancy',
        paid_on: '2099-09-12',
        one_off_tax_treatment: 'genuine_redundancy',
        years_of_service: 10,
      }),
    ])
    expect(screen.getByText('One-off · 12 Sept 2099 · Genuine redundancy')).toBeInTheDocument()
    expect(screen.getByText('One-off')).toBeInTheDocument()
  })

  it('leaves a non-taxable one-off’s caption at the day it lands', () => {
    renderList([
      makeOneOffInflow({
        name: 'Wedding gift',
        taxable: false,
        member_id: null,
        type: 'gift',
        paid_on: '2099-09-12',
        one_off_tax_treatment: null,
      }),
    ])
    expect(screen.getByText('One-off · 12 Sept 2099')).toBeInTheDocument()
  })

  it('states no fortnightly figure for a one-off, which has none', () => {
    renderList([makeOneOffInflow({ paid_on: '2099-09-12' })])
    expect(screen.getByText('Not fortnightly')).toBeInTheDocument()
    expect(screen.queryByText('/ fn')).not.toBeInTheDocument()
  })

  it('states no fortnightly figure for a one-off in the dense desktop row either', () => {
    setWideViewport()
    renderList([makeOneOffInflow({ paid_on: '2099-09-12' })])
    expect(
      within(screen.getByTestId('inflow-row')).getByText('Not fortnightly'),
    ).toBeInTheDocument()
  })

  it('sinks a one-off already paid, exactly as an ended inflow sinks', () => {
    renderList([makeOneOffInflow({ name: 'Old severance', paid_on: '2000-01-01' })])
    expect(screen.getByText('Inactive')).toBeInTheDocument()
    expect(screen.queryByText(/One-off · 1 Jan 2000/)).not.toBeInTheDocument()
  })

  it('shows figures in the period picked, a one-off having none', async () => {
    const user = userEvent.setup()
    renderList([reimbursement, makeOneOffInflow()])
    expect(screen.getByText('Not fortnightly')).toBeInTheDocument()
    await user.click(screen.getByRole('radio', { name: 'Month' }))
    expect(screen.getByText('/ mo')).toBeInTheDocument()
    expect(screen.getAllByText('$80.00')).toHaveLength(2)
    expect(screen.getByText('Not monthly')).toBeInTheDocument()
  })

  it('offers no switch with nothing to show', () => {
    renderList([])
    expect(screen.queryByRole('radio', { name: 'Month' })).toBeNull()
  })
})
