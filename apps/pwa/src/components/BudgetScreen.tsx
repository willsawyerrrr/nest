import { Stack, Text } from '@mantine/core'
import type { ActualSpend } from '../hooks/useActualSpend'
import type { BudgetLine, BudgetLineInput } from '../hooks/useBudgetLines'
import type { MemberAllowance, MemberAllowanceInput } from '../hooks/useMemberAllowances'
import type { TemporaryItem, TemporaryItemInput } from '../hooks/useTemporaryItems'
import { allowanceChoices, allowanceName, toPlanAllowance } from '../lib/allowances'
import { activeBudgetLines, type BudgetLineRetirement } from '../lib/budgetLineLifespan'
import type { BudgetGroup } from '../lib/domain'
import type { PromoteDraft } from '../lib/promoteDraft'
import {
  allowanceSpend,
  groupSpendOf,
  lineSpend,
  notBudgetedSpend,
  overlaps,
  viewedSubtotal,
  type BudgetSpendContext,
} from '../lib/spend'
import { ActualSpendBar } from './ActualSpend'
import { BudgetLineForm } from './BudgetLineForm'
import { BudgetLineList, type BudgetLineSpend } from './BudgetLineList'
import type { DerivedLineValues } from './DerivedBudgetLineForm'
import { MemberAllowanceList } from './MemberAllowanceList'
import { PageSection } from './PageSection'
import type { SpendRulesTarget } from './SpendRulesModal'
import { TemporaryItemList } from './TemporaryItemList'

interface BudgetScreenProps {
  /** The lines not yet retired, including those not yet started. */
  lines: BudgetLine[]
  /** The household's local day the lifespans are read on. */
  today: string
  /** The lines spending has counted toward, which stop rather than delete. */
  countedSpendIds?: ReadonlySet<string> | undefined
  /** Whether the line `id` is the household default on `day` or later. */
  isDefaultFrom?: ((id: string, day: string) => boolean) | undefined
  goals: { id: string; name: string; linkedAccountId?: string | null }[]
  accounts: { id: string; name: string }[]
  /** The household's generic breakdowns, naming the tap-through link on each derived line and seeding its editor. */
  breakdowns: { id: string; name: string; line_group: BudgetGroup }[]
  temporaryItems: TemporaryItem[]
  /** The household's members, each of whom can have a spending allowance. */
  members: { id: string; name: string }[]
  allowances: MemberAllowance[]
  /** The signed-in member: the only one who can see or draw items from an allowance (their own). */
  currentMemberId: string | null
  onUpdateAllowance: (id: string, input: MemberAllowanceInput) => Promise<void>
  onCreateLine: (input: BudgetLineInput) => Promise<void>
  onUpdateLine: (id: string, input: BudgetLineInput) => Promise<void>
  /**
   * Saves a derived line's edit, fanning the name/group to its breakdown and the
   * funding account to the line. Omitted in planning mode, where a derived line —
   * whose edit writes real breakdown/gift data — is read-only.
   */
  onUpdateDerivedLine?: ((lineId: string, values: DerivedLineValues) => Promise<void>) | undefined
  onDeleteLine: (id: string) => Promise<void>
  /** Stops budgeting for a line from a date. Omitted in planning mode. */
  onRetireLine?: ((id: string, retirement: BudgetLineRetirement) => Promise<void>) | undefined
  /** Changes a line from a date. Omitted in planning mode. */
  onChangeLineFrom?:
    ((id: string, day: string, input: BudgetLineInput) => Promise<void>) | undefined
  onCreateItem: (input: TemporaryItemInput) => Promise<void>
  onUpdateItem: (id: string, input: TemporaryItemInput) => Promise<void>
  onDeleteItem: (id: string) => Promise<void>
  /** A wishlist item promoted to a budget line: opens a prefilled add form above the list. */
  promoteDraft?: PromoteDraft | null
  /** Called once the promoted draft has been saved or dismissed, to clear it. */
  onPromoteConsumed?: () => void
  /** The actual spend over the fortnight shown; omitted shows the plan alone. */
  actual?: ActualSpend | undefined
  /**
   * Every budget line, retired and not yet started included: an earlier
   * fortnight lists the lines in the plan during it, and spend counts toward
   * them all.
   */
  allLines?: BudgetLine[] | undefined
  /** Opens a target's spend rules; omitted, as in planning mode, shows no rules controls. */
  onOpenRules?: ((rules: SpendRulesTarget) => void) | undefined
}

