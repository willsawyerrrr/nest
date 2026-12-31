import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { amountsOf, periodAmountsFromAnnual } from '@nest/plan'
import {
  makeBudgetLine,
  makeGiftDiscretionaryBudget,
  makeGoal,
  makeInflow,
  makeMember,
  makeMemberAllowance,
  makeSaver,
  makeTaxProfile,
} from '../test/fixtures'
import { render, screen } from '../test/render'
import { SummarySection } from './SummarySection'

afterEach(() => vi.useRealTimers())

const hooks = vi.hoisted(() => ({
  useInflows: vi.fn(),
  useTaxProfiles: vi.fn(),
  useBudgetLines: vi.fn(),
  useSuperContributions: vi.fn(),
  useGifts: vi.fn(),
  useBreakdowns: vi.fn(),
  useHelpDebts: vi.fn(),
  useDeductions: vi.fn(),
  useMembers: vi.fn(),
  useGoals: vi.fn(),
  useSavers: vi.fn(),
  useMemberAllowances: vi.fn(),
  useCurrentMember: vi.fn(),
  useNotificationPreferences: vi.fn(),
  useTransactionReviewCount: vi.fn(),
  useRedbarkConnectionList: vi.fn(),
  useOpenfeedConnectionList: vi.fn(),
  planningActive: false,
  screenProps: null as Record<string, unknown> | null,
}))

vi.mock('../components/LoadingScreen', () => ({
  LoadingScreen: () => <div data-testid="loading" />,
}))
vi.mock('../components/PlanningModeProvider', () => ({
  usePlanningMode: () => ({ active: hooks.planningActive }),
}))
vi.mock('../hooks/useInflows', () => ({ useInflows: hooks.useInflows }))
vi.mock('../hooks/useTaxProfiles', () => ({ useTaxProfiles: hooks.useTaxProfiles }))
vi.mock('../hooks/useBudgetLines', () => ({ useBudgetLines: hooks.useBudgetLines }))
vi.mock('../hooks/useSuperContributions', () => ({
  useSuperContributions: hooks.useSuperContributions,
}))
vi.mock('../hooks/useGifts', () => ({ useGifts: hooks.useGifts }))
vi.mock('../hooks/useBreakdowns', () => ({ useBreakdowns: hooks.useBreakdowns }))
vi.mock('../hooks/useHelpDebts', () => ({ useHelpDebts: hooks.useHelpDebts }))
vi.mock('../hooks/useDeductions', () => ({ useDeductions: hooks.useDeductions }))
vi.mock('../hooks/useMembers', () => ({ useMembers: hooks.useMembers }))
vi.mock('../hooks/useGoals', () => ({ useGoals: hooks.useGoals }))
vi.mock('../hooks/useSavers', () => ({ useSavers: hooks.useSavers }))
vi.mock('../hooks/useMemberAllowances', () => ({
  useMemberAllowances: hooks.useMemberAllowances,
}))
vi.mock('../hooks/useCurrentMember', () => ({ useCurrentMember: hooks.useCurrentMember }))
vi.mock('../hooks/useNotificationPreferences', () => ({
  useNotificationPreferences: hooks.useNotificationPreferences,
}))
vi.mock('../hooks/useTransactionReviewCount', () => ({
  useTransactionReviewCount: hooks.useTransactionReviewCount,
}))
vi.mock('../hooks/useRedbarkConnections', () => ({
  useRedbarkConnectionList: hooks.useRedbarkConnectionList,
}))
vi.mock('../hooks/useOpenfeedConnections', () => ({
  useOpenfeedConnectionList: hooks.useOpenfeedConnectionList,
}))
vi.mock('../components/SummaryView', () => ({
  SummaryView: (props: Record<string, unknown>) => {
    hooks.screenProps = props
    return <div data-testid="summary-view" />
  },
}))

