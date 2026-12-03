import { LoadingScreen } from '../components/LoadingScreen'
import { usePlanningMode } from '../components/PlanningModeProvider'
import { TaxEstimateView } from '../components/TaxEstimateView'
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
import { useSuperContributions } from '../hooks/useSuperContributions'
import { useSuperProfiles } from '../hooks/useSuperProfiles'
import { useTaxProfiles } from '../hooks/useTaxProfiles'
import { useTrades } from '../hooks/useTrades'
import { memberName } from '../lib/members'
import { paygWithheldFromRows } from '../lib/payslips'
import {
  estimateHouseholdTaxFromRows,
  helpPayoffByMember,
  projectedInterestIncomeInputs,
  superCapSummaryFromRows,
} from '../lib/tax'

export function TaxSection() {
  const currentFinancialYear = useCurrentFinancialYear()
  const config = useCurrentTaxConfig()
  const { active: planning } = usePlanningMode()
  const { members, loading: membersLoading } = useMembers()
  const inflows = useInflows()
  const taxProfiles = useTaxProfiles()
  const contributions = useSuperContributions()
  const superProfiles = useSuperProfiles()
  const helpDebts = useHelpDebts()
  const deductions = useDeductions()
  const payslips = usePayslips()
  const goals = useGoals()
  const savers = useSavers()
  const trades = useTrades()
  const equityGrants = useEquityGrants()
  const equityExercises = useEquityExercises()
  const equitySales = useEquitySales()

  if (
    membersLoading ||
    inflows.loading ||
    taxProfiles.loading ||
    contributions.loading ||
    superProfiles.loading ||
    helpDebts.loading ||
    deductions.loading ||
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

  const saverRows = savers.savers ?? []
  const equity = {
    grants: equityGrants.grants ?? [],
    exercises: equityExercises.exercises ?? [],
    sales: equitySales.sales ?? [],
  }
  // A goal modelling an interest rate adds projected savings interest to the
  // estimate as assessable `other` income, attributed by its linked saver's
  // ownership (else split across the household).
  const interestIncomes = projectedInterestIncomeInputs(goals.goals ?? [], saverRows, members)
  const projectedInterestCentsByMember = new Map<string, number>()
  for (const income of interestIncomes) {
    projectedInterestCentsByMember.set(
      income.memberId,
      (projectedInterestCentsByMember.get(income.memberId) ?? 0) + (income.amountCents ?? 0),
    )
  }
  // Actual withholding from this year's payslips nets against each member's
  // estimated liability, turning it into a refund or an amount owing. With no
  // payslips the map is empty and every figure is the bare estimate.
  const estimate = estimateHouseholdTaxFromRows(
    inflows.inflows ?? [],
    taxProfiles.profiles ?? [],
    contributions.contributions ?? [],
    helpDebts.helpDebts ?? [],
    deductions.deductions ?? [],
    config,
    paygWithheldFromRows(payslips.payslips ?? []),
    members,
    interestIncomes,
    trades.trades ?? [],
    equity,
  )
  const capSummaries = superCapSummaryFromRows(
    inflows.inflows ?? [],
    superProfiles.profiles ?? [],
    contributions.contributions ?? [],
    config,
    members,
  )
  const concessionalCapCentsByMember = new Map(
    [...capSummaries].map(([memberId, summary]) => [memberId, summary.concessionalCapCents]),
  )
  const helpPayoff = helpPayoffByMember(
    estimate,
    helpDebts.helpDebts ?? [],
    config,
    currentFinancialYear,
  )

  // The same estimate from the real inflows, so each card can show what the
  // sandbox's inflow edits move. Everything else feeding the estimate is
  // unsandboxed, so only the inflow list is swapped.
  const baseline = planning
    ? estimateHouseholdTaxFromRows(
        inflows.baselineInflows ?? [],
        taxProfiles.profiles ?? [],
        contributions.contributions ?? [],
        helpDebts.helpDebts ?? [],
        deductions.deductions ?? [],
        config,
        paygWithheldFromRows(payslips.payslips ?? []),
        members,
        projectedInterestIncomeInputs(goals.baselineGoals ?? [], saverRows, members),
        trades.trades ?? [],
        equity,
      )
    : undefined

  return (
    <TaxEstimateView
      estimate={estimate}
      {...(baseline && { baseline })}
      financialYear={taxProfiles.financialYear}
      memberName={(id) => memberName(members, id)}
      config={config}
      concessionalCapCentsByMember={concessionalCapCentsByMember}
      helpPayoff={helpPayoff}
      projectedInterestCentsByMember={projectedInterestCentsByMember}
    />
  )
}
