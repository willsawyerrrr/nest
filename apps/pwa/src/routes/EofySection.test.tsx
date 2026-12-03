import { act } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { financialYearInTimeZone, type HouseholdTaxEstimate } from '@nest/tax'
import { makeGoal, makeInflow, makePayslip, makeSaver } from '../test/fixtures'
import { render, screen } from '../test/render'
import { EofySection } from './EofySection'
import { TaxSection } from './TaxSection'

// The real `configsByYear` publishes only FY2027 today, so a plain import
// would never exercise the descending sort with more than one entry. A second
// year is layered on here (reusing FY2027's config, since only the year keys
// matter for this) so `AVAILABLE_FINANCIAL_YEARS`'s sort comparator runs.
const { extendedConfigsByYear } = await vi.hoisted(async () => {
  const actual = await vi.importActual<typeof import('@nest/tax')>('@nest/tax')
  const [firstConfig] = Object.values(actual.configsByYear)
  return { extendedConfigsByYear: { ...actual.configsByYear, 2025: firstConfig! } }
})

vi.mock('@nest/tax', async () => {
  const actual = await vi.importActual<typeof import('@nest/tax')>('@nest/tax')
  return { ...actual, configsByYear: extendedConfigsByYear }
})

const hooks = vi.hoisted(() => ({
  useMembers: vi.fn(),
  useInflows: vi.fn(),
  useTaxProfiles: vi.fn(),
  useSuperContributions: vi.fn(),
  useSuperProfiles: vi.fn(),
  useHelpDebts: vi.fn(),
  useDeductions: vi.fn(),
  useDeductionGroups: vi.fn(),
  useDeductionReceipts: vi.fn(),
  usePayslips: vi.fn(),
  useGoals: vi.fn(),
  useSavers: vi.fn(),
  useTrades: vi.fn(),
  useEquityGrants: vi.fn(),
  useEquityExercises: vi.fn(),
  useEquitySales: vi.fn(),
  useShareGrant: vi.fn(),
  screenProps: null as Record<string, unknown> | null,
  shareControlProps: null as Record<string, unknown> | null,
  taxViewProps: null as Record<string, unknown> | null,
}))

vi.mock('../components/LoadingScreen', () => ({
  LoadingScreen: () => <div data-testid="loading" />,
}))
vi.mock('../hooks/useMembers', () => ({ useMembers: hooks.useMembers }))
vi.mock('../hooks/useInflows', () => ({ useInflows: hooks.useInflows }))
vi.mock('../hooks/useTaxProfiles', () => ({ useTaxProfiles: hooks.useTaxProfiles }))
vi.mock('../hooks/useSuperContributions', () => ({
  useSuperContributions: hooks.useSuperContributions,
}))
vi.mock('../hooks/useSuperProfiles', () => ({ useSuperProfiles: hooks.useSuperProfiles }))
vi.mock('../hooks/useHelpDebts', () => ({ useHelpDebts: hooks.useHelpDebts }))
vi.mock('../hooks/useDeductions', () => ({ useDeductions: hooks.useDeductions }))
vi.mock('../hooks/useDeductionGroups', () => ({
  useDeductionGroups: hooks.useDeductionGroups,
}))
vi.mock('../hooks/useDeductionReceipts', () => ({
  useDeductionReceipts: hooks.useDeductionReceipts,
}))
vi.mock('../hooks/usePayslips', () => ({ usePayslips: hooks.usePayslips }))
vi.mock('../hooks/useGoals', () => ({ useGoals: hooks.useGoals }))
vi.mock('../hooks/useSavers', () => ({ useSavers: hooks.useSavers }))
vi.mock('../hooks/useTrades', () => ({ useTrades: hooks.useTrades }))
vi.mock('../hooks/useEquityGrants', () => ({ useEquityGrants: hooks.useEquityGrants }))
vi.mock('../hooks/useEquityExercises', () => ({ useEquityExercises: hooks.useEquityExercises }))
vi.mock('../hooks/useEquitySales', () => ({ useEquitySales: hooks.useEquitySales }))
vi.mock('../hooks/useShareGrant', () => ({ useShareGrant: hooks.useShareGrant }))
vi.mock('../components/EofyScreen', () => ({
  EofyScreen: (props: Record<string, unknown>) => {
    hooks.screenProps = props
    return <div data-testid="eofy-screen" />
  },
}))
vi.mock('../components/EofyShareControl', () => ({
  EofyShareControl: (props: Record<string, unknown>) => {
    hooks.shareControlProps = props
    return <div data-testid="eofy-share-control" />
  },
}))
// The Tax tab is rendered from the same mocked hooks to hold its estimate against
// the EOFY tab's for identical rows.
vi.mock('../components/TaxEstimateView', () => ({
  TaxEstimateView: (props: Record<string, unknown>) => {
    hooks.taxViewProps = props
    return <div data-testid="tax-view" />
  },
}))

