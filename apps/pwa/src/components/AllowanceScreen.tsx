import { useState } from 'react'
import { Group, Progress, Stack, Text } from '@mantine/core'
import { addAmounts, amountIn, amountsOf, ZERO_AMOUNTS } from '@nest/plan'
import type { ActualSpend } from '../hooks/useActualSpend'
import type { BudgetLine, BudgetLineInput } from '../hooks/useBudgetLines'
import { useConfirmDelete } from '../hooks/useConfirmDelete'
import { useInlineEditing } from '../hooks/useInlineEditing'
import type { MemberAllowance } from '../hooks/useMemberAllowances'
import { useViewPeriod } from '../hooks/useViewPeriod'
import { allowanceChoices, allowanceName, toPlanAllowance } from '../lib/allowances'
import {
  activeBudgetLines,
  isBudgetLineOpen,
  upcomingStart,
  type BudgetLineRetirement,
} from '../lib/budgetLineLifespan'
import { resolveRoute, type LinkableGoal } from '../lib/budgetLineRoute'
import type { ExchangeRate } from '../lib/foreignPrice'
import { formatFrequency } from '../lib/frequency'
import { formatPer } from '../lib/money'
import { allowanceSpend, lineSpend, type BudgetSpendContext } from '../lib/spend'
import { ItemSpendLine } from './ActualSpend'
import { AddButton } from './AddButton'
import { BreakdownPageLayout } from './BreakdownPageLayout'
import { BudgetLineForm } from './BudgetLineForm'
import { BudgetLineItem } from './BudgetLineItem'
import { BudgetLineRetireForm } from './BudgetLineRetireForm'
import { EmptyState } from './EmptyState'
import { GroupSection } from './GroupSection'
import { MoneyText } from './MoneyText'
import { PeriodSwitch } from './PeriodSwitch'
import { RulesAction } from './RulesAction'
import type { SpendRulesTarget } from './SpendRulesModal'

interface AllowanceScreenProps {
  memberName: string
  allowance: MemberAllowance
  /**
   * The signed-in member's lines not yet retired; those drawn from their
   * allowance are listed, and those in today's plan count as drawn.
   */
  lines: BudgetLine[]
  /** The household's local day the lifespans are read on. */
  today: string
  /** The lines spending has counted toward, which stop rather than delete. */
  countedSpendIds?: ReadonlySet<string> | undefined
  goals: LinkableGoal[]
  accounts: { id: string; name: string }[]
  /** The rates a manual line may be priced in another currency at. */
  exchangeRates?: readonly ExchangeRate[] | undefined
  onCreate: (input: BudgetLineInput) => Promise<void>
  onUpdate: (id: string, input: BudgetLineInput) => Promise<void>
  onDelete: (id: string) => Promise<void>
  /** Stops budgeting for a line from a date. Omitted in planning mode. */
  onRetire?: ((id: string, retirement: BudgetLineRetirement) => Promise<void>) | undefined
  /** Changes a line from a date. Omitted in planning mode. */
  onChangeFrom?: ((id: string, day: string, input: BudgetLineInput) => Promise<void>) | undefined
  /** The actual spend over the current span of Spending's range; omitted shows the plan alone. */
  actual?: ActualSpend | undefined
  /** Every budget line, retired ones included, whose spend counts toward the allowance. */
  allLines?: BudgetLine[] | undefined
  /** Opens the allowance's or a drawn item's spend rules; omitted, as in planning mode, shows none. */
  onOpenRules?: ((rules: SpendRulesTarget) => void) | undefined
}

/**
 * The signed-in member's spending allowance and the items drawn from it: what
 * the allowance provides, how much is drawn and left, the actual spend against
 * it and each item when given, and add/edit/delete for each drawn item (Stop
 * budgeting in place of delete once spending has counted toward it, and Change
 * from a date on an edit; neither in planning mode). An item not yet started
 * is listed with its start day but not counted as drawn.
 * Reached from the allowance's card on the Budget tab.
 */