/** Presentational budget-line + temporary-item management. Persistence lives in the caller. */
export function BudgetScreen({
  lines,
  today,
  countedSpendIds,
  isDefaultFrom,
  goals,
  accounts,
  breakdowns,
  temporaryItems,
  members,
  allowances,
  currentMemberId,
  onUpdateAllowance,
  onCreateLine,
  onUpdateLine,
  onUpdateDerivedLine,
  onDeleteLine,
  onRetireLine,
  onChangeLineFrom,
  onCreateItem,
  onUpdateItem,
  onDeleteItem,
  promoteDraft,
  onPromoteConsumed,
  actual,
  allLines = lines,
  onOpenRules,
}: BudgetScreenProps) {
  const context: BudgetSpendContext | null =
    actual?.periods != null
      ? {
          periods: actual.periods,
          byPeriod: actual.byPeriod,
          isCurrent: actual.isCurrent,
          today: actual.today,
        }
      : null
  const viewing = context && !context.isCurrent ? context.periods.fortnight : null
  const listed = viewing ? allLines.filter((line) => overlaps(line, viewing)) : lines
  const spend: BudgetLineSpend | undefined = context
    ? {
        line: (line) => lineSpend(context, line),
        group: (group, planned) =>
          groupSpendOf(
            context,
            group,
            planned,
            allLines,
            allowances.map((allowance) => allowance.member_id),
          ),
      }
    : undefined
  const drawable = allowances.flatMap((allowance) => {
    const member = members.find((candidate) => candidate.id === allowance.member_id)
    return member
      ? [{ name: allowanceName(member.name), allowance: toPlanAllowance(allowance) }]
      : []
  })
  // Only the lines in today's plan draw on an allowance.
  const activeLines = activeBudgetLines(lines, today)
  const choices = allowanceChoices(drawable, activeLines, currentMemberId)
  return (
    <PageSection title="Budget">
      {promoteDraft && (
        <Stack gap="xs">
          <Text size="sm" c="dimmed">
            New budget item from your wishlist item “{promoteDraft.name}”. Pick a frequency for the
            amount, adjust, and save it — or cancel to leave the wishlist item as it is.
          </Text>
          <BudgetLineForm
            draft={promoteDraft}
            defaultGroup="discretionary"
            goals={goals}
            accounts={accounts}
            allowances={choices}
            today={today}
            onSubmit={async (input) => {
              await onCreateLine(input)
              onPromoteConsumed?.()
            }}
            onCancel={() => onPromoteConsumed?.()}
          />
        </Stack>
      )}
      {actual && (
        <ActualSpendBar
          period={actual.periods?.fortnight ?? null}
          isCurrent={actual.isCurrent}
          notBudgeted={context && notBudgetedSpend(context)}
          failed={actual.failed}
          onPrevious={actual.previous}
          onNext={actual.next}
          onNotBudgetedRules={
            onOpenRules &&
            (() => onOpenRules({ target: { kind: 'not_budgeted' }, title: 'Not budgeted rules' }))
          }
        />
      )}
      <BudgetLineList
        lines={listed}
        today={today}
        countedSpendIds={countedSpendIds}
        isDefaultFrom={isDefaultFrom}
        spend={spend}
        subtotalFor={
          viewing ? (group) => viewedSubtotal(group, viewing, listed, allowances) : undefined
        }
        isLive={(line) => line.retired_on === null || (context?.today ?? '') < line.retired_on}
        onRules={
          onOpenRules &&
          ((line) =>
            onOpenRules({
              target: { kind: 'budget_line', id: line.id },
              title: `Rules for ${line.name}`,
            }))
        }
        goals={goals}
        accounts={accounts}
        allowances={drawable}
        ownAllowanceMemberId={currentMemberId}
        discretionaryHeader={
          <MemberAllowanceList
            members={members}
            allowances={allowances}
            currentMemberId={currentMemberId}
            lines={activeLines}
            accounts={accounts}
            onUpdate={onUpdateAllowance}
            onRules={
              onOpenRules &&
              ((memberId, name) =>
                onOpenRules({
                  target: { kind: 'allowance', id: memberId },
                  title: `Rules for ${name}`,
                }))
            }
            spendOf={
              context
                ? (memberId) => {
                    const allowance = allowances.find((row) => row.member_id === memberId)
                    return allowance ? allowanceSpend(context, allowance, allLines) : null
                  }
                : undefined
            }
          />
        }
        breakdowns={breakdowns}
        onCreate={onCreateLine}
        onUpdate={onUpdateLine}
        onUpdateDerivedLine={onUpdateDerivedLine}
        onDelete={(id) => void onDeleteLine(id)}
        onRetire={onRetireLine}
        onChangeFrom={onChangeLineFrom}
      />
      <TemporaryItemList
        items={temporaryItems}
        onCreate={onCreateItem}
        onUpdate={onUpdateItem}
        onDelete={(id) => void onDeleteItem(id)}
      />
    </PageSection>
  )
}