const currentFy = financialYearInTimeZone(new Date(), 'Australia/Sydney')

function mockLoaded() {
  hooks.useMembers.mockReturnValue({ members: [{ id: 'm1', name: 'Alex' }], loading: false })
  hooks.useInflows.mockReturnValue({ loading: false, inflows: [] })
  hooks.useTaxProfiles.mockReturnValue({ loading: false, profiles: [], financialYear: currentFy })
  hooks.useSuperContributions.mockReturnValue({ loading: false, contributions: [] })
  hooks.useSuperProfiles.mockReturnValue({ loading: false, profiles: [] })
  hooks.useHelpDebts.mockReturnValue({ loading: false, helpDebts: [] })
  hooks.useDeductions.mockReturnValue({ loading: false, deductions: [] })
  hooks.useDeductionGroups.mockReturnValue({ loading: false, groups: [] })
  hooks.useDeductionReceipts.mockReturnValue({ loading: false, receipts: [], signedUrl: vi.fn() })
  hooks.usePayslips.mockReturnValue({ loading: false, payslips: [] })
  hooks.useGoals.mockReturnValue({ loading: false, goals: [], baselineGoals: [] })
  hooks.useSavers.mockReturnValue({ loading: false, savers: [] })
  hooks.useTrades.mockReturnValue({ loading: false, trades: [] })
  hooks.useEquityGrants.mockReturnValue({ loading: false, grants: [] })
  hooks.useEquityExercises.mockReturnValue({ loading: false, exercises: [] })
  hooks.useEquitySales.mockReturnValue({ loading: false, sales: [] })
  hooks.useShareGrant.mockReturnValue({
    status: null,
    loading: false,
    create: vi.fn(),
    revoke: vi.fn(),
    reload: vi.fn(),
  })
}

/** The member estimate the mocked screen was handed, which every test has one of. */
function memberEstimate(props: Record<string, unknown> | null) {
  return (props!.estimate as HouseholdTaxEstimate).members[0]!
}

