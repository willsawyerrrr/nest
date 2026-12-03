import { useState } from 'react'
import { Stack } from '@mantine/core'
import { configsByYear } from '@nest/tax'
import { EofyScreen, type EofyPayslipDocument } from '../components/EofyScreen'
import { EofyShareControl } from '../components/EofyShareControl'
import { HouseholdYearSummary } from '../components/HouseholdYearSummary'
import { LoadingScreen } from '../components/LoadingScreen'
import { useDeductionGroups } from '../hooks/useDeductionGroups'
import { useDeductionReceipts } from '../hooks/useDeductionReceipts'
import { useDeductions } from '../hooks/useDeductions'
import { useEquityExercises } from '../hooks/useEquityExercises'
import { useEquityGrants } from '../hooks/useEquityGrants'
import { useEquitySales } from '../hooks/useEquitySales'
import { useGoals } from '../hooks/useGoals'
import { useHelpDebts } from '../hooks/useHelpDebts'
import { useInflows } from '../hooks/useInflows'
import { useMembers } from '../hooks/useMembers'
import { useCurrentFinancialYear, useCurrentTaxConfig } from '../hooks/useNow'
import { usePayslips } from '../hooks/usePayslips'
import { useSavers } from '../hooks/useSavers'
import { useShareGrant } from '../hooks/useShareGrant'
import { useSuperContributions } from '../hooks/useSuperContributions'
import { useSuperProfiles } from '../hooks/useSuperProfiles'
import { useTaxProfiles } from '../hooks/useTaxProfiles'
import { useTrades } from '../hooks/useTrades'
import { paygWithheldFromRows, payslipCountByMember } from '../lib/payslips'
import {
  availableFinancialYears,
  estimateHouseholdTaxFromRows,
  helpPayoffByMember,
  projectedInterestIncomeInputs,
  superCapSummaryFromRows,
} from '../lib/tax'

export function EofySection() {
  const currentFinancialYear = useCurrentFinancialYear()
  const currentConfig = useCurrentTaxConfig()
  const [financialYear, setFinancialYear] = useState(currentFinancialYear)

  const { members, loading: membersLoading } = useMembers()
  const inflows = useInflows()
  const taxProfiles = useTaxProfiles(financialYear)
  const contributions = useSuperContributions(financialYear)
  const superProfiles = useSuperProfiles(financialYear)
  const helpDebts = useHelpDebts()
  const deductions = useDeductions(financialYear)
  const deductionGroups = useDeductionGroups(financialYear)
  const receipts = useDeductionReceipts()
  const payslips = usePayslips(financialYear)
  const goals = useGoals()
  const savers = useSavers()
  const trades = useTrades()
  const equityGrants = useEquityGrants()
  const equityExercises = useEquityExercises()
  const equitySales = useEquitySales()
  const shareGrant = useShareGrant()

  if (
    membersLoading ||
    inflows.loading ||
    taxProfiles.loading ||
    contributions.loading ||
    superProfiles.loading ||
    helpDebts.loading ||
    deductions.loading ||
    deductionGroups.loading ||
    receipts.loading ||
    payslips.loading ||
    goals.loading ||
    savers.loading ||
    trades.loading ||
    equityGrants.loading ||
    equityExercises.loading ||
    equitySales.loading ||
    !members
  ) {
    return <LoadingScreen />
  }

  // The selector is built from `configsByYear`, so a config should always be
  // resolvable; falling back to the current year's config is defensive only.
  const config = configsByYear[financialYear] ?? currentConfig
  const deductionRows = deductions.deductions ?? []
  // The selected year's payslips carry the tax actually withheld, which nets
  // against each member's liability so the balance this filing-prep view reports
  // is the real refund or bill — the same figure the Tax tab shows for the year.
  const payslipRows = payslips.payslips ?? []
  const estimate = estimateHouseholdTaxFromRows(
    inflows.inflows ?? [],
    taxProfiles.profiles ?? [],
    contributions.contributions ?? [],
    helpDebts.helpDebts ?? [],
    deductionRows,
    config,
    paygWithheldFromRows(payslipRows),
    members,
    projectedInterestIncomeInputs(goals.goals ?? [], savers.savers ?? [], members),
    trades.trades ?? [],
    {
      grants: equityGrants.grants ?? [],
      exercises: equityExercises.exercises ?? [],
      sales: equitySales.sales ?? [],
    },
  )
  const capSummaries = superCapSummaryFromRows(
    inflows.inflows ?? [],
    superProfiles.profiles ?? [],
    contributions.contributions ?? [],
    config,
    members,
  )
  const helpPayoff = helpPayoffByMember(
    estimate,
    helpDebts.helpDebts ?? [],
    config,
    currentFinancialYear,
  )

  // Receipts join on `deduction_id`, not `financial_year`, so the selected FY's
  // receipts are those belonging to a deduction already loaded for that FY.
  const deductionIds = new Set(deductionRows.map((deduction) => deduction.id))
  const receiptRows = (receipts.receipts ?? []).filter((receipt) =>
    deductionIds.has(receipt.deduction_id),
  )

  // Only slips with an attached document have anything for this section to link.
  const payslipDocuments: EofyPayslipDocument[] = payslipRows.flatMap((payslip) =>
    payslip.file_path
      ? [
          {
            id: payslip.id,
            memberId: payslip.member_id,
            paidOn: payslip.paid_on,
            filePath: payslip.file_path,
          },
        ]
      : [],
  )

  return (
    <Stack gap="md">
      <EofyShareControl
        status={shareGrant.status}
        financialYear={financialYear}
        availableFinancialYears={availableFinancialYears}
        onCreate={shareGrant.create}
        onRevoke={shareGrant.revoke}
      />
      <EofyScreen
        members={members}
        financialYear={financialYear}
        availableFinancialYears={availableFinancialYears}
        onFinancialYearChange={setFinancialYear}
        estimate={estimate}
        capSummaries={capSummaries}
        helpDebts={helpDebts.helpDebts ?? []}
        helpPayoff={helpPayoff}
        deductions={deductionRows}
        deductionGroups={deductionGroups.groups ?? []}
        payslipCounts={payslipCountByMember(payslipRows)}
        receipts={receiptRows}
        signedUrl={receipts.signedUrl}
        payslipDocuments={payslipDocuments}
        payslipSignedUrl={payslips.signedUrl}
        householdSection={
          <HouseholdYearSummary
            members={members}
            estimate={estimate}
            config={config}
            financialYear={financialYear}
          />
        }
      />
    </Stack>
  )
}
