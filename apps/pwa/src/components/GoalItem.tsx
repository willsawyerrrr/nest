import type { ReactNode } from 'react'
import { ActionIcon, Badge, Button, Group, Progress, Stack, Text } from '@mantine/core'
import { IconAdjustmentsHorizontal, IconPlus } from '@tabler/icons-react'
import type { Goal } from '../hooks/useGoals'
import { useIsWide } from '../hooks/useIsWide'
import type { Saver } from '../hooks/useSavers'
import type { GoalDisplay } from '../lib/goalProjection'
import { isManagedInUp } from '../lib/managedInUp'
import { formatCents, formatPerFortnight } from '../lib/money'
import { AppCard } from './AppCard'
import { DeletedInUpBadge } from './DeletedInUpBadge'
import { EditDeleteActions } from './EditDeleteActions'
import { ListRow } from './ListRow'
import { ManagedInUpBadge } from './ManagedInUpBadge'
import { PeriodAmount } from './PeriodAmount'

interface GoalItemProps {
  goal: Goal
  saver: Saver | undefined
  display: GoalDisplay
  /** The fortnightly contribution shown in the amount column; 0 hides it (a queued goal). */
  contributionCents: number
  /** The real fortnightly contribution, for the planning-mode delta. */
  baselineContributionCents: number
  /** A drag handle rendered beside the row's controls, for a reorderable queued goal. */
  dragHandle?: ReactNode
  /** Opens the form adding a budget item that funds the goal; omitted for a Maybuy, which funds itself. */
  onAddLine?: (() => void) | undefined
  onEdit: () => void
  onDelete: () => void
}

/** A goal's edit and delete controls; one Up manages has only its planning settings. */
function GoalActions({
  goal,
  onEdit,
  onDelete,
}: Pick<GoalItemProps, 'goal' | 'onEdit' | 'onDelete'>) {
  return isManagedInUp(goal) ? (
    <ActionIcon aria-label="Planning settings" onClick={onEdit}>
      <IconAdjustmentsHorizontal size={16} />
    </ActionIcon>
  ) : (
    <EditDeleteActions onEdit={onEdit} onDelete={onDelete} />
  )
}

/** Whether a goal's saver is gone and it wants another; one Up manages goes with its saver. */
function needsRelink(goal: Goal, saver: Saver | undefined): boolean {
  return !isManagedInUp(goal) && Boolean(saver?.deleted_from_source_at)
}

/**
 * One goal as a dense table-like row for desktop: the name grows with its status
 * flag beside it, then percent, a progress bar, and the fortnightly contribution
 * right-aligned in fixed columns, the controls at the end, and the ETA on a
 * dimmed caption line.
 */
function GoalRow({
  goal,
  saver,
  display,
  contributionCents,
  baselineContributionCents,
  dragHandle,
  onAddLine,
  onEdit,
  onDelete,
}: GoalItemProps) {
  const { percent, status, eta } = display
  const saverDeleted = needsRelink(goal, saver)
  const caption = (
    <Text size="xs" c="dimmed" component="div">
      {eta}
      {saver &&
        ` · From synced saver ${saver.name}${saverDeleted ? ' — deleted at source, relink this goal' : ''}`}
    </Text>
  )
  return (
    <ListRow caption={caption}>
      <Group gap="xs" wrap="nowrap" style={{ flex: 1, minWidth: 0 }}>
        <Text fw={600} size="sm" truncate>
          {goal.name}
        </Text>
        <Badge size="xs" variant="light" color={status.color}>
          {status.label}
        </Badge>
        {saverDeleted && <DeletedInUpBadge />}
        {isManagedInUp(goal) && <ManagedInUpBadge />}
      </Group>
      <Text size="sm" fw={600} ta="right" style={{ width: '3rem', flexShrink: 0 }}>
        {Math.round(percent)}%
      </Text>
      <Progress
        value={percent}
        color={status.color}
        size="sm"
        aria-label={`${goal.name} progress`}
        style={{ width: '6rem', flexShrink: 0 }}
      />
      <Text size="sm" ta="right" style={{ width: '6rem', flexShrink: 0 }}>
        {formatCents(goal.target_amount_cents)}
      </Text>
      {contributionCents > 0 ? (
        <PeriodAmount
          period="fortnightly"
          cents={contributionCents}
          baselineCents={baselineContributionCents}
          justify="flex-end"
          style={{ width: '7rem', flexShrink: 0 }}
        />
      ) : (
        <div style={{ width: '7rem', flexShrink: 0 }} />
      )}
      <Group gap="xxs" wrap="nowrap" style={{ flexShrink: 0 }}>
        {dragHandle}
        {onAddLine && (
          <ActionIcon variant="subtle" aria-label="Add budget item" onClick={onAddLine}>
            <IconPlus size={16} />
          </ActionIcon>
        )}
        <GoalActions goal={goal} onEdit={onEdit} onDelete={onDelete} />
      </Group>
    </ListRow>
  )
}

/** One goal as a compact bordered card for mobile: progress toward its target and its ETA. */
function GoalCard({
  goal,
  saver,
  display,
  contributionCents,
  dragHandle,
  onAddLine,
  onEdit,
  onDelete,
}: GoalItemProps) {
  const { currentBalanceCents, percent, status, eta } = display
  const saverDeleted = needsRelink(goal, saver)
  return (
    <AppCard withBorder padding="sm">
      <Stack gap="xs">
        <Group justify="space-between" align="center" wrap="nowrap" gap="sm">
          <Text fw={600} size="sm" truncate style={{ minWidth: 0 }}>
            {goal.name}
          </Text>
          <Group gap="xxs" wrap="nowrap" style={{ flexShrink: 0 }}>
            <Badge size="xs" variant="light" color={status.color}>
              {status.label}
            </Badge>
            {dragHandle}
            <GoalActions goal={goal} onEdit={onEdit} onDelete={onDelete} />
          </Group>
        </Group>

        <Group justify="space-between" align="baseline" wrap="nowrap">
          <Text size="xs" c="dimmed">
            {formatCents(currentBalanceCents)} of {formatCents(goal.target_amount_cents)}
          </Text>
          <Text size="xs" fw={600}>
            {Math.round(percent)}%
          </Text>
        </Group>

        <Progress
          value={percent}
          color={status.color}
          size="sm"
          aria-label={`${goal.name} progress`}
        />

        <Text size="xs">{eta}</Text>
        {saver && (
          <Group gap="xs" wrap="nowrap">
            <Text size="xs" c="dimmed">
              From synced saver {saver.name}
            </Text>
            {saverDeleted && <DeletedInUpBadge />}
            {isManagedInUp(goal) && <ManagedInUpBadge />}
          </Group>
        )}
        {saverDeleted && (
          <Text size="xs" c="dimmed">
            This saver was deleted at its source. Relink the goal to a current saver.
          </Text>
        )}
        {contributionCents > 0 && (
          <Text size="xs" c="dimmed">
            Linked contribution {formatPerFortnight(contributionCents)}
          </Text>
        )}
        {onAddLine && (
          <Button
            variant="subtle"
            size="compact-xs"
            leftSection={<IconPlus size={14} />}
            onClick={onAddLine}
            style={{ alignSelf: 'flex-start' }}
          >
            Add budget item
          </Button>
        )}
      </Stack>
    </AppCard>
  )
}

/**
 * A single goal, rendered as a dense table-like row from the `sm` breakpoint up
 * and as a compact bordered card below it.
 */
export function GoalItem(props: GoalItemProps) {
  const wide = useIsWide()
  return wide ? <GoalRow {...props} /> : <GoalCard {...props} />
}
