import { useState } from 'react'
import { BudgetScreen } from '../components/BudgetScreen'
import { LoadingScreen } from '../components/LoadingScreen'
import { usePlanningMode } from '../components/PlanningModeProvider'
import { useAccountDirectory } from '../hooks/useAccountDirectory'
import { useBudgetLineLifespans } from '../hooks/useBudgetLineLifespans'
import { useBudgetLines } from '../hooks/useBudgetLines'
import { useCurrentMember } from '../hooks/useCurrentMember'
import { useDerivedAmounts } from '../hooks/useDerivedAmounts'
import { useDerivedLineEditor } from '../hooks/useDerivedLineEditor'
import { useExchangeRates } from '../hooks/useExchangeRates'
import { useGoals } from '../hooks/useGoals'
import { useMemberAllowances } from '../hooks/useMemberAllowances'
import { useMembers } from '../hooks/useMembers'
import { useSuperProfiles } from '../hooks/useSuperProfiles'
import { useTemporaryItems } from '../hooks/useTemporaryItems'
import { isDefaultBudgetLineFrom } from '../lib/budgetLineLifespan'
import { applyBreakdownAmounts } from '../lib/derivedBudget'
import { takeBudgetDraft } from '../lib/promoteDraft'
import { superAccountIds } from '../lib/super'

export function BudgetSection() {
  const budgetLines = useBudgetLines()
  const lifespans = useBudgetLineLifespans()
  const temporaryItems = useTemporaryItems()
  const goals = useGoals()
  const exchangeRates = useExchangeRates()
  const { breakdowns, context, loading: derivedAmountsLoading } = useDerivedAmounts()
  const accounts = useAccountDirectory()
  const superProfiles = useSuperProfiles()
  const members = useMembers()
  const currentMember = useCurrentMember()
  const memberAllowances = useMemberAllowances()
  // A wishlist item promoted from the Wishlist tab, picked up once on mount.
  const [promoteDraft, setPromoteDraft] = useState(takeBudgetDraft)

  const handleUpdateDerivedLine = useDerivedLineEditor({
    lines: budgetLines.liveLines,
    updateBreakdown: breakdowns.update,
    updateLine: budgetLines.update,
  })

  // A derived line's edit writes its breakdown or gift row — real data the
  // sandbox does not cover, and which cannot reflow without the DB trigger. In
  // planning mode those lines are read-only; only manual lines stay editable.
  // Stopping and changing an item from a date are real, dated changes, so
  // planning mode offers neither.
  const { active: planning } = usePlanningMode()

  if (
    budgetLines.loading ||
    lifespans.loading ||
    temporaryItems.loading ||
    goals.loading ||
    derivedAmountsLoading ||
    accounts.loading ||
    superProfiles.loading ||
    members.loading ||
    memberAllowances.loading ||
    currentMember.loading
  ) {
    return <LoadingScreen />
  }

  // Super-fund balance accounts are not spendable, so they cannot fund a line.
  const superIds = superAccountIds(superProfiles.profiles ?? [])
  return (
    <BudgetScreen
      lines={applyBreakdownAmounts(budgetLines.liveLines ?? [], context)}
      today={budgetLines.today}
      countedSpendIds={lifespans.countedSpendIds}
      isDefaultFrom={(id, day) => isDefaultBudgetLineFrom(lifespans.defaultHistory, id, day)}
      goals={(goals.goals ?? []).map((g) => ({
        id: g.id,
        name: g.name,
        linkedAccountId: g.linked_account_id,
      }))}
      accounts={(accounts.accounts ?? [])
        .filter((account) => !superIds.has(account.id))
        .map((account) => ({ id: account.id, name: account.name }))}
      exchangeRates={exchangeRates}
      breakdowns={(breakdowns.breakdowns ?? []).map((breakdown) => ({
        id: breakdown.id,
        name: breakdown.name,
        line_group: breakdown.line_group,
      }))}
      temporaryItems={temporaryItems.items ?? []}
      members={members.members ?? []}
      allowances={memberAllowances.allowances ?? []}
      currentMemberId={currentMember.member?.id ?? null}
      onUpdateAllowance={memberAllowances.update}
      onCreateLine={budgetLines.create}
      onUpdateLine={budgetLines.update}
      onUpdateDerivedLine={planning ? undefined : handleUpdateDerivedLine}
      onDeleteLine={budgetLines.remove}
      onRetireLine={planning ? undefined : lifespans.retire}
      onChangeLineFrom={planning ? undefined : lifespans.changeFrom}
      onCreateItem={temporaryItems.create}
      onUpdateItem={temporaryItems.update}
      onDeleteItem={temporaryItems.remove}
      promoteDraft={promoteDraft}
      onPromoteConsumed={() => setPromoteDraft(null)}
    />
  )
}
