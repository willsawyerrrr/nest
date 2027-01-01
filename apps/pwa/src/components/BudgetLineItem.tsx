import { Link } from 'react-router-dom'
import { ActionIcon, Badge, Box, Group, Stack, Text } from '@mantine/core'
import {
  IconCalendarMinus,
  IconCalendarPlus,
  IconCalendarTime,
  IconChevronRight,
  IconExternalLink,
  IconWallet,
} from '@tabler/icons-react'
import { amountIn, amountsOf } from '@nest/plan'
import type { BudgetLine } from '../hooks/useBudgetLines'
import { useIsWide } from '../hooks/useIsWide'
import { useViewPeriod } from '../hooks/useViewPeriod'
import { endsLabel, startsLabel } from '../lib/budgetLineLifespan'
import type { LineRoute } from '../lib/budgetLineRoute'
import { foreignPriceLabel } from '../lib/foreignPrice'
import { formatFrequency } from '../lib/frequency'
import { isManagedInUp } from '../lib/managedInUp'
import type { ItemSpend } from '../lib/spend'
import { AccountIcon } from './AccountIcon'
import { ItemSpendLine } from './ActualSpend'
import { AppCard } from './AppCard'
import { EditAction } from './EditAction'
import { EditDeleteActions } from './EditDeleteActions'
import { ListRow } from './ListRow'
import { ManagedInUpBadge } from './ManagedInUpBadge'
import { MoneyText } from './MoneyText'
import { PeriodAmount } from './PeriodAmount'
import { RulesAction } from './RulesAction'

/** What a derived line links through to: a gift line to the Gifts tab, a generic line to its breakdown. */
export type DerivedSource = { isGift: true } | { isGift: false; breakdownId: string }

/** The fields of a budget line a row or card displays, with any foreign price. */
export type DisplayedBudgetLine = Pick<
  BudgetLine,
  'name' | 'amount_cents' | 'frequency' | 'interval_count' | 'management_url'
> &
  Partial<Pick<BudgetLine, 'foreign_currency' | 'foreign_amount_cents' | 'managed_by'>>

/** A foreign-priced line's price as charged, `USD 27.50`, beside its AUD amount. */
function ForeignPrice({ line }: { line: DisplayedBudgetLine }) {
  const label = foreignPriceLabel(line)
  return label ? (
    <Text size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>
      {label}
    </Text>
  ) : null
}

/**
 * A chevron control linking a derived line through to its source. A gift line goes
 * straight to the Gifts tab, where gifts are managed; a generic line goes to its
 * breakdown's editor.
 */
function DerivedLink({ source }: { source: DerivedSource }) {
  return (
    <ActionIcon
      component={Link}
      to={source.isGift ? '/gifts' : `/breakdowns/${source.breakdownId}`}
      state={{ from: '/budget' }}
      variant="subtle"
      aria-label={source.isGift ? 'Open gifts' : 'Open breakdown'}
    >
      <IconChevronRight size={16} />
    </ActionIcon>
  )
}

/** A derived line's controls: an inline edit pencil beside the chevron to its source. */
function DerivedLineControls({
  source,
  onEdit,
}: {
  source: DerivedSource
  onEdit?: (() => void) | undefined
}) {
  return (
    <>
      {onEdit && <EditAction onClick={onEdit} />}
      <DerivedLink source={source} />
    </>
  )
}

/** A small icon link opening a line's subscription management page in a new tab. */
function ManagementLink({ line }: { line: DisplayedBudgetLine }) {
  if (!line.management_url) {
    return null
  }
  return (
    <ActionIcon
      component="a"
      href={line.management_url}
      target="_blank"
      rel="noopener noreferrer"
      variant="subtle"
      size="sm"
      aria-label={`Manage ${line.name} subscription`}
      style={{ flexShrink: 0 }}
    >
      <IconExternalLink size={14} />
    </ActionIcon>
  )
}

/** The controls a manual line carries: edit, then delete or, once spending has counted toward it, stop budgeting, or keep budgeting once it is due to end. */
function ManualLineControls({
  name,
  onEdit,
  onDelete,
  onRetire,
  onKeep,
  change,
}: {
  name: string
  onEdit: () => void
  onDelete?: (() => void) | undefined
  onRetire?: (() => void) | undefined
  /** Opens what is coming to the line, a change or an end, to undo it. */
  onKeep?: (() => void) | undefined
  /** What the line changes to and when, as `changeLabel` names it. */
  change?: string | undefined
}) {
  const keep = onKeep && (
    <ActionIcon
      variant="subtle"
      aria-label={change ? `Upcoming change to ${name}` : `Keep budgeting for ${name}`}
      onClick={onKeep}
    >
      {change ? <IconCalendarTime size={16} /> : <IconCalendarPlus size={16} />}
    </ActionIcon>
  )
  if (onDelete) {
    return (
      <>
        {keep}
        <EditDeleteActions onEdit={onEdit} onDelete={onDelete} />
      </>
    )
  }
  return (
    <>
      <EditAction onClick={onEdit} />
      {keep}
      {onRetire && (
        <ActionIcon
          variant="subtle"
          color="red"
          aria-label={`Stop budgeting for ${name}`}
          onClick={onRetire}
        >
          <IconCalendarMinus size={16} />
        </ActionIcon>
      )}
    </>
  )
}