describe('SummarySection', () => {
  beforeEach(() => {
    hooks.useGoals.mockReturnValue({ loading: false, goals: [], baselineGoals: [] })
    hooks.useSavers.mockReturnValue({ loading: false, savers: [] })
    hooks.useMemberAllowances.mockReturnValue({ loading: false, allowances: [] })
    hooks.useCurrentMember.mockReturnValue({ loading: false, member: { id: 'm1' } })
    hooks.useNotificationPreferences.mockReturnValue({ loading: false, enabled: () => false })
    hooks.useTransactionReviewCount.mockImplementation((enabled: boolean) => (enabled ? 3 : null))
    hooks.useRedbarkConnectionList.mockReturnValue({ loading: false, data: [] })
    hooks.useOpenfeedConnectionList.mockReturnValue({ loading: false, data: [] })
  })

  function loaded() {
    hooks.useInflows.mockReturnValue({ loading: false, inflows: [] })
    hooks.useTaxProfiles.mockReturnValue({ loading: false, profiles: [], financialYear: 2027 })
    hooks.useBudgetLines.mockReturnValue({ loading: false, lines: [] })
    hooks.useSuperContributions.mockReturnValue({ loading: false, contributions: [] })
    hooks.useGifts.mockReturnValue({ loading: false, budgets: [] })
    hooks.useBreakdowns.mockReturnValue({ loading: false, breakdowns: [], items: [] })
    hooks.useHelpDebts.mockReturnValue({ loading: false, helpDebts: [] })
    hooks.useDeductions.mockReturnValue({ loading: false, deductions: [] })
    hooks.useMembers.mockReturnValue({ loading: false, members: [] })
  }

  it('counts transactions to review only while the member has the review prompt on', () => {
    loaded()
    render(<SummarySection />)
    expect(hooks.useNotificationPreferences).toHaveBeenCalledWith('m1')
    expect(hooks.screenProps).toHaveProperty('toReview', null)

    hooks.useNotificationPreferences.mockReturnValue({
      loading: false,
      enabled: (trigger: string) => trigger === 'transaction_review',
    })
    render(<SummarySection />)
    expect(hooks.screenProps).toHaveProperty('toReview', 3)
  })

  /** The done state of each setup step passed to the Summary, or null when it is set up. */
  const setupDone = () =>
    (hooks.screenProps!.getStarted as { done: boolean }[] | null)?.map((step) => step.done) ?? null

  it('guides setup until income and a budget are in place', () => {
    loaded()
    hooks.useInflows.mockReturnValue({ loading: false, inflows: [], baselineInflows: [] })
    hooks.useBudgetLines.mockReturnValue({ loading: false, lines: [], baselineLines: [] })
    hooks.useMembers.mockReturnValue({
      loading: false,
      members: [makeMember({ up_connected_at: '2027-01-01T00:00:00Z' })],
    })
    render(<SummarySection />)
    expect(setupDone()).toEqual([false, false, true])

    const inflows = [makeInflow()]
    const lines = [makeBudgetLine({ amount_cents: 100_00 })]
    hooks.useInflows.mockReturnValue({ loading: false, inflows, baselineInflows: inflows })
    hooks.useBudgetLines.mockReturnValue({ loading: false, lines, baselineLines: lines })
    render(<SummarySection />)
    expect(setupDone()).toBeNull()
  })

  it('judges setup on the real rows, not planning-mode proposals', () => {
    loaded()
    hooks.planningActive = true
    hooks.useInflows.mockReturnValue({
      loading: false,
      inflows: [makeInflow()],
      baselineInflows: [],
    })
    hooks.useBudgetLines.mockReturnValue({
      loading: false,
      lines: [makeBudgetLine({ amount_cents: 100_00 })],
      baselineLines: [],
    })
    render(<SummarySection />)
    hooks.planningActive = false
    expect(setupDone()).toEqual([false, false, false])
  })

  it('shows the Summary while bank connections load, ticking the step once one arrives', () => {
    loaded()
    hooks.useInflows.mockReturnValue({ loading: false, inflows: [], baselineInflows: [] })
    hooks.useBudgetLines.mockReturnValue({ loading: false, lines: [], baselineLines: [] })
    hooks.useRedbarkConnectionList.mockReturnValue({ loading: true, data: undefined })
    hooks.useOpenfeedConnectionList.mockReturnValue({ loading: true, data: undefined })
    render(<SummarySection />)
    expect(setupDone()).toEqual([false, false, false])

    hooks.useRedbarkConnectionList.mockReturnValue({ loading: false, data: [{ id: 'c1' }] })
    render(<SummarySection />)
    expect(setupDone()).toEqual([false, false, true])
  })

  it('shows the loading screen until data loads', () => {
    hooks.useInflows.mockReturnValue({ loading: true })
    hooks.useTaxProfiles.mockReturnValue({ loading: false })
    hooks.useBudgetLines.mockReturnValue({ loading: false })
    hooks.useSuperContributions.mockReturnValue({ loading: false })
    hooks.useGifts.mockReturnValue({ loading: false })
    hooks.useBreakdowns.mockReturnValue({ loading: false })
    hooks.useHelpDebts.mockReturnValue({ loading: false })
    hooks.useDeductions.mockReturnValue({ loading: false })
    hooks.useMembers.mockReturnValue({ loading: false, members: [] })
    render(<SummarySection />)
    expect(screen.getByTestId('loading')).toBeInTheDocument()
  })

  it('renders the summary view from the computed plan', () => {
    hooks.useInflows.mockReturnValue({ loading: false, inflows: [] })
    hooks.useTaxProfiles.mockReturnValue({ loading: false, profiles: [], financialYear: 2027 })
    hooks.useBudgetLines.mockReturnValue({ loading: false, lines: [] })
    hooks.useSuperContributions.mockReturnValue({ loading: false, contributions: [] })
    hooks.useGifts.mockReturnValue({ loading: false, budgets: [] })
    hooks.useBreakdowns.mockReturnValue({ loading: false, breakdowns: [], items: [] })
    hooks.useHelpDebts.mockReturnValue({ loading: false, helpDebts: [] })
    hooks.useDeductions.mockReturnValue({ loading: false, deductions: [] })
    hooks.useMembers.mockReturnValue({ loading: false, members: [] })
    render(<SummarySection />)
    expect(screen.getByTestId('summary-view')).toBeInTheDocument()
    expect(hooks.screenProps).toHaveProperty('summary')
    expect(hooks.screenProps).not.toHaveProperty('baseline')
  })

  it('bases the fortnightly buffer on the income landing now, keeping the annual whole-year', () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date('2026-12-01T00:00:00Z'))
    const salary = {
      id: 'i1',
      household_id: 'h1',
      name: 'Old job',
      taxable: true,
      attracts_super: true,
      member_id: 'm1',
      type: 'salary',
      schedule: 'annual',
      interval_count: null,
      pay_schedule: null,
      pay_interval_count: null,
      arrives_every_pay_period: true,
      amount_cents: 120_000_00,
      hourly_rate_cents: null,
      hours_per_period: null,
      starts_on: null,
      ends_on: '2026-09-30',
      paid_on: null,
      one_off_tax_treatment: null,
      years_of_service: null,
      created_at: '',
      updated_at: '',
    }
    hooks.useInflows.mockReturnValue({ loading: false, inflows: [salary] })
    hooks.useTaxProfiles.mockReturnValue({
      loading: false,
      profiles: [
        {
          id: 'p1',
          household_id: 'h1',
          member_id: 'm1',
          financial_year: 2027,
          residency: 'resident',
          has_private_hospital_cover: false,
          created_at: '',
          updated_at: '',
        },
      ],
      financialYear: 2027,
    })
    hooks.useBudgetLines.mockReturnValue({ loading: false, lines: [] })
    hooks.useSuperContributions.mockReturnValue({ loading: false, contributions: [] })
    hooks.useGifts.mockReturnValue({ loading: false, budgets: [] })
    hooks.useBreakdowns.mockReturnValue({ loading: false, breakdowns: [], items: [] })
    hooks.useHelpDebts.mockReturnValue({ loading: false, helpDebts: [] })
    hooks.useDeductions.mockReturnValue({ loading: false, deductions: [] })
    hooks.useMembers.mockReturnValue({ loading: false, members: [] })
    render(<SummarySection />)

    const summary = hooks.screenProps?.summary as {
      available: { fortnightlyCents: number; annualCents: number }
    }
    // The salary ended well before now, so nothing lands this fortnight...
    expect(summary.available.fortnightlyCents).toBe(0)
    // ...while the annual figure keeps the whole-year estimate's part-year income.
    expect(summary.available.annualCents).toBeGreaterThan(0)
    // The ended salary is no source either.
    expect(hooks.screenProps!.sources).toEqual([])
  })

  it('passes the inflows landing now to the Summary as sources', () => {
    hooks.useInflows.mockReturnValue({
      loading: false,
      inflows: [makeInflow({ schedule: 'fortnightly', amount_cents: 4_000_00 })],
    })
    hooks.useTaxProfiles.mockReturnValue({ loading: false, profiles: [], financialYear: 2027 })
    hooks.useBudgetLines.mockReturnValue({ loading: false, lines: [] })
    hooks.useSuperContributions.mockReturnValue({ loading: false, contributions: [] })
    hooks.useGifts.mockReturnValue({ loading: false, budgets: [] })
    hooks.useBreakdowns.mockReturnValue({ loading: false, breakdowns: [], items: [] })
    hooks.useHelpDebts.mockReturnValue({ loading: false, helpDebts: [] })
    hooks.useDeductions.mockReturnValue({ loading: false, deductions: [] })
    hooks.useMembers.mockReturnValue({ loading: false, members: [{ id: 'm1', name: 'Alex' }] })
    render(<SummarySection />)
    expect(hooks.screenProps!.sources).toEqual([
      { id: 'i1', name: 'Day job', taxable: true, ...periodAmountsFromAnnual(26 * 4_000_00) },
    ])
  })

  it('counts a goal’s projected savings interest in the after-tax income', () => {
    const setup = () => {
      hooks.useInflows.mockReturnValue({
        loading: false,
        inflows: [makeInflow({ schedule: 'annual', amount_cents: 120_000_00 })],
      })
      hooks.useTaxProfiles.mockReturnValue({
        loading: false,
        profiles: [makeTaxProfile()],
        financialYear: 2027,
      })
      hooks.useBudgetLines.mockReturnValue({ loading: false, lines: [] })
      hooks.useSuperContributions.mockReturnValue({ loading: false, contributions: [] })
      hooks.useGifts.mockReturnValue({ loading: false, budgets: [] })
      hooks.useBreakdowns.mockReturnValue({ loading: false, breakdowns: [], items: [] })
      hooks.useHelpDebts.mockReturnValue({ loading: false, helpDebts: [] })
      hooks.useDeductions.mockReturnValue({ loading: false, deductions: [] })
      hooks.useMembers.mockReturnValue({ loading: false, members: [{ id: 'm1', name: 'Alex' }] })
    }
    const availableAnnual = () =>
      (hooks.screenProps!.summary as { available: { annualCents: number } }).available.annualCents

    setup()
    render(<SummarySection />)
    const withoutInterest = availableAnnual()

    setup()
    hooks.useGoals.mockReturnValue({
      loading: false,
      goals: [makeGoal({ current_balance_cents: 50_000_00, annual_interest_bps: 400 })],
      baselineGoals: [],
    })
    hooks.useSavers.mockReturnValue({ loading: false, savers: [makeSaver()] })
    render(<SummarySection />)

    // $2,000 more assessable income lifts after-tax income, by less than the full $2,000.
    expect(availableAnnual()).toBeGreaterThan(withoutInterest)
    expect(availableAnnual()).toBeLessThan(withoutInterest + 2_000_00)
  })

  it('folds the ad hoc gift buffer into the external gift line, matching the Budget tab', () => {
    const externalGiftLine = makeBudgetLine({
      id: 'bl-gifts',
      name: 'Gifts (others)',
      line_group: 'wants',
      amount_cents: 0,
      frequency: 'annual',
      is_gift_line: true,
      gift_recipient_member_id: null,
    })
    hooks.useInflows.mockReturnValue({ loading: false, inflows: [] })
    hooks.useTaxProfiles.mockReturnValue({ loading: false, profiles: [], financialYear: 2027 })
    hooks.useBudgetLines.mockReturnValue({ loading: false, lines: [externalGiftLine] })
    hooks.useSuperContributions.mockReturnValue({ loading: false, contributions: [] })
    hooks.useGifts.mockReturnValue({
      loading: false,
      budgets: [],
      recipients: [],
      discretionaryBudget: makeGiftDiscretionaryBudget({ budgeted_amount_cents: 500_00 }),
    })
    hooks.useBreakdowns.mockReturnValue({ loading: false, breakdowns: [], items: [] })
    hooks.useHelpDebts.mockReturnValue({ loading: false, helpDebts: [] })
    hooks.useDeductions.mockReturnValue({ loading: false, deductions: [] })
    hooks.useMembers.mockReturnValue({ loading: false, members: [] })
    render(<SummarySection />)

    const summary = hooks.screenProps?.summary as {
      groups: { wants: { annualCents: number } }
    }
    // The $500/year buffer is the whole of the derived "Gifts (others)" line.
    expect(summary.groups.wants.annualCents).toBe(500_00)
  })

  it('also computes a baseline reconciliation while planning mode is active', () => {
    hooks.planningActive = true
    hooks.useInflows.mockReturnValue({ loading: false, inflows: [], baselineInflows: [] })
    hooks.useTaxProfiles.mockReturnValue({ loading: false, profiles: [], financialYear: 2027 })
    hooks.useBudgetLines.mockReturnValue({ loading: false, lines: [], baselineLines: [] })
    hooks.useSuperContributions.mockReturnValue({ loading: false, contributions: [] })
    hooks.useGifts.mockReturnValue({ loading: false, budgets: [] })
    hooks.useBreakdowns.mockReturnValue({ loading: false, breakdowns: [], items: [] })
    hooks.useHelpDebts.mockReturnValue({ loading: false, helpDebts: [] })
    hooks.useDeductions.mockReturnValue({ loading: false, deductions: [] })
    hooks.useMembers.mockReturnValue({ loading: false, members: [] })
    render(<SummarySection />)
    hooks.planningActive = false

    expect(hooks.screenProps).toHaveProperty('baseline')
  })

  it('counts a member allowance once, with its drawn lines inside it, and drills into it', () => {
    hooks.useInflows.mockReturnValue({ loading: false, inflows: [] })
    hooks.useTaxProfiles.mockReturnValue({ loading: false, profiles: [], financialYear: 2027 })
    hooks.useBudgetLines.mockReturnValue({
      loading: false,
      lines: [
        makeBudgetLine({
          name: 'Gym',
          line_group: 'discretionary',
          amount_cents: 60_00,
          allowance_member_id: 'm1',
        }),
      ],
    })
    hooks.useMemberAllowances.mockReturnValue({
      loading: false,
      allowances: [makeMemberAllowance()],
    })
    hooks.useSuperContributions.mockReturnValue({ loading: false, contributions: [] })
    hooks.useGifts.mockReturnValue({ loading: false, budgets: [] })
    hooks.useBreakdowns.mockReturnValue({ loading: false, breakdowns: [], items: [] })
    hooks.useHelpDebts.mockReturnValue({ loading: false, helpDebts: [] })
    hooks.useDeductions.mockReturnValue({ loading: false, deductions: [] })
    hooks.useMembers.mockReturnValue({
      loading: false,
      members: [
        { id: 'm1', name: 'Ada' },
        { id: 'm2', name: 'Grace' },
      ],
    })
    render(<SummarySection />)

    const summary = hooks.screenProps?.summary as {
      groups: { discretionary: { fortnightlyCents: number } }
    }
    expect(summary.groups.discretionary.fortnightlyCents).toBe(200_00)
    expect(hooks.screenProps?.lines).toEqual([
      { group: 'discretionary', name: 'Ada’s allowance', ...amountsOf(200_00, 'fortnightly') },
    ])
  })
})
