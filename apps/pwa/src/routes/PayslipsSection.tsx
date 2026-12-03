import { LoadingScreen } from '../components/LoadingScreen'
import { PayslipsScreen } from '../components/PayslipsScreen'
import { useDeductions } from '../hooks/useDeductions'
import { useHelpDebts } from '../hooks/useHelpDebts'
import { useInflows } from '../hooks/useInflows'
import { useMembers } from '../hooks/useMembers'
import { useCurrentTaxConfig } from '../hooks/useNow'
import { usePayslipLines } from '../hooks/usePayslipLines'
import { usePayslips } from '../hooks/usePayslips'
import { useSalaryCredits } from '../hooks/useSalaryCredits'
import { useSuperContributions } from '../hooks/useSuperContributions'
import { useTaxProfiles } from '../hooks/useTaxProfiles'
import { estimateHouseholdTaxFromRows } from '../lib/tax'

export function PayslipsSection() {
  const config = useCurrentTaxConfig()
  const { members, loading: membersLoading } = useMembers()
  const inflows = useInflows()
  const payslips = usePayslips()
  const payslipLines = usePayslipLines()
  const taxProfiles = useTaxProfiles()
  const contributions = useSuperContributions()
  const helpDebts = useHelpDebts()
  const deductions = useDeductions()
  const salaryCredits = useSalaryCredits(payslips.financialYear)

  if (
    membersLoading ||
    inflows.loading ||
    payslips.loading ||
    payslipLines.loading ||
    taxProfiles.loading ||
    contributions.loading ||
    helpDebts.loading ||
    deductions.loading ||
    salaryCredits.loading ||
    !members
  ) {
    return <LoadingScreen />
  }

  // The estimate supplies each member's annual tax and concessional super, which
  // the per-period withholding and super expectations are prorated from.
  const estimate = estimateHouseholdTaxFromRows(
    inflows.inflows ?? [],
    taxProfiles.profiles ?? [],
    contributions.contributions ?? [],
    helpDebts.helpDebts ?? [],
    deductions.deductions ?? [],
    config,
    undefined,
    members,
  )

  return (
    <PayslipsScreen
      members={members}
      payslips={payslips.payslips ?? []}
      lines={payslipLines.lines ?? []}
      inflows={inflows.inflows ?? []}
      credits={salaryCredits.credits ?? []}
      financialYear={payslips.financialYear}
      estimate={estimate}
      config={config}
      attachments={payslips.attachments}
      // A slip and its lines go in one transaction, under the id the submission
      // carries, so adding a slip and editing one take the very same path.
      onCreate={payslips.save}
      onUpdate={(_id, submission) => payslips.save(submission)}
      onDelete={payslips.remove}
      signedUrl={payslips.signedUrl}
    />
  )
}