/** A badge naming the day a line not yet started starts. */
function StartsBadge({ startsOn }: { startsOn?: string | undefined }) {
  return startsOn ? (
    <Badge size="xs" variant="light" color="blue">
      {startsLabel(startsOn)}
    </Badge>
  ) : null
}

/** A badge naming the last active day of a line due to end. */
function EndsBadge({ retiredOn }: { retiredOn?: string | undefined }) {
  return retiredOn ? (
    <Badge size="xs" variant="light" color="orange">
      {endsLabel(retiredOn)}
    </Badge>
  ) : null
}

/** What is coming to a line, or the day it ends where that is all. */
function ComingBadge({
  change,
  retiredOn,
}: {
  change?: string | undefined
  retiredOn?: string | undefined
}) {
  return change ? (
    <Badge size="xs" variant="light" color="orange" title={change} style={{ maxWidth: '16rem' }}>
      {change}
    </Badge>
  ) : (
    <EndsBadge retiredOn={retiredOn} />
  )
}

/** A subtle badge naming where a line routes: its linked goal or its funding account. */
function RouteBadge({ route }: { route: LineRoute }) {
  return (
    <Badge
      size="xs"
      variant="light"
      color="gray"
      ml="auto"
      leftSection={
        route.drawn ? <IconWallet size={10} /> : <AccountIcon name={route.iconName} size={10} />
      }
      title={route.title}
      style={{ maxWidth: '12rem' }}
    >
      {route.label}
    </Badge>
  )
}

/**
 * One budget line as a single dense table-like row for desktop: the name grows
 * to fill, with the amount, frequency, and view-period figure right-aligned in
 * fixed columns and the controls at the end, separated by a light rule rather
 * than a bordered card so many lines fit and scan as a table. A derived line
 * shows an edit pencil and its breakdown chevron in place of the edit/delete controls,
 * and any line its spend rules control before them.
 */
function BudgetLineRow({
  line,
  route,
  source,
  onEdit,
  onDelete,
  onRetire,
  onKeep,
  change,
  startsOn,
  retiredOn,
  onRules,
}: {
  line: DisplayedBudgetLine
  route?: LineRoute | undefined
  source?: DerivedSource | undefined
  onEdit?: (() => void) | undefined
  onDelete?: (() => void) | undefined
  onRetire?: (() => void) | undefined
  /** Opens what is coming to the line, a change or an end, to undo it. */
  onKeep?: (() => void) | undefined
  /** What the line changes to and when, as `changeLabel` names it. */
  change?: string | undefined
  /** The day a line not yet started starts; listed but not yet in the plan. */
  startsOn?: string | undefined
  /** The day a line due to end leaves the plan. */
  retiredOn?: string | undefined
  onRules?: (() => void) | undefined
}) {
  const period = useViewPeriod()
  const amounts = amountsOf(line.amount_cents, line.frequency, line.interval_count ?? undefined)
  return (
    <ListRow>
      <Group gap="xs" wrap="nowrap" style={{ flex: 1, minWidth: 0 }}>
        <Text fw={600} size="sm" truncate>
          {line.name}
        </Text>
        <ManagementLink line={line} />
        <StartsBadge startsOn={startsOn} />
        <ComingBadge change={change} retiredOn={retiredOn} />
        {isManagedInUp(line) && <ManagedInUpBadge />}
        {route && <RouteBadge route={route} />}
        <ForeignPrice line={line} />
      </Group>
      <MoneyText
        cents={line.amount_cents}
        size="sm"
        c="dimmed"
        ta="right"
        style={{ width: '6rem', flexShrink: 0 }}
      />
      <Box style={{ width: '8rem', flexShrink: 0, textAlign: 'right' }}>
        <Badge size="xs" variant="default">
          {formatFrequency(line.frequency, line.interval_count)}
        </Badge>
      </Box>
      <PeriodAmount
        cents={amountIn(amounts, period)}
        period={period}
        justify="flex-end"
        style={{ width: '7rem', flexShrink: 0 }}
      />
      <Group gap="xxs" wrap="nowrap" justify="flex-end" style={{ width: '5.5rem', flexShrink: 0 }}>
        {onRules && <RulesAction name={line.name} onClick={onRules} />}
        {source ? (
          <DerivedLineControls source={source} onEdit={onEdit} />
        ) : (
          onEdit && (
            <ManualLineControls
              name={line.name}
              onEdit={onEdit}
              onDelete={onDelete}
              onRetire={onRetire}
              onKeep={onKeep}
              change={change}
            />
          )
        )}
      </Group>
    </ListRow>
  )
}

