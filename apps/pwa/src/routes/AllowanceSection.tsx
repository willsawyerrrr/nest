import { useState } from 'react'
import { Navigate } from 'react-router-dom'
import { AllowanceScreen } from '../components/AllowanceScreen'
import { LoadingScreen } from '../components/LoadingScreen'
import { usePlanningMode } from '../components/PlanningModeProvider'
import { SpendRulesModal, type SpendRulesTarget } from '../components/SpendRulesModal'
import { useAccountDirectory } from '../hooks/useAccountDirectory'
import { useActualSpend } from '../hooks/useActualSpend'
import { useBudgetLineLifespans } from '../hooks/useBudgetLineLifespans'
import { useBudgetLines } from '../hooks/useBudgetLines'
import { useCurrentMember } from '../hooks/useCurrentMember'
import { useExchangeRates } from '../hooks/useExchangeRates'
import { useGoals } from '../hooks/useGoals'
import { useMemberAllowances } from '../hooks/useMemberAllowances'
import { useSuperProfiles } from '../hooks/useSuperProfiles'
import { superAccountIds } from '../lib/super'

export function AllowanceSection() {
  const budgetLines = useBudgetLines()
  const lifespans = useBudgetLineLifespans()
  // Stopping and changing an item from a date are real, dated changes, so
  // planning mode offers neither.
  const { active: planning } = usePlanningMode()
  const goals = useGoals()
  const exchangeRates = useExchangeRates()
  const accounts = useAccountDirectory()
  const superProfiles = useSuperProfiles()
  const memberAllowances = useMemberAllowances()
  const currentMember = useCurrentMember()
  const actual = useActualSpend()
  const [rules, setRules] = useState<SpendRulesTarget | null>(null)

  if (
    budgetLines.loading ||
    lifespans.loading ||
    goals.loading ||
    accounts.loading ||
    superProfiles.loading ||
    memberAllowances.loading ||
    currentMember.loading
  ) {
    return <LoadingScreen />
  }

  const member = currentMember.member
  const allowance = (memberAllowances.allowances ?? []).find(
    (candidate) => candidate.member_id === member?.id,
  )
  if (!member || !allowance) {
    return <Navigate to="/budget" replace />
  }

  const superIds = superAccountIds(superProfiles.profiles ?? [])
  return (
    <>
      <AllowanceScreen
        memberName={member.name}
        allowance={allowance}
        lines={budgetLines.liveLines ?? []}
        today={budgetLines.today}
        countedSpendIds={lifespans.countedSpendIds}
        goals={(goals.goals ?? []).map((g) => ({
          id: g.id,
          name: g.name,
          linkedAccountId: g.linked_account_id,
          maybuy_status: g.maybuy_status,
        }))}
        accounts={(accounts.accounts ?? [])
          .filter((account) => !superIds.has(account.id))
          .map((account) => ({ id: account.id, name: account.name }))}
        exchangeRates={exchangeRates}
        onCreate={budgetLines.create}
        onUpdate={budgetLines.update}
        onDelete={budgetLines.remove}
        onRetire={planning ? undefined : lifespans.retire}
        onKeep={planning ? undefined : lifespans.keep}
        onChangeFrom={planning ? undefined : lifespans.changeFrom}
        actual={actual}
        allLines={budgetLines.allLines ?? []}
        onOpenRules={planning ? undefined : setRules}
      />
      {rules && <SpendRulesModal rules={rules} onClose={() => setRules(null)} />}
    </>
  )
}