export function AllowanceScreen({
  memberName,
  allowance,
  lines,
  today,
  countedSpendIds = new Set(),
  goals,
  accounts,
  exchangeRates,
  onCreate,
  onUpdate,
  onDelete,
  onRetire,
  onChangeFrom,
  actual,
  allLines = lines,
  onOpenRules,
}: AllowanceScreenProps) {
  const context: BudgetSpendContext | null =
    actual?.periods != null
      ? {
          periods: actual.periods,
          byPeriod: actual.byPeriod,
          isCurrent: actual.isCurrent,
          today: actual.today,
        }
      : null
  const spend = context && allowanceSpend(context, allowance, allLines)
  const name = allowanceName(memberName)
  const planAllowance = toPlanAllowance(allowance)
  const activeLines = activeBudgetLines(lines, today)
  const choices = allowanceChoices(
    [{ name, allowance: planAllowance }],
    activeLines,
    allowance.member_id,
  )
  const allowanceNames = new Map([[allowance.member_id, name]])
  const drawnLines = lines.filter((line) => line.allowance_member_id === allowance.member_id)
  const period = useViewPeriod()
  const share = amountsOf(
    allowance.amount_cents,
    allowance.frequency,
    allowance.interval_count ?? undefined,
  )
  const inline = useInlineEditing<true>()
  const { editingId, adding } = inline
  // The line whose Stop budgeting form is open, exclusive with the add and edit forms.
  const [retiringId, setRetiringId] = useState<string | null>(null)
  const startAdding = () => {
    setRetiringId(null)
    inline.startAdding(true)
  }
  const startEditing = (id: string) => {
    setRetiringId(null)
    inline.startEditing(id)
  }
  const close = () => {
    setRetiringId(null)
    inline.close()
  }
  const { confirm, modal } = useConfirmDelete()
  const drawn = activeLines
    .filter((line) => line.allowance_member_id === allowance.member_id)
    .reduce(
      (total, line) =>
        addAmounts(
          total,
          amountsOf(line.amount_cents, line.frequency, line.interval_count ?? undefined),
        ),
      ZERO_AMOUNTS,
    )
  const shareCents = amountIn(share, period)
  const drawnCents = amountIn(drawn, period)

  return (
    <BreakdownPageLayout backTo="/budget" backLabel="Budget" title={name}>
      <PeriodSwitch />
      <Stack gap={6}>
        <Text size="sm" c="dimmed">
          <MoneyText cents={allowance.amount_cents} span /> {''}
          {formatFrequency(allowance.frequency, allowance.interval_count)} (
          {formatPer(period, shareCents)}). Items drawn from it count against it, not on top of it.
        </Text>
        <Progress
          value={
            share.fortnightlyCents === 0
              ? 0
              : Math.min(100, (drawn.fortnightlyCents / share.fortnightlyCents) * 100)
          }
          color="positive"
          size="sm"
          aria-label={`${name} drawn`}
        />
        <Group justify="space-between" wrap="nowrap" gap="xs">
          <Text size="xs" c="dimmed">
            Drawn {formatPer(period, drawnCents)} · Left{' '}
            {formatPer(period, Math.max(0, shareCents - drawnCents))}
          </Text>
          {onOpenRules && (
            <RulesAction
              name={name}
              onClick={() =>
                onOpenRules({
                  target: { kind: 'allowance', id: allowance.member_id },
                  title: `Rules for ${name}`,
                })
              }
            />
          )}
        </Group>
        {spend && <ItemSpendLine title={name} spend={spend} />}
      </Stack>

      <GroupSection title="Items" subtotalCents={drawnCents} period={period}>
        {drawnLines.length === 0 && !adding && (
          <EmptyState>Nothing drawn from your allowance yet.</EmptyState>
        )}
        {drawnLines.map((line) => {
          if (editingId === line.id) {
            return (
              <BudgetLineForm
                key={line.id}
                initial={line}
                goals={goals}
                accounts={accounts}
                allowances={choices}
                exchangeRates={exchangeRates}
                today={today}
                onSubmit={async (input) => {
                  await onUpdate(line.id, input)
                  close()
                }}
                onChangeFrom={
                  onChangeFrom &&
                  (async (day, input) => {
                    await onChangeFrom(line.id, day, input)
                    close()
                  })
                }
                onCancel={close}
              />
            )
          }
          if (retiringId === line.id && onRetire) {
            // An allowance item is never the household default.
            return (
              <BudgetLineRetireForm
                key={line.id}
                line={line}
                today={today}
                isDefaultFrom={() => false}
                defaultCandidates={() => []}
                onSubmit={async (retirement) => {
                  await onRetire(line.id, retirement)
                  close()
                }}
                onCancel={close}
              />
            )
          }
          const hasCountedSpend = countedSpendIds.has(line.id)
          return (
            <BudgetLineItem
              key={line.id}
              line={line}
              route={resolveRoute(line, goals, new Map(), allowanceNames)}
              startsOn={upcomingStart(line, today)}
              retiredOn={line.retired_on ?? undefined}
              spend={context && lineSpend(context, line)}
              onRules={
                onOpenRules &&
                (() =>
                  onOpenRules({
                    target: { kind: 'budget_line', id: line.id },
                    title: `Rules for ${line.name}`,
                  }))
              }
              onEdit={() => startEditing(line.id)}
              onDelete={
                hasCountedSpend
                  ? undefined
                  : () =>
                      confirm({
                        title: 'Delete budget item?',
                        itemLabel: line.name,
                        onConfirm: () => void onDelete(line.id),
                      })
              }
              onRetire={
                hasCountedSpend && onRetire && isBudgetLineOpen(line, today)
                  ? () => {
                      inline.close()
                      setRetiringId(line.id)
                    }
                  : undefined
              }
            />
          )
        })}
        {adding ? (
          <BudgetLineForm
            defaultGroup="discretionary"
            defaultAllowanceMemberId={allowance.member_id}
            goals={goals}
            accounts={accounts}
            allowances={choices}
            exchangeRates={exchangeRates}
            today={today}
            onSubmit={async (input) => {
              await onCreate(input)
              close()
            }}
            onCancel={close}
          />
        ) : (
          <AddButton label="Add allowance item" onClick={startAdding} />
        )}
      </GroupSection>
      {modal}
    </BreakdownPageLayout>
  )
}
