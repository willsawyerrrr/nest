import { activeBudgetLineRows } from '@nest/household'
import { LoadingScreen } from '../components/LoadingScreen'
import { SplitsScreen } from '../components/SplitsScreen'
import { useAccountDirectory } from '../hooks/useAccountDirectory'
import { useBudgetLines } from '../hooks/useBudgetLines'
import { useGoals } from '../hooks/useGoals'
import { useMemberAllowances } from '../hooks/useMemberAllowances'
import { useMembers } from '../hooks/useMembers'
import { usePayAccount } from '../hooks/usePayAccount'
import { usePayCycle } from '../hooks/usePayCycle'
import { usePaySplits } from '../hooks/usePaySplits'
import { useSuperProfiles } from '../hooks/useSuperProfiles'
import { toAssignableAllowances } from '../lib/allowances'
import { linesEndingBefore } from '../lib/budgetLineLifespan'
import { superAccountIds } from '../lib/super'

export function SplitsSection() {
  const budgetLines = useBudgetLines()
  const goals = useGoals()
  const accounts = useAccountDirectory()
  const superProfiles = useSuperProfiles()
  const paySplits = usePaySplits()
  const payAccount = usePayAccount()
  const { nextPay } = usePayCycle()
  const members = useMembers()
  const memberAllowances = useMemberAllowances()

  if (
    budgetLines.loading ||
    goals.loading ||
    accounts.loading ||
    superProfiles.loading ||
    paySplits.loading ||
    payAccount.loading ||
    !nextPay ||
    members.loading ||
    memberAllowances.loading
  ) {
    return <LoadingScreen />
  }

  // Super-fund balance accounts are not spendable, so they are never split targets.
  const superIds = superAccountIds(superProfiles.profiles ?? [])
  return (
    <SplitsScreen
      accounts={(accounts.accounts ?? []).filter((account) => !superIds.has(account.id))}
      lines={activeBudgetLineRows(budgetLines.allLines ?? [], nextPay.day)}
      ending={linesEndingBefore(budgetLines.allLines ?? [], nextPay.day, budgetLines.today)}
      allowances={toAssignableAllowances(memberAllowances.allowances ?? [], members.members ?? [])}
      goals={goals.goals ?? []}
      configuredByAccount={paySplits.configuredByAccount}
      cadence={nextPay.cadence}
      payday={nextPay.payday}
      payAccountId={payAccount.payAccountId}
      onSetPayAccount={(id) => void payAccount.setPayAccount(id)}
      onConfirm={(id, split) => void paySplits.confirm(id, split)}
      onClear={(id) => void paySplits.clear(id)}
    />
  )
}
