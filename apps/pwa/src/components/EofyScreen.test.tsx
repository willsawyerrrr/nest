import { MemoryRouter } from 'react-router-dom'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import {
  type HouseholdTaxEstimate,
  type MemberTaxEstimate,
  type TaxBreakdown,
  type TaxInput,
} from '@nest/tax'
import type { DeductionGroupRow } from '../hooks/useDeductionGroups'
import type { DeductionReceiptRow } from '../hooks/useDeductionReceipts'
import type { DeductionRow } from '../hooks/useDeductions'
import type { HelpDebt } from '../hooks/useHelpDebts'
import { formatIsoDate } from '../lib/dates'
import type { SuperCapSummary } from '../lib/tax'
import { makeMember } from '../test/fixtures'
import { render, screen, within } from '../test/render'
import { EofyScreen, type EofyPayslipDocument } from './EofyScreen'

function makeDocument(overrides: Partial<EofyPayslipDocument> = {}): EofyPayslipDocument {
  return {
    id: 'doc1',
    memberId: 'm1',
    paidOn: '2027-01-15',
    filePath: 'h1/p1/payslip.pdf',
    ...overrides,
  }
}

function makeBreakdown(overrides: Partial<TaxBreakdown> = {}): TaxBreakdown {
  return {
    taxableIncomeCents: 0,
    incomeForSurchargeCents: 0,
    incomeTaxCents: 0,
    litoOffsetCents: 0,
    oneOffOffsetCents: 0,
    medicareLevyCents: 0,
    medicareLevySurchargeCents: 0,
    helpRepaymentCents: 0,
    division293Cents: 0,
    totalLiabilityCents: 0,
    paygWithheldCents: 0,
    balanceCents: 0,
    repaymentIncomeCents: 0,
    ...overrides,
  }
}

function makeMemberEstimate(overrides: Partial<MemberTaxEstimate> = {}): MemberTaxEstimate {
  return {
    memberId: 'm1',
    annualGrossCents: 0,
    annualConcessionalContributionsCents: 0,
    annualNetConcessionalSuperCents: 0,
    annualDeductionsCents: 0,
    annualTaxCents: 0,
    annualAfterTaxCents: 0,
    annualOneOffGrossCents: 0,
    annualOneOffAfterTaxCents: 0,
    annualNetCapitalGainCents: 0,
    annualCapitalGainTaxCents: 0,
    weeklyGrossCents: 0,
    fortnightlyGrossCents: 0,
    monthlyGrossCents: 0,
    weeklyTaxCents: 0,
    fortnightlyTaxCents: 0,
    monthlyTaxCents: 0,
    weeklyAfterTaxCents: 0,
    fortnightlyAfterTaxCents: 0,
    monthlyAfterTaxCents: 0,
    breakdown: makeBreakdown(),
    input: {} as TaxInput,
    ...overrides,
  }
}

function makeEstimate(members: MemberTaxEstimate[] = []): HouseholdTaxEstimate {
  return {
    members,
    annualGrossCents: 0,
    annualConcessionalContributionsCents: 0,
    annualNetConcessionalSuperCents: 0,
    annualDeductionsCents: 0,
    annualTaxCents: 0,
    annualAfterTaxCents: 0,
    annualOneOffGrossCents: 0,
    annualOneOffAfterTaxCents: 0,
    annualNetCapitalGainCents: 0,
    annualCapitalGainTaxCents: 0,
    weeklyGrossCents: 0,
    fortnightlyGrossCents: 0,
    monthlyGrossCents: 0,
    weeklyTaxCents: 0,
    fortnightlyTaxCents: 0,
    monthlyTaxCents: 0,
    weeklyAfterTaxCents: 0,
    fortnightlyAfterTaxCents: 0,
    monthlyAfterTaxCents: 0,
  }
}

