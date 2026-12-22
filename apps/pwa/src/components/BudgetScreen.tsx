import { Stack, Text } from '@mantine/core'
import type { BudgetLine, BudgetLineInput } from '../hooks/useBudgetLines'
import type { MemberAllowance, MemberAllowanceInput } from '../hooks/useMemberAllowances'
import type { TemporaryItem, TemporaryItemInput } from '../hooks/useTemporaryItems'
import { allowanceChoices, allowanceName, toPlanAllowance } from '../lib/allowances'
import { activeBudgetLines, type BudgetLineRetirement } from '../lib/budgetLineLifespan'
import type { BudgetGroup } from '../lib/domain'
import type { ExchangeRate } from '../lib/foreignPrice'
import type { PromoteDraft } from '../lib/promoteDraft'
import { BudgetLineForm } from './BudgetLineForm'
import { BudgetLineList } from './BudgetLineList'
import type { DerivedLineValues } from './DerivedBudgetLineForm'
import { MemberAllowanceList } from './MemberAllowanceList'
import { PageSection } from './PageSection'
import { PeriodSwitch } from './PeriodSwitch'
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
  /** The rates a manual line may be priced in another currency at. */
  exchangeRates?: readonly ExchangeRate[] | undefined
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
}

/**
 * Presentational budget-line + temporary-item management: the plan alone, its
 * actual spend being the Spending screen's. Persistence lives in the caller.
 */
export function BudgetScreen({
  lines,
  today,
  countedSpendIds,
  isDefaultFrom,
  goals,
  accounts,
  exchangeRates,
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
}: BudgetScreenProps) {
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
      <PeriodSwitch />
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
            exchangeRates={exchangeRates}
            today={today}
            onSubmit={async (input) => {
              await onCreateLine(input)
              onPromoteConsumed?.()
            }}
            onCancel={() => onPromoteConsumed?.()}
          />
        </Stack>
      )}
      <BudgetLineList
        lines={lines}
        today={today}
        countedSpendIds={countedSpendIds}
        isDefaultFrom={isDefaultFrom}
        goals={goals}
        accounts={accounts}
        exchangeRates={exchangeRates}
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
