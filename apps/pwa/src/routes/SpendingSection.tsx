import { useMemo, useState } from 'react'
import { LoadingScreen } from '../components/LoadingScreen'
import { usePlanningMode } from '../components/PlanningModeProvider'
import { SpendingScreen } from '../components/SpendingScreen'
import { SpendRulesModal, type SpendRulesTarget } from '../components/SpendRulesModal'
import { useActualSpend } from '../hooks/useActualSpend'
import { useBreakdowns } from '../hooks/useBreakdowns'
import { useBudgetLines } from '../hooks/useBudgetLines'
import { useCurrentMember } from '../hooks/useCurrentMember'
import { useGifts } from '../hooks/useGifts'
import { useMemberAllowances } from '../hooks/useMemberAllowances'
import { useMembers } from '../hooks/useMembers'
import { derivedAmountContext } from '../lib/breakdowns'
import { applyBreakdownAmounts } from '../lib/derivedBudget'

/** `/spending`: actual spend against the plan, by pay-cycle fortnight, with each target's rules. */
export function SpendingSection() {
  const budgetLines = useBudgetLines()
  const gifts = useGifts()
  const breakdowns = useBreakdowns()
  const members = useMembers()
  const currentMember = useCurrentMember()
  const memberAllowances = useMemberAllowances()
  const actual = useActualSpend()
  const { active: planning } = usePlanningMode()
  const [rules, setRules] = useState<SpendRulesTarget | null>(null)

  const context = useMemo(
    () =>
      derivedAmountContext(
        breakdowns.breakdowns ?? [],
        breakdowns.items ?? [],
        gifts.budgets ?? [],
        gifts.recipients ?? [],
        gifts.discretionaryBudget,
      ),
    [
      breakdowns.breakdowns,
      breakdowns.items,
      gifts.budgets,
      gifts.recipients,
      gifts.discretionaryBudget,
    ],
  )

  if (
    budgetLines.loading ||
    gifts.loading ||
    breakdowns.loading ||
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
