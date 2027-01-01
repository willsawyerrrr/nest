import { Link } from 'react-router-dom'
import { Anchor, Group, Stack, Text } from '@mantine/core'
import { IconChevronRight } from '@tabler/icons-react'
import { amountIn, budgetOverview } from '@nest/plan'
import type { ActualSpend } from '../hooks/useActualSpend'
import type { BudgetLine } from '../hooks/useBudgetLines'
import type { MemberAllowance } from '../hooks/useMemberAllowances'
import { allowanceName, toPlanAllowance, toPlanBudgetLine } from '../lib/allowances'
import { BUDGET_GROUPS } from '../lib/budgetGroups'
import { lifespanNote, withoutUpcomingChanges } from '../lib/budgetLineLifespan'
import { visibleBudgetLines } from '../lib/budgetLineSort'
import { isManagedInUp } from '../lib/managedInUp'
import {
  allowanceSpend,
  groupSpendOf,
  lineSpend,
  notBudgetedSpend,
  overlaps,
  viewedSubtotal,
  type BudgetSpendContext,
  type ItemSpend,
} from '../lib/spend'
import { rangeNoun } from '../lib/viewPeriod'
import { ActualSpendBar, ItemSpendLine } from './ActualSpend'
import { BudgetLineFilters, useBudgetLineFilters } from './BudgetLineFilters'
import { EmptyState } from './EmptyState'
import { GroupSection } from './GroupSection'
import { ListRow } from './ListRow'
import { PageSection } from './PageSection'
import { RulesAction } from './RulesAction'
import type { SpendRulesTarget } from './SpendRulesModal'

interface SpendingScreenProps {
  /** The lines not yet retired, including those not yet started. */
  lines: BudgetLine[]
  /**
   * Every budget line, retired and not yet started included: an earlier
   * span lists the lines in the plan during it, and spend counts toward
   * them all.
   */
  allLines: BudgetLine[]
  /** The household's local day the lifespans are read on. */
  today: string
  members: { id: string; name: string }[]
  allowances: MemberAllowance[]
  /** The signed-in member: only their own allowance opens Allowance and takes rules. */
  currentMemberId: string | null
  /** The actual spend over the pay-cycle period or calendar month shown. */
  actual: ActualSpend
  /** Opens a target's spend rules; omitted, as in planning mode, shows no rules controls. */
  onOpenRules?: ((rules: SpendRulesTarget) => void) | undefined
}

/**
 * Actual spend against the plan for the pay-cycle period or calendar month
 * shown: each group its spend over it, each item and allowance its spend over its own
 * cadence and the year to date, beside Not budgeted's total and each target's
 * spend rules. An earlier span lists the items in the plan then. The plan
 * itself is edited on Budget.
 */
