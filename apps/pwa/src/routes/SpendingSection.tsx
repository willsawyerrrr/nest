import { useState } from 'react'
import { LoadingScreen } from '../components/LoadingScreen'
import { usePlanningMode } from '../components/PlanningModeProvider'
import { SpendingScreen } from '../components/SpendingScreen'
import { SpendRulesModal, type SpendRulesTarget } from '../components/SpendRulesModal'
import { useActualSpend } from '../hooks/useActualSpend'
import { useBudgetLines } from '../hooks/useBudgetLines'
import { useCurrentMember } from '../hooks/useCurrentMember'
import { useDerivedAmounts } from '../hooks/useDerivedAmounts'
import { useMemberAllowances } from '../hooks/useMemberAllowances'
import { useMembers } from '../hooks/useMembers'
import { applyBreakdownAmounts } from '../lib/derivedBudget'

/** `/spending`: actual spend against the plan, by pay-cycle fortnight or calendar month, with each target's rules. */
export function SpendingSection() {
  const budgetLines = useBudgetLines()
  const { context, loading: derivedAmountsLoading } = useDerivedAmounts()
  const members = useMembers()
  const currentMember = useCurrentMember()
  const memberAllowances = useMemberAllowances()
  const actual = useActualSpend()
  const { active: planning } = usePlanningMode()
  const [rules, setRules] = useState<SpendRulesTarget | null>(null)

  if (
    budgetLines.loading ||
    derivedAmountsLoading ||
    members.loading ||
    memberAllowances.loading ||
    currentMember.loading
  ) {
    return <LoadingScreen />
  }

  return (
    <>
      <SpendingScreen
        lines={applyBreakdownAmounts(budgetLines.liveLines ?? [], context)}
        allLines={applyBreakdownAmounts(budgetLines.allLines ?? [], context)}
        today={budgetLines.today}
        members={members.members ?? []}
        allowances={memberAllowances.allowances ?? []}
        currentMemberId={currentMember.member?.id ?? null}
        actual={actual}
        // A sandboxed line may not exist yet, so planning mode offers no rules.
        onOpenRules={planning ? undefined : setRules}
      />
      {rules && <SpendRulesModal rules={rules} onClose={() => setRules(null)} />}
    </>
  )
}