describe('EofySection', () => {
  it('shows the loading screen until every hook has loaded', () => {
    hooks.useMembers.mockReturnValue({ members: null, loading: true })
    hooks.useInflows.mockReturnValue({ loading: false })
    hooks.useTaxProfiles.mockReturnValue({ loading: false })
    hooks.useSuperContributions.mockReturnValue({ loading: false })
    hooks.useSuperProfiles.mockReturnValue({ loading: false })
    hooks.useHelpDebts.mockReturnValue({ loading: false })
    hooks.useDeductions.mockReturnValue({ loading: false })
    hooks.useDeductionGroups.mockReturnValue({ loading: false })
    hooks.useDeductionReceipts.mockReturnValue({ loading: false })
    hooks.usePayslips.mockReturnValue({ loading: false })
    hooks.useGoals.mockReturnValue({ loading: false, goals: [], baselineGoals: [] })
    hooks.useSavers.mockReturnValue({ loading: false, savers: [] })
    render(<EofySection />)
    expect(screen.getByTestId('loading')).toBeInTheDocument()
  })

  it("waits for the selected year's payslips before estimating", () => {
    mockLoaded()
    hooks.usePayslips.mockReturnValue({ loading: true, payslips: null })
    render(<EofySection />)
    expect(screen.getByTestId('loading')).toBeInTheDocument()
  })

  it('defaults to the current financial year and scopes every FY hook to it', () => {
    mockLoaded()
    render(<EofySection />)
    expect(screen.getByTestId('eofy-screen')).toBeInTheDocument()

    expect(hooks.useTaxProfiles).toHaveBeenCalledWith(currentFy)
    expect(hooks.useSuperContributions).toHaveBeenCalledWith(currentFy)
    expect(hooks.useSuperProfiles).toHaveBeenCalledWith(currentFy)
    expect(hooks.useDeductions).toHaveBeenCalledWith(currentFy)
    expect(hooks.usePayslips).toHaveBeenCalledWith(currentFy)
    expect(hooks.useHelpDebts).toHaveBeenCalledWith()

    expect(hooks.screenProps?.financialYear).toBe(currentFy)
    expect(hooks.screenProps?.householdSection).toBeTruthy()
    // Descending order, so the extra 2025 config sorts after the real FY2027.
    expect(hooks.screenProps?.availableFinancialYears).toEqual(
      Object.keys(extendedConfigsByYear)
        .map(Number)
        .sort((a, b) => b - a),
    )
  })

  it('re-scopes every FY hook when the selected financial year changes', () => {
    mockLoaded()
    render(<EofySection />)

    const onFinancialYearChange = hooks.screenProps?.onFinancialYearChange as (
      financialYear: number,
    ) => void
    act(() => onFinancialYearChange(2025))

    expect(hooks.useTaxProfiles).toHaveBeenCalledWith(2025)
    expect(hooks.useSuperContributions).toHaveBeenCalledWith(2025)
    expect(hooks.useSuperProfiles).toHaveBeenCalledWith(2025)
    expect(hooks.useDeductions).toHaveBeenCalledWith(2025)
    expect(hooks.usePayslips).toHaveBeenCalledWith(2025)
    expect(hooks.screenProps?.financialYear).toBe(2025)
  })

  it("nets the selected year's withheld tax against the estimate", () => {
    mockLoaded()
    hooks.useInflows.mockReturnValue({ loading: false, inflows: [makeInflow()] })
    hooks.usePayslips.mockReturnValue({
      loading: false,
      payslips: [
        makePayslip({ id: 'ps1', tax_withheld_cents: 18_000_00 }),
        makePayslip({ id: 'ps2', tax_withheld_cents: 12_000_00 }),
      ],
    })

    render(<EofySection />)

    const member = memberEstimate(hooks.screenProps)
    expect(member.breakdown.paygWithheldCents).toBe(30_000_00)
    expect(member.breakdown.balanceCents).toBe(member.breakdown.totalLiabilityCents - 30_000_00)
    expect(hooks.screenProps?.payslipCounts).toEqual(new Map([['m1', 2]]))
  })

  it('reports no payslips for a year with none, leaving the estimate unoffset', () => {
    mockLoaded()
    hooks.useInflows.mockReturnValue({ loading: false, inflows: [makeInflow()] })

    render(<EofySection />)

    const member = memberEstimate(hooks.screenProps)
    expect(member.breakdown.paygWithheldCents).toBe(0)
    expect(member.breakdown.balanceCents).toBe(member.breakdown.totalLiabilityCents)
    expect(hooks.screenProps?.payslipCounts).toEqual(new Map())
  })

  it('counts only the selected year’s slips when the year changes', () => {
    mockLoaded()
    hooks.useInflows.mockReturnValue({ loading: false, inflows: [makeInflow()] })
    hooks.usePayslips.mockImplementation((financialYear: number) => ({
      loading: false,
      // Stands in for the hook's own `financial_year` filter: only FY2027 has slips.
      payslips: financialYear === currentFy ? [makePayslip({ tax_withheld_cents: 30_000_00 })] : [],
    }))

    render(<EofySection />)
    expect(memberEstimate(hooks.screenProps).breakdown.paygWithheldCents).toBe(30_000_00)

    const onFinancialYearChange = hooks.screenProps?.onFinancialYearChange as (
      financialYear: number,
    ) => void
    act(() => onFinancialYearChange(2025))

    expect(memberEstimate(hooks.screenProps).breakdown.paygWithheldCents).toBe(0)
    expect(hooks.screenProps?.payslipCounts).toEqual(new Map())
  })

  it('reports the same refund or bill as the Tax tab for the same rows', () => {
    mockLoaded()
    hooks.useInflows.mockReturnValue({ loading: false, inflows: [makeInflow()] })
    hooks.usePayslips.mockReturnValue({
      loading: false,
      payslips: [makePayslip({ tax_withheld_cents: 30_000_00 })],
    })

    render(<EofySection />)
    render(<TaxSection />)

    const eofy = memberEstimate(hooks.screenProps).breakdown
    const tax = memberEstimate(hooks.taxViewProps).breakdown
    expect(eofy.paygWithheldCents).toBe(tax.paygWithheldCents)
    expect(eofy.balanceCents).toBe(tax.balanceCents)
    // Not a pair of zeroes agreeing: the withholding really did move the balance.
    expect(eofy.balanceCents).toBe(eofy.totalLiabilityCents - 30_000_00)
  })

  it('adds a goal’s projected savings interest to the estimate, raising tax and the balance', () => {
    mockLoaded()
    hooks.useInflows.mockReturnValue({ loading: false, inflows: [makeInflow()] })
    hooks.usePayslips.mockReturnValue({
      loading: false,
      payslips: [makePayslip({ tax_withheld_cents: 30_000_00 })],
    })

    render(<EofySection />)
    const withoutInterest = memberEstimate(hooks.screenProps).breakdown

    hooks.useGoals.mockReturnValue({
      loading: false,
      goals: [makeGoal({ current_balance_cents: 80_000_00, annual_interest_bps: 500 })],
      baselineGoals: [],
    })
    hooks.useSavers.mockReturnValue({ loading: false, savers: [makeSaver()] })
    render(<EofySection />)
    const withInterest = memberEstimate(hooks.screenProps).breakdown

    expect(withInterest.taxableIncomeCents).toBe(withoutInterest.taxableIncomeCents + 4_000_00)
    expect(withInterest.totalLiabilityCents).toBeGreaterThan(withoutInterest.totalLiabilityCents)
    // The withheld total is unchanged, so a larger liability means a larger bill.
    expect(withInterest.balanceCents).toBeGreaterThan(withoutInterest.balanceCents)
  })

  it("loads the selected year's deduction groups and passes them to the screen", () => {
    mockLoaded()
    const groups = [{ id: 'g1', member_id: 'm1', name: 'Donations', kind: 'donations' }]
    hooks.useDeductionGroups.mockReturnValue({ loading: false, groups })

    render(<EofySection />)

    expect(hooks.useDeductionGroups).toHaveBeenCalledWith(currentFy)
    expect(hooks.screenProps?.deductionGroups).toEqual(groups)
  })

  it("filters deduction receipts to the selected FY's loaded deductions", () => {
    mockLoaded()
    hooks.useDeductions.mockReturnValue({
      loading: false,
      deductions: [{ id: 'd1', member_id: 'm1', amount_cents: 100_00 }],
    })
    hooks.useDeductionReceipts.mockReturnValue({
      loading: false,
      receipts: [
        { id: 'r1', deduction_id: 'd1', storage_path: 'p1' },
        { id: 'r2', deduction_id: 'other-fy-deduction', storage_path: 'p2' },
      ],
      signedUrl: vi.fn(),
    })

    render(<EofySection />)

    expect(hooks.screenProps?.receipts).toEqual([
      { id: 'r1', deduction_id: 'd1', storage_path: 'p1' },
    ])
  })

  it('passes only payslips with an attached document as payslip documents, using usePayslips.signedUrl', () => {
    mockLoaded()
    const signedUrl = vi.fn()
    hooks.usePayslips.mockReturnValue({
      loading: false,
      signedUrl,
      payslips: [
        makePayslip({
          id: 'ps1',
          member_id: 'm1',
          paid_on: '2027-01-15',
          file_path: 'h1/ps1/x.pdf',
        }),
        makePayslip({ id: 'ps2', member_id: 'm1', paid_on: '2027-02-01', file_path: null }),
      ],
    })

    render(<EofySection />)

    expect(hooks.screenProps?.payslipDocuments).toEqual([
      { id: 'ps1', memberId: 'm1', paidOn: '2027-01-15', filePath: 'h1/ps1/x.pdf' },
    ])
    expect(hooks.screenProps?.payslipSignedUrl).toBe(signedUrl)
  })

  it('wires the share control to useShareGrant and the selected financial year', () => {
    mockLoaded()
    const create = vi.fn()
    const revoke = vi.fn()
    const status = {
      household_id: 'h1',
      financial_year: currentFy,
      recipient_email: 'agent@example.com',
      expires_at: '2027-01-08T00:00:00Z',
      created_at: '2027-01-01T00:00:00Z',
    }
    hooks.useShareGrant.mockReturnValue({ status, loading: false, create, revoke, reload: vi.fn() })

    render(<EofySection />)

    expect(hooks.shareControlProps?.status).toBe(status)
    expect(hooks.shareControlProps?.financialYear).toBe(currentFy)
    expect(hooks.shareControlProps?.onCreate).toBe(create)
    expect(hooks.shareControlProps?.onRevoke).toBe(revoke)
  })
})
