import { useMemo, useState } from 'react'
import { BudgetScreen } from '../components/BudgetScreen'
import { LoadingScreen } from '../components/LoadingScreen'
import { usePlanningMode } from '../components/PlanningModeProvider'
import { SpendRulesModal, type SpendRulesTarget } from '../components/SpendRulesModal'
import { useAccountDirectory } from '../hooks/useAccountDirectory'
import { useActualSpend } from '../hooks/useActualSpend'
import { useBreakdowns } from '../hooks/useBreakdowns'
import { useBudgetLineLifespans } from '../hooks/useBudgetLineLifespans'
import { useBudgetLines } from '../hooks/useBudgetLines'
import { useCurrentMember } from '../hooks/useCurrentMember'
import { useDerivedLineEditor } from '../hooks/useDerivedLineEditor'
import { useGifts } from '../hooks/useGifts'
import { useGoals } from '../hooks/useGoals'
import { useMemberAllowances } from '../hooks/useMemberAllowances'
import { useMembers } from '../hooks/useMembers'
import { useSuperProfiles } from '../hooks/useSuperProfiles'
import { useTemporaryItems } from '../hooks/useTemporaryItems'
import { derivedAmountContext } from '../lib/breakdowns'
import { isDefaultBudgetLineFrom } from '../lib/budgetLineLifespan'
import { applyBreakdownAmounts } from '../lib/derivedBudget'
import { takeBudgetDraft } from '../lib/promoteDraft'
import { superAccountIds } from '../lib/super'

export function BudgetSection() {
  const budgetLines = useBudgetLines()
  const lifespans = useBudgetLineLifespans()
  const temporaryItems = useTemporaryItems()
  const goals = useGoals()
  const gifts = useGifts()
  const breakdowns = useBreakdowns()
  const accounts = useAccountDirectory()
  const superProfiles = useSuperProfiles()
  const members = useMembers()
  const currentMember = useCurrentMember()
  const memberAllowances = useMemberAllowances()
  const actual = useActualSpend()
  // A wishlist item promoted from the Wishlist tab, picked up once on mount.
  const [promoteDraft, setPromoteDraft] = useState(takeBudgetDraft)
  const [rules, setRules] = useState<SpendRulesTarget | null>(null)

  const giftBudgets = useMemo(() => gifts.budgets ?? [], [gifts.budgets])
  const giftRecipients = useMemo(() => gifts.recipients ?? [], [gifts.recipients])
  const giftDiscretionaryBudget = gifts.discretionaryBudget
  const breakdownRows = useMemo(() => breakdowns.breakdowns ?? [], [breakdowns.breakdowns])
  const breakdownItems = useMemo(() => breakdowns.items ?? [], [breakdowns.items])
  const context = useMemo(
    () =>
      derivedAmountContext(
        breakdownRows,
        breakdownItems,
        giftBudgets,
        giftRecipients,
        giftDiscretionaryBudget,
      ),
    [breakdownRows, breakdownItems, giftBudgets, giftRecipients, giftDiscretionaryBudget],
  )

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
    gifts.loading ||
    breakdowns.loading ||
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
    <>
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
        breakdowns={breakdownRows.map((breakdown) => ({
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
        actual={actual}
        allLines={applyBreakdownAmounts(budgetLines.allLines ?? [], context)}
        // A sandboxed line may not exist yet, so planning mode offers no rules.
        onOpenRules={planning ? undefined : setRules}
      />
      {rules && <SpendRulesModal rules={rules} onClose={() => setRules(null)} />}
    </>
  )
}