export function SpendingScreen({
  lines,
  allLines,
  today,
  members,
  allowances,
  currentMemberId,
  actual,
  onOpenRules,
}: SpendingScreenProps) {
  const planPeriod = actual.range === 'calendar-month' ? 'monthly' : actual.cadence
  const noun = rangeNoun(actual.range, actual.cadence)
  const filters = useBudgetLineFilters()
  const { search } = filters
  const searching = search !== ''
  const context: BudgetSpendContext | null = actual.periods && {
    periods: actual.periods,
    byPeriod: actual.byPeriod,
    isCurrent: actual.isCurrent,
    today: actual.today,
  }
  const viewing = context && !context.isCurrent ? context.periods.shown : null
  const listed = viewing
    ? allLines.filter((line) => overlaps(line, viewing))
    : withoutUpcomingChanges(lines, today)
  const planOf = (rows: BudgetLine[]) => {
    const { groupAmounts } = budgetOverview(
      rows.map(toPlanBudgetLine),
      allowances.map(toPlanAllowance),
      today,
    )
    return (group: BudgetLine['line_group']) =>
      viewing
        ? viewedSubtotal(group, viewing, planPeriod, rows, allowances)
        : amountIn(groupAmounts[group], planPeriod)
  }
  const plannedIn = planOf(listed)
  // Transfers Up makes are never spend, so spending is held to the rest of the plan.
  const spendablePlannedIn = planOf(listed.filter((line) => !isManagedInUp(line)))
  const rules = (target: SpendRulesTarget['target'], name: string) =>
    onOpenRules && (() => onOpenRules({ target, title: `Rules for ${name}` }))
  const allowanceRows = members.flatMap((member) => {
    const allowance = allowances.find((row) => row.member_id === member.id)
    if (!allowance) return []
    const own = member.id === currentMemberId
    const name = allowanceName(member.name)
    return [
      <SpendingRow
        key={allowance.id}
        title={name}
        to={own ? '/allowance' : undefined}
        spend={context && allowanceSpend(context, allowance, allLines)}
        onRules={own ? rules({ kind: 'allowance', id: member.id }, name) : undefined}
      />,
    ]
  })

  return (
    <PageSection title="Spending">
      <ActualSpendBar
        noun={noun}
        periods={actual.periods}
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
      <BudgetLineFilters filters={filters} />
      {BUDGET_GROUPS.map(({ value: group, label }) => {
        // A line drawn from an allowance counts in it, so is listed on Allowance.
        const groupLines = listed.filter(
          (line) => line.line_group === group && line.allowance_member_id === null,
        )
        const visibleLines = visibleBudgetLines(groupLines, search, filters.key, filters.direction)
        if (searching && visibleLines.length === 0) return null
        return (
          <GroupSection
            key={group}
            title={label}
            subtotalCents={plannedIn(group)}
            period={planPeriod}
            spend={
              context &&
              groupSpendOf(
                context,
                group,
                spendablePlannedIn(group),
                allLines,
                allowances.map((allowance) => allowance.member_id),
              )
            }
          >
            {group === 'discretionary' && !searching && allowanceRows}
            {!searching && groupLines.length === 0 && (
              <EmptyState>
                {viewing
                  ? `No ${label.toLowerCase()} items that ${noun}.`
                  : `No ${label.toLowerCase()} items yet.`}
              </EmptyState>
            )}
            {visibleLines.map((line) => (
              <SpendingRow
                key={line.id}
                title={line.name}
                note={lifespanNote(line, today, viewing)}
                spend={context && lineSpend(context, line)}
                // A stopped version keeps its spend but takes no new rules; one Up manages takes neither.
                onRules={
                  !isManagedInUp(line) && (line.retired_on === null || today < line.retired_on)
                    ? rules({ kind: 'budget_line', id: line.id }, line.name)
                    : undefined
                }
              />
            ))}
          </GroupSection>
        )
      })}
    </PageSection>
  )
}

/**
 * One item or allowance: its name (linking `to`, when given) with any start or
 * stop day, its spend rules, and its actual spend beneath.
 */
function SpendingRow({
  title,
  note,
  to,
  spend,
  onRules,
}: {
  title: string
  note?: string | null
  to?: string | undefined
  spend: ItemSpend | null
  onRules?: (() => void) | undefined
}) {
  const name = (
    <Text fw={600} size="sm" truncate>
      {title}
    </Text>
  )
  return (
    <ListRow
      caption={
        (note || spend) && (
          <Stack gap={2}>
            {note && (
              <Text size="xs" c="dimmed">
                {note}
              </Text>
            )}
            {spend && <ItemSpendLine title={title} spend={spend} />}
          </Stack>
        )
      }
    >
      <Group gap={4} wrap="nowrap" style={{ flex: 1, minWidth: 0 }}>
        {to ? (
          <Anchor component={Link} to={to} c="inherit" underline="never">
            <Group gap={4} wrap="nowrap">
              {name}
              <IconChevronRight size={14} />
            </Group>
          </Anchor>
        ) : (
          name
        )}
      </Group>
      {onRules && <RulesAction name={title} onClick={onRules} />}
    </ListRow>
  )
}