function makeCapSummary(overrides: Partial<SuperCapSummary> = {}): SuperCapSummary {
  return {
    concessionalCents: 0,
    concessionalCapCents: 30_000_00,
    concessionalOverCap: false,
    nonConcessionalCents: 0,
    nonConcessionalCapCents: 120_000_00,
    nonConcessionalOverCap: false,
    coContributionCents: 0,
    ...overrides,
  }
}

function makeHelpDebt(overrides: Partial<HelpDebt> = {}): HelpDebt {
  return {
    id: 'hd1',
    household_id: 'h1',
    member_id: 'm1',
    balance_cents: 0,
    created_at: '',
    updated_at: '',
    ...overrides,
  }
}

function makeDeduction(overrides: Partial<DeductionRow> = {}): DeductionRow {
  return {
    id: 'd1',
    household_id: 'h1',
    member_id: 'm1',
    financial_year: 2027,
    description: 'Home office',
    amount_cents: 300_00,
    deduction_date: '2026-09-01',
    basis: 'amount',
    distance_km: null,
    work_from_home_hours: null,
    group_id: null,
    full_amount_cents: 1_200_00,
    work_use_percent: 100,
    category: 'work_expense',
    transaction_id: null,
    created_at: '',
    updated_at: '',
    ...overrides,
  }
}

function makeGroup(overrides: Partial<DeductionGroupRow> = {}): DeductionGroupRow {
  return {
    id: 'g1',
    household_id: 'h1',
    member_id: 'm1',
    financial_year: 2027,
    name: 'Adobe',
    kind: 'standard',
    created_at: '',
    updated_at: '',
    ...overrides,
  }
}

function makeReceipt(overrides: Partial<DeductionReceiptRow> = {}): DeductionReceiptRow {
  return {
    id: 'r1',
    household_id: 'h1',
    deduction_id: 'd1',
    storage_path: 'h1/d1/receipt.pdf',
    created_at: '',
    ...overrides,
  }
}

function renderScreen(props: Partial<Parameters<typeof EofyScreen>[0]> = {}) {
  return render(
    <MemoryRouter>
      <EofyScreen
        members={[makeMember({ id: 'm1', name: 'Alex' })]}
        financialYear={2027}
        availableFinancialYears={[2027, 2026]}
        onFinancialYearChange={vi.fn()}
        estimate={makeEstimate()}
        capSummaries={new Map()}
        helpDebts={[]}
        helpPayoff={new Map()}
        deductions={[]}
        deductionGroups={[]}
        payslipCounts={new Map()}
        receipts={[]}
        signedUrl={vi.fn()}
        {...props}
      />
    </MemoryRouter>,
  )
}

