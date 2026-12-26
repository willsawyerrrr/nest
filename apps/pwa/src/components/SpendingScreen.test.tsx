import { MemoryRouter } from 'react-router-dom'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { budgetSpendPeriods, calendarMonth, periodKey } from '../lib/spend'
import { viewPeriod } from '../lib/viewPeriod'
import {
  makeActualSpend,
  makeBudgetLine,
  makeInstalmentLine,
  makeMemberAllowance,
} from '../test/fixtures'
import { act, render, screen } from '../test/render'
import { SpendingScreen } from './SpendingScreen'

const TODAY = '2026-11-20'
const RENT = makeBudgetLine({ id: 'l1', line_group: 'needs', name: 'Rent' })

function renderScreen(overrides: Partial<Parameters<typeof SpendingScreen>[0]> = {}) {
  const props: Parameters<typeof SpendingScreen>[0] = {
    lines: [RENT],
    allLines: [RENT],
    today: TODAY,
    members: [],
    allowances: [],
    currentMemberId: 'm1',
    actual: makeActualSpend(),
    ...overrides,
  }
  render(
    <MemoryRouter>
      <SpendingScreen {...props} />
    </MemoryRouter>,
  )
  return props
}

describe('SpendingScreen', () => {
  it('shows the fortnight’s actual spend beside the plan', () => {
    renderScreen()
    expect(screen.getByRole('heading', { name: 'Spending' })).toBeInTheDocument()
    expect(screen.getByText('Spent this fortnight')).toBeInTheDocument()
    expect(screen.getByLabelText('Reconciled fortnight')).toHaveTextContent(
      '12 Nov 2026 – 25 Nov 2026',
    )
    expect(screen.getByRole('button', { name: 'Next fortnight' })).toBeDisabled()
    expect(screen.getByText('$45.10 not budgeted (incl. $45.10 pending)')).toBeInTheDocument()
    expect(screen.getByLabelText('Needs actual spend $120.00 spent')).toBeInTheDocument()
    expect(screen.getByText('This fortnight · $120.00 of $500.00')).toBeInTheDocument()
  })

  it('steps to the previous fortnight and names a failed read', async () => {
    const user = userEvent.setup()
    const actual = makeActualSpend({ failed: true, isCurrent: false })
    renderScreen({ actual })
    await user.click(screen.getByRole('button', { name: 'Previous fortnight' }))
    await user.click(screen.getByRole('button', { name: 'Next fortnight' }))
    expect(actual.previous).toHaveBeenCalled()
    expect(actual.next).toHaveBeenCalled()
    expect(screen.getByText('Could not load spending. Please try again.')).toBeInTheDocument()
  })

  it('opens an item’s, the signed-in member’s allowance’s and Not budgeted’s rules', async () => {
    const user = userEvent.setup()
    const onOpenRules = vi.fn()
    renderScreen({
      members: [
        { id: 'm1', name: 'Ada' },
        { id: 'm2', name: 'Bo' },
      ],
      allowances: [makeMemberAllowance(), makeMemberAllowance({ id: 'al2', member_id: 'm2' })],
      onOpenRules,
    })
    await user.click(screen.getByRole('button', { name: 'Rules for Rent' }))
    expect(onOpenRules).toHaveBeenCalledWith({
      target: { kind: 'budget_line', id: 'l1' },
      title: 'Rules for Rent',
    })
    await user.click(screen.getByRole('button', { name: 'Rules for Ada’s allowance' }))
    expect(onOpenRules).toHaveBeenLastCalledWith({
      target: { kind: 'allowance', id: 'm1' },
      title: 'Rules for Ada’s allowance',
    })
    expect(screen.queryByRole('button', { name: 'Rules for Bo’s allowance' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Not budgeted rules' }))
    expect(onOpenRules).toHaveBeenLastCalledWith({
      target: { kind: 'not_budgeted' },
      title: 'Not budgeted rules',
    })
  })

  it('lists a Maybuy’s instalments in the plan, with no spending or rules', () => {
    const lines = [
      makeInstalmentLine(),
      makeBudgetLine({
        id: 'l2',
        line_group: 'temporary',
        name: 'Course',
        amount_cents: 100_00,
        retired_on: '2027-04-01',
      }),
    ]
    renderScreen({ lines, allLines: lines, onOpenRules: vi.fn() })
    expect(screen.getByText('Maybuy instalments')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Rules for Maybuy instalments' })).toBeNull()
    expect(screen.getByLabelText('Temporary fortnightly subtotal')).toHaveTextContent('$234.75')
    expect(screen.getByText('This fortnight · $0.00 of $100.00')).toBeInTheDocument()
    expect(screen.queryByText(/of \$134\.75/)).toBeNull()
  })

  it('offers no rules without a way to open them, as in planning mode', () => {
    renderScreen()
    expect(screen.queryByRole('button', { name: 'Rules for Rent' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Not budgeted rules' })).toBeNull()
  })

  it('shows each allowance’s spend, linking only the signed-in member’s to Allowance', () => {
    renderScreen({
      members: [
        { id: 'm1', name: 'Ada' },
        { id: 'm2', name: 'Bo' },
      ],
      allowances: [makeMemberAllowance(), makeMemberAllowance({ id: 'al2', member_id: 'm2' })],
    })
    expect(screen.getAllByText('This fortnight · $0.00 of $200.00')).toHaveLength(2)
    expect(screen.getByRole('link', { name: /Ada’s allowance/ })).toHaveAttribute(
      'href',
      '/allowance',
    )
    expect(screen.queryByRole('link', { name: /Bo’s allowance/ })).toBeNull()
  })

  it('shows the plan alone while spend loads, skipping a member with no allowance', () => {
    renderScreen({
      members: [
        { id: 'm1', name: 'Ada' },
        { id: 'm2', name: 'Bo' },
      ],
      allowances: [makeMemberAllowance()],
      actual: makeActualSpend({ periods: null, byPeriod: new Map() }),
    })
    expect(screen.getByLabelText('Reconciled fortnight')).toHaveTextContent('')
    expect(screen.getByText('Ada’s allowance')).toBeInTheDocument()
    expect(screen.queryByText('Bo’s allowance')).toBeNull()
    expect(screen.queryByText(/This fortnight ·/)).toBeNull()
  })

  it('notes a line not yet started', () => {
    const upcoming = makeBudgetLine({ id: 'l2', name: 'Gym', starts_on: '2027-01-01' })
    renderScreen({ lines: [RENT, upcoming], allLines: [RENT, upcoming] })
    expect(screen.getByText('Starts 1 Jan 2027')).toBeInTheDocument()
  })

  it('lists the lines in the plan during an earlier fortnight, noting a stop, without its rules', () => {
    const periods = budgetSpendPeriods(
      'pay-cycle',
      { periodStart: '2026-10-29', periodEnd: '2026-11-11' },
      TODAY,
    )
    renderScreen({
      allLines: [
        RENT,
        makeBudgetLine({
          id: 'l2',
          line_group: 'needs',
          name: 'Old gym',
          retired_on: '2026-11-05',
        }),
        makeBudgetLine({ id: 'l3', line_group: 'needs', name: 'Gone', retired_on: '2026-10-01' }),
      ],
      actual: makeActualSpend({ periods, byPeriod: new Map(), isCurrent: false }),
      onOpenRules: vi.fn(),
    })
    expect(screen.getByText('Spent that fortnight')).toBeInTheDocument()
    expect(screen.getByText('Old gym')).toBeInTheDocument()
    expect(screen.getByText('Stopped 5 Nov 2026')).toBeInTheDocument()
    expect(screen.queryByText('Gone')).not.toBeInTheDocument()
    expect(screen.getByText('No wants items that fortnight.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Rules for Rent' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Rules for Old gym' })).toBeNull()
  })

  it('finds items by name', async () => {
    const user = userEvent.setup()
    const gym = makeBudgetLine({ id: 'l2', line_group: 'wants', name: 'Gym' })
    renderScreen({ lines: [RENT, gym], allLines: [RENT, gym] })
    await user.type(screen.getByRole('textbox', { name: 'Search budget items' }), 'gy')
    expect(screen.getByText('Gym')).toBeInTheDocument()
    expect(screen.queryByText('Rent')).toBeNull()
  })

  it('compares groups with their monthly subtotals over a calendar month', () => {
    act(() => viewPeriod.setSpendingRange('calendar-month'))
    const periods = budgetSpendPeriods('calendar-month', calendarMonth(TODAY, -1), TODAY)
    renderScreen({
      actual: makeActualSpend({
        range: 'calendar-month',
        periods,
        byPeriod: new Map(),
        isCurrent: false,
      }),
    })
    expect(screen.getByRole('radio', { name: 'Calendar month' })).toBeChecked()
    expect(screen.getByText('Spent that calendar month')).toBeInTheDocument()
    expect(screen.getByLabelText('Reconciled calendar month')).toHaveTextContent(
      '1 Oct 2026 – 31 Oct 2026',
    )
    expect(screen.getByRole('button', { name: 'Previous calendar month' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Next calendar month' })).toBeEnabled()
    expect(screen.getByLabelText('Needs monthly subtotal')).toHaveTextContent('$1,083.33 / mo')
    expect(screen.getByText('No wants items that calendar month.')).toBeInTheDocument()
  })

  it('names a cut pay month and states what each group is compared with', () => {
    const shown = { periodStart: '2026-11-18', periodEnd: '2026-11-24' }
    const periods = budgetSpendPeriods('pay-cycle', shown, TODAY, {
      cadence: 'monthly',
      turn: { periodStart: '2026-11-01', periodEnd: '2026-11-30' },
    })
    renderScreen({
      actual: makeActualSpend({
        cadence: 'monthly',
        periods,
        byPeriod: new Map([[periodKey(shown), new Map()]]),
      }),
    })
    expect(screen.getByText('Spent this pay month')).toBeInTheDocument()
    expect(screen.getByText('Shorter than usual, from a change of pay cycle')).toBeInTheDocument()
    expect(screen.getByLabelText('Needs monthly subtotal')).toHaveTextContent('$1,083.33 / mo')
    expect(screen.getByText('$0.00 of $252.78 spent')).toBeInTheDocument()
    expect(screen.getByText('This pay month · $0.00 of $252.78')).toBeInTheDocument()
  })
})