/**
 * One budget line as a compact bordered card for mobile: name (with its route
 * badge alongside) stacked over amount, frequency, and controls. A derived line
 * shows an edit pencil and its breakdown chevron in place of the edit/delete
 * controls. What is coming to the line, a change or its end, takes a line of its
 * own beneath, in full.
 */
function BudgetLineCard({
  line,
  route,
  source,
  onEdit,
  onDelete,
  onRetire,
  onKeep,
  change,
  startsOn,
  retiredOn,
  onRules,
}: {
  line: DisplayedBudgetLine
  route?: LineRoute | undefined
  source?: DerivedSource | undefined
  onEdit?: (() => void) | undefined
  onDelete?: (() => void) | undefined
  onRetire?: (() => void) | undefined
  /** Opens what is coming to the line, a change or an end, to undo it. */
  onKeep?: (() => void) | undefined
  /** What the line changes to and when, as `changeLabel` names it. */
  change?: string | undefined
  /** The day a line not yet started starts; listed but not yet in the plan. */
  startsOn?: string | undefined
  /** The day a line due to end leaves the plan. */
  retiredOn?: string | undefined
  onRules?: (() => void) | undefined
}) {
  const coming = change ?? (retiredOn && endsLabel(retiredOn))
  const period = useViewPeriod()
  const amounts = amountsOf(line.amount_cents, line.frequency, line.interval_count ?? undefined)
  return (
    <AppCard withBorder padding="xs">
      <Group justify="space-between" wrap="nowrap" gap="sm">
        <Stack gap={2} style={{ minWidth: 0 }}>
          <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
            <Text fw={600} size="sm" truncate>
              {line.name}
            </Text>
            <ManagementLink line={line} />
            {route && <RouteBadge route={route} />}
          </Group>
          <Group gap={6} wrap="nowrap">
            <MoneyText cents={line.amount_cents} size="xs" c="dimmed" />
            <Badge size="xs" variant="default">
              {formatFrequency(line.frequency, line.interval_count)}
            </Badge>
            <ForeignPrice line={line} />
            <StartsBadge startsOn={startsOn} />
            {isManagedInUp(line) && <ManagedInUpBadge />}
          </Group>
        </Stack>
        <Group gap="xxs" wrap="nowrap" style={{ flexShrink: 0 }}>
          <PeriodAmount cents={amountIn(amounts, period)} period={period} />
          {onRules && <RulesAction name={line.name} onClick={onRules} />}
          {source ? (
            <DerivedLineControls source={source} onEdit={onEdit} />
          ) : (
            onEdit && (
              <ManualLineControls
                name={line.name}
                onEdit={onEdit}
                onDelete={onDelete}
                onRetire={onRetire}
                onKeep={onKeep}
                change={change}
              />
            )
          )}
        </Group>
      </Group>
      {coming && (
        <Text size="xs" c="orange" mt={2}>
          {coming}
        </Text>
      )}
    </AppCard>
  )
}

/**
 * A single budget line, rendered as a dense table-like row from the `sm`
 * breakpoint up and as a compact bordered card below it, with its actual spend
 * beneath when given. One Up manages is marked so. A line not yet started carries a "Starts <date>" badge, one
 * due to end names "Ends <date>" and one with a change coming names that change; a manual line spending has counted toward offers Stop budgeting in place of
 * delete.
 */
export function BudgetLineItem({
  spend,
  ...props
}: {
  line: DisplayedBudgetLine
  route?: LineRoute | undefined
  source?: DerivedSource | undefined
  onEdit?: (() => void) | undefined
  onDelete?: (() => void) | undefined
  onRetire?: (() => void) | undefined
  /** Opens what is coming to the line, a change or an end, to undo it. */
  onKeep?: (() => void) | undefined
  /** What the line changes to and when, as `changeLabel` names it. */
  change?: string | undefined
  /** The day a line not yet started starts; listed but not yet in the plan. */
  startsOn?: string | undefined
  /** The day a line due to end leaves the plan. */
  retiredOn?: string | undefined
  /** Opens the line's spend rules; omitted shows no rules control. */
  onRules?: (() => void) | undefined
  spend?: ItemSpend | null | undefined
}) {
  const wide = useIsWide()
  const item = wide ? <BudgetLineRow {...props} /> : <BudgetLineCard {...props} />
  if (!spend) return item
  return (
    <Stack gap={2}>
      {item}
      <ItemSpendLine title={props.line.name} spend={spend} />
    </Stack>
  )
}