describe('EofyScreen', () => {
  it('renders the household section under the year selector', () => {
    renderScreen({ householdSection: <div>Household figures</div> })
    expect(screen.getByText('Household figures')).toBeInTheDocument()
  })

  it('titles the page with the selected financial year', () => {
    renderScreen({ financialYear: 2027 })
    expect(screen.getByRole('heading', { name: /EOFY summary \(FY2027\)/ })).toBeInTheDocument()
  })

  it('offers every available financial year and reports a change', async () => {
    const onFinancialYearChange = vi.fn()
    const user = userEvent.setup()
    renderScreen({
      financialYear: 2027,
      availableFinancialYears: [2027, 2026],
      onFinancialYearChange,
    })

    await user.click(screen.getByRole('combobox', { name: /financial year/i }))
    await user.click(await screen.findByRole('option', { name: 'FY2026' }))

    expect(onFinancialYearChange).toHaveBeenCalledWith(2026)
  })

  it("renders a member's condensed tax figures", () => {
    renderScreen({
      estimate: makeEstimate([
        makeMemberEstimate({
          memberId: 'm1',
          annualAfterTaxCents: 700_000_00,
          breakdown: makeBreakdown({
            taxableIncomeCents: 1_000_000_00,
            incomeTaxCents: 250_000_00,
            litoOffsetCents: 0,
            medicareLevyCents: 20_000_00,
            medicareLevySurchargeCents: 5_000_00,
            helpRepaymentCents: 30_000_00,
            division293Cents: 1_000_00,
            totalLiabilityCents: 306_000_00,
          }),
        }),
      ]),
    })

    const card = screen.getByRole('region', { name: 'Alex' })
    expect(within(card).getByText('Taxable income')).toBeInTheDocument()
    expect(within(card).getByText('$1,000,000.00')).toBeInTheDocument()
    expect(within(card).getByText('Medicare levy surcharge')).toBeInTheDocument()
    expect(within(card).getByText('Division 293 tax')).toBeInTheDocument()
    expect(within(card).getByText('Total tax liability')).toBeInTheDocument()
    expect(within(card).getByText('Net take-home')).toBeInTheDocument()
    expect(within(card).getByText('$700,000.00')).toBeInTheDocument()
  })

  it('shows the net capital gain only when the member has one', () => {
    renderScreen({
      members: [makeMember({ id: 'm1', name: 'Alex' }), makeMember({ id: 'm2', name: 'Sam' })],
      estimate: makeEstimate([
        makeMemberEstimate({ memberId: 'm1', annualNetCapitalGainCents: 4_000_00 }),
        makeMemberEstimate({ memberId: 'm2' }),
      ]),
    })

    const alex = screen.getByRole('region', { name: 'Alex' })
    expect(within(alex).getByText('Net capital gain')).toBeInTheDocument()
    expect(within(alex).getByText('$4,000.00')).toBeInTheDocument()
    const sam = screen.getByRole('region', { name: 'Sam' })
    expect(within(sam).queryByText('Net capital gain')).not.toBeInTheDocument()
  })

  it('omits the surcharge and Division 293 lines when neither applies', () => {
    renderScreen({
      estimate: makeEstimate([makeMemberEstimate({ memberId: 'm1' })]),
    })
    const card = screen.getByRole('region', { name: 'Alex' })
    expect(within(card).queryByText('Medicare levy surcharge')).not.toBeInTheDocument()
    expect(within(card).queryByText('Division 293 tax')).not.toBeInTheDocument()
  })

  it('shows an empty state for a member with no income to estimate', () => {
    renderScreen({ estimate: makeEstimate([]) })
    const card = screen.getByRole('region', { name: 'Alex' })
    expect(within(card).getByText(/no income to estimate yet/i)).toBeInTheDocument()
  })

  it("shows the year's withholding position and how many payslips it came from", () => {
    renderScreen({
      estimate: makeEstimate([
        makeMemberEstimate({
          memberId: 'm1',
          breakdown: makeBreakdown({
            totalLiabilityCents: 25_000_00,
            paygWithheldCents: 30_000_00,
            balanceCents: -5_000_00,
          }),
        }),
      ]),
      payslipCounts: new Map([['m1', 3]]),
    })

    const card = screen.getByRole('region', { name: 'Alex' })
    expect(card).toHaveTextContent('Withheld so far $30,000.00 of $25,000.00 estimated tax.')
    expect(card).toHaveTextContent('Tracking toward a $5,000.00 refund.')
    expect(card).toHaveTextContent('Withholding summed from 3 payslips.')
  })

  it('reports a bill from a single slip that withheld nothing', () => {
    renderScreen({
      estimate: makeEstimate([
        makeMemberEstimate({
          memberId: 'm1',
          breakdown: makeBreakdown({
            totalLiabilityCents: 25_000_00,
            paygWithheldCents: 0,
            balanceCents: 25_000_00,
          }),
        }),
      ]),
      payslipCounts: new Map([['m1', 1]]),
    })

    const card = screen.getByRole('region', { name: 'Alex' })
    expect(card).toHaveTextContent('Tracking toward a $25,000.00 bill.')
    expect(card).toHaveTextContent('Withholding summed from 1 payslip.')
  })

  it('says a member recorded no payslips rather than showing nothing withheld', () => {
    renderScreen({
      financialYear: 2027,
      estimate: makeEstimate([
        makeMemberEstimate({
          memberId: 'm1',
          breakdown: makeBreakdown({
            totalLiabilityCents: 25_000_00,
            balanceCents: 25_000_00,
          }),
        }),
      ]),
      payslipCounts: new Map(),
    })

    const card = screen.getByRole('region', { name: 'Alex' })
    expect(
      within(card).getByText(/No payslips recorded for FY2027, so no withholding is netted/),
    ).toBeInTheDocument()
    expect(within(card).queryByText(/withheld so far/i)).toBeNull()
    expect(within(card).queryByText(/tracking toward/i)).toBeNull()
  })

  it("lists a member's claimed deductions with their total and receipt", async () => {
    const signedUrl = vi.fn().mockResolvedValue('https://example.com/receipt.pdf')
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    const user = userEvent.setup()

    renderScreen({
      deductions: [makeDeduction({ id: 'd1', member_id: 'm1', amount_cents: 300_00 })],
      receipts: [makeReceipt({ id: 'r1', deduction_id: 'd1' })],
      signedUrl,
    })

    const card = screen.getByRole('region', { name: 'Alex' })
    expect(within(card).getByText('Total deductions claimed')).toBeInTheDocument()
    // The total and the single deduction's amount are both $300.00.
    expect(within(card).getAllByText('$300.00')).toHaveLength(2)
    const description = within(card).getByText('Home office')
    // Description, date, and receipt link share one row.
    const row = description.parentElement?.parentElement as HTMLElement
    expect(within(row).getByText(formatIsoDate('2026-09-01'))).toBeInTheDocument()
    expect(within(row).getByRole('button', { name: 'Receipt' })).toBeInTheDocument()

    await user.click(within(card).getByRole('button', { name: 'Receipt' }))
    expect(signedUrl).toHaveBeenCalledWith('h1/d1/receipt.pdf')

    openSpy.mockRestore()
  })

  it('lists each group with its summed total and payments, then the ungrouped deductions as top-level rows', async () => {
    const signedUrl = vi.fn().mockResolvedValue('https://example.com/receipt.pdf')
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    const user = userEvent.setup()

    renderScreen({
      deductionGroups: [
        makeGroup({ id: 'g1', name: 'Adobe' }),
        makeGroup({ id: 'g2', name: 'Donations', kind: 'donations' }),
        makeGroup({ id: 'g3', name: 'Trip' }),
        makeGroup({ id: 'g4', name: 'Their group', member_id: 'm2' }),
      ],
      deductions: [
        makeDeduction({ id: 'd1', description: 'Adobe Jan', amount_cents: 60_00, group_id: 'g1' }),
        makeDeduction({ id: 'd2', description: 'Adobe Feb', amount_cents: 40_00, group_id: 'g1' }),
        makeDeduction({ id: 'd3', description: 'Red Cross', amount_cents: 25_00, group_id: 'g2' }),
        makeDeduction({ id: 'd4', description: 'Desk', amount_cents: 300_00 }),
      ],
      receipts: [makeReceipt({ id: 'r1', deduction_id: 'd1' })],
      signedUrl,
    })

    const card = screen.getByRole('region', { name: 'Alex' })
    expect(within(card).getByText('Total deductions claimed').nextSibling).toHaveTextContent(
      '$425.00',
    )
    const adobe = within(card).getByRole('region', { name: 'Adobe' })
    expect(within(adobe).getByText('$100.00')).toBeInTheDocument()
    expect(within(adobe).getByText('Adobe Jan')).toBeInTheDocument()
    expect(within(adobe).getByText('Adobe Feb')).toBeInTheDocument()
    await user.click(within(adobe).getByRole('button', { name: 'Receipt' }))
    expect(signedUrl).toHaveBeenCalledWith('h1/d1/receipt.pdf')

    const donations = within(card).getByRole('region', { name: 'Donations' })
    expect(within(donations).getAllByText('$25.00')).toHaveLength(2)
    expect(within(donations).getByText('Red Cross')).toBeInTheDocument()

    const trip = within(card).getByRole('region', { name: 'Trip' })
    expect(within(trip).getByText('No payments')).toBeInTheDocument()
    expect(within(trip).getByText('$0.00')).toBeInTheDocument()

    expect(within(card).queryByText('Their group')).toBeNull()
    expect(within(card).getByText('Desk')).toBeInTheDocument()
    expect(within(adobe).queryByText('Desk')).toBeNull()

    openSpy.mockRestore()
  })

  it('shows a part-claimed deduction with its full cost and work use percentage', () => {
    renderScreen({
      deductions: [
        makeDeduction({
          description: 'Laptop',
          amount_cents: 120_00,
          full_amount_cents: 200_00,
          work_use_percent: 60,
        }),
      ],
    })
    const card = screen.getByRole('region', { name: 'Alex' })
    expect(within(card).getByText('$200.00 at 60%')).toBeInTheDocument()
    expect(within(card).getAllByText('$120.00')).toHaveLength(2)
  })

  it('shows a fully claimed deduction without workings', () => {
    renderScreen({
      deductions: [makeDeduction({ amount_cents: 300_00, full_amount_cents: 300_00 })],
    })
    expect(screen.getByRole('region', { name: 'Alex' }).textContent).not.toMatch(/ at \d/)
  })

  it('shows a distance deduction with its kilometres and the rate', () => {
    renderScreen({
      deductions: [makeDeduction({ basis: 'distance', distance_km: 1200, amount_cents: 1020_00 })],
    })
    expect(
      within(screen.getByRole('region', { name: 'Alex' })).getByText('1,200 km at 91c/km'),
    ).toBeInTheDocument()
  })

  it('shows an hours deduction with its hours and the rate, and no receipt marker', () => {
    renderScreen({
      deductions: [
        makeDeduction({ basis: 'hours', work_from_home_hours: 120, amount_cents: 84_00 }),
      ],
    })
    const region = within(screen.getByRole('region', { name: 'Alex' }))
    expect(region.getByText('120 hours at 70c/hr')).toBeInTheDocument()
    expect(region.queryByText('No receipt')).not.toBeInTheDocument()
  })

  it('shows an hours deduction from a year with no published rate by its hours alone', () => {
    renderScreen({
      deductions: [
        makeDeduction({ basis: 'hours', work_from_home_hours: 40, financial_year: 1999 }),
      ],
    })
    expect(
      within(screen.getByRole('region', { name: 'Alex' })).getByText('40 hours'),
    ).toBeInTheDocument()
  })

  it('shows a distance deduction from a year with no published rate by its kilometres alone', () => {
    renderScreen({
      deductions: [makeDeduction({ basis: 'distance', distance_km: 300, financial_year: 1999 })],
    })
    expect(
      within(screen.getByRole('region', { name: 'Alex' })).getByText('300 km'),
    ).toBeInTheDocument()
  })

  it('shows the workings of part-claimed payments inside a group, and none for a donation', () => {
    renderScreen({
      deductionGroups: [
        makeGroup({ id: 'g1', name: 'Adobe' }),
        makeGroup({ id: 'g2', name: 'Donations', kind: 'donations' }),
      ],
      deductions: [
        makeDeduction({
          id: 'd1',
          description: 'Adobe Jan',
          amount_cents: 30_00,
          full_amount_cents: 60_00,
          work_use_percent: 50,
          group_id: 'g1',
        }),
        makeDeduction({
          id: 'd2',
          description: 'Red Cross',
          amount_cents: 25_00,
          full_amount_cents: 25_00,
          category: 'donation',
          group_id: 'g2',
        }),
      ],
    })
    const card = screen.getByRole('region', { name: 'Alex' })
    expect(
      within(within(card).getByRole('region', { name: 'Adobe' })).getByText('$60.00 at 50%'),
    ).toBeInTheDocument()
    expect(
      within(within(card).getByRole('region', { name: 'Donations' })).queryByText(/ at /),
    ).toBeNull()
  })

  it('lists a donations-only year as the donations group alone', () => {
    renderScreen({
      deductionGroups: [makeGroup({ id: 'g2', name: 'Donations', kind: 'donations' })],
      deductions: [makeDeduction({ id: 'd3', description: 'Red Cross', group_id: 'g2' })],
    })
    const card = screen.getByRole('region', { name: 'Alex' })
    expect(within(card).getByRole('region', { name: 'Donations' })).toBeInTheDocument()
  })

  it('lists ungrouped deductions alone when the member has no groups', () => {
    renderScreen({ deductions: [makeDeduction({ id: 'd4', description: 'Desk' })] })
    const card = screen.getByRole('region', { name: 'Alex' })
    expect(within(card).getByText('Desk')).toBeInTheDocument()
  })

  it('shows an empty group rather than the empty state when a member has groups but no payments', () => {
    renderScreen({ deductionGroups: [makeGroup()] })
    const card = screen.getByRole('region', { name: 'Alex' })
    expect(within(card).queryByText(/no deductions claimed/i)).toBeNull()
    expect(within(card).getByRole('region', { name: 'Adobe' })).toBeInTheDocument()
  })

  it('shows an empty state when a member has no deductions', () => {
    renderScreen({ deductions: [] })
    const card = screen.getByRole('region', { name: 'Alex' })
    expect(within(card).getByText(/no deductions claimed/i)).toBeInTheDocument()
  })

  it('shows the super cap summary and warns when over the concessional cap', () => {
    renderScreen({
      capSummaries: new Map([
        [
          'm1',
          makeCapSummary({
            concessionalCents: 35_000_00,
            concessionalCapCents: 30_000_00,
            concessionalOverCap: true,
          }),
        ],
      ]),
    })
    const card = screen.getByRole('region', { name: 'Alex' })
    expect(within(card).getByText(/over the concessional cap/i)).toBeInTheDocument()
  })

  it('shows an empty state when a member has no super contributions', () => {
    renderScreen({ capSummaries: new Map() })
    const card = screen.getByRole('region', { name: 'Alex' })
    expect(within(card).getByText(/no super contributions recorded/i)).toBeInTheDocument()
  })

  it("shows a member's standing HELP balance and this year's estimated repayment", () => {
    renderScreen({
      helpDebts: [makeHelpDebt({ member_id: 'm1', balance_cents: 20_000_00 })],
      estimate: makeEstimate([
        makeMemberEstimate({
          memberId: 'm1',
          breakdown: makeBreakdown({ helpRepaymentCents: 2_000_00 }),
        }),
      ]),
    })
    const card = screen.getByRole('region', { name: 'Alex' })
    expect(within(card).getByText('Standing HELP balance')).toBeInTheDocument()
    expect(within(card).getByText('$20,000.00')).toBeInTheDocument()
    expect(within(card).getByText(/Estimated FY2027 repayment/)).toBeInTheDocument()
  })

  it('shows an empty state when a member has no HELP debt', () => {
    renderScreen({ helpDebts: [] })
    const card = screen.getByRole('region', { name: 'Alex' })
    expect(within(card).getByText(/no help\/hecs debt on file/i)).toBeInTheDocument()
  })

  it('links out to the Tax, Payslips, Deductions, Super, and HELP debt tabs', () => {
    renderScreen()
    expect(screen.getByRole('link', { name: 'Tax' })).toHaveAttribute('href', '/tax')
    expect(screen.getByRole('link', { name: 'Payslips' })).toHaveAttribute('href', '/payslips')
    expect(screen.getByRole('link', { name: 'Deductions' })).toHaveAttribute('href', '/deductions')
    expect(screen.getByRole('link', { name: 'Super' })).toHaveAttribute('href', '/super')
    expect(screen.getByRole('link', { name: 'HELP debt' })).toHaveAttribute('href', '/help-debt')
  })

  it('shows an empty state when the household has no members', () => {
    renderScreen({ members: [] })
    expect(screen.getByText(/no household members yet/i)).toBeInTheDocument()
  })

  it('hides the tab links when showTabLinks is false', () => {
    renderScreen({ showTabLinks: false })
    expect(screen.queryByRole('link', { name: 'Tax' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Payslips' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Deductions' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Super' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'HELP debt' })).not.toBeInTheDocument()
  })

  it('shows the tab links by default', () => {
    renderScreen()
    expect(screen.getByRole('link', { name: 'Tax' })).toBeInTheDocument()
  })

  it('shows a disclaimer note when supplied, alongside the capital gains note', () => {
    renderScreen({ disclaimerNote: 'These figures are estimates, not a filed tax return.' })
    expect(
      screen.getByText('These figures are estimates, not a filed tax return.'),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Capital gains are counted only for the share and ETF trades/i),
    ).toBeInTheDocument()
  })

  it('shows no disclaimer note when none is supplied', () => {
    renderScreen()
    expect(screen.queryByText(/not a filed tax return/i)).not.toBeInTheDocument()
  })

  it('omits the payslip documents section when it is not supplied', () => {
    renderScreen()
    expect(screen.queryByText('Payslip documents')).not.toBeInTheDocument()
  })

  it("lists a member's payslip documents and opens a signed URL on click", async () => {
    const payslipSignedUrl = vi.fn().mockResolvedValue('https://example.com/payslip.pdf')
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    const user = userEvent.setup()

    renderScreen({
      payslipDocuments: [makeDocument({ id: 'doc1', memberId: 'm1', paidOn: '2027-01-15' })],
      payslipSignedUrl,
    })

    const card = screen.getByRole('region', { name: 'Alex' })
    expect(within(card).getByText('Payslip documents')).toBeInTheDocument()
    const link = within(card).getByRole('button', { name: formatIsoDate('2027-01-15') })

    await user.click(link)
    expect(payslipSignedUrl).toHaveBeenCalledWith('h1/p1/payslip.pdf')
    expect(openSpy).toHaveBeenCalled()

    openSpy.mockRestore()
  })

  it('shows an empty state when a member has no payslip documents', () => {
    renderScreen({ payslipDocuments: [], payslipSignedUrl: vi.fn() })
    const card = screen.getByRole('region', { name: 'Alex' })
    expect(within(card).getByText(/no payslip documents attached/i)).toBeInTheDocument()
  })

  it("filters payslip documents to each member's own", () => {
    renderScreen({
      payslipDocuments: [
        makeDocument({ id: 'doc1', memberId: 'm1', paidOn: '2027-01-15' }),
        makeDocument({ id: 'doc2', memberId: 'other-member', paidOn: '2027-02-01' }),
      ],
      payslipSignedUrl: vi.fn(),
    })
    const card = screen.getByRole('region', { name: 'Alex' })
    expect(
      within(card).getByRole('button', { name: formatIsoDate('2027-01-15') }),
    ).toBeInTheDocument()
    expect(
      within(card).queryByRole('button', { name: formatIsoDate('2027-02-01') }),
    ).not.toBeInTheDocument()
  })

  it('accepts a members list narrowed to just id and name', () => {
    renderScreen({ members: [{ id: 'm1', name: 'Alex' }] })
    expect(screen.getByRole('region', { name: 'Alex' })).toBeInTheDocument()
  })
})
