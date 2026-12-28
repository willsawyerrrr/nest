import { useState } from 'react'
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import { restrictToParentElement, restrictToVerticalAxis } from '@dnd-kit/modifiers'
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Collapse, Group, Stack, Text, Title, UnstyledButton } from '@mantine/core'
import { useDisclosure } from '@mantine/hooks'
import { IconChevronDown, IconChevronRight, IconGripVertical } from '@tabler/icons-react'
import type { BudgetLine, BudgetLineInput } from '../hooks/useBudgetLines'
import type { Goal, GoalInput } from '../hooks/useGoals'
import { useNow } from '../hooks/useNow'
import type { Saver } from '../hooks/useSavers'
import type { ExchangeRate } from '../lib/foreignPrice'
import {
  contributionForGoal,
  goalDisplay,
  goalProjection,
  linkedSaver,
  mergeQueueOrder,
  nextQueueOrder,
  partitionGoals,
  queuedGoalDisplay,
  queuedProjectionsById,
  splitReached,
  type GoalDisplay,
} from '../lib/goalProjection'
import { isManagedInUp, isMaybuy } from '../lib/managedInUp'
import { BudgetLineForm } from './BudgetLineForm'
import { EditableList, type FormControls } from './EditableList'
import { GoalForm } from './GoalForm'
import { GoalItem } from './GoalItem'
import { ManagedGoalForm } from './ManagedGoalForm'

interface GoalListProps {
  goals: Goal[]
  lines: BudgetLine[]
  savers: Saver[]
  /** The real goals a planning-mode comparison reads; defaults to `goals` (no delta). */
  baselineGoals?: Goal[]
  /** The real budget lines a planning-mode comparison reads; defaults to `lines` (no delta). */
  baselineLines?: BudgetLine[]
  onCreate: (input: GoalInput) => Promise<void>
  onUpdate: (id: string, input: Partial<GoalInput>) => Promise<void>
  onDelete: (id: string) => void
  /** Persists a new order for the queued goals; drag-reorder is inert without it. */
  onReorderQueue?: (orderedIds: readonly string[]) => Promise<void>
  /** Adds a budget item funding a goal, from the form its "Add budget item" action opens. */
  onCreateLine: (input: BudgetLineInput) => Promise<void>
  /** The household's local day, a new budget item's default start. */
  today: string
  /** The rates a budget item may be priced in another currency at. */
  exchangeRates?: readonly ExchangeRate[] | undefined
}

/** The grip button that starts a keyboard or pointer drag of a queued goal. */
function DragHandle({
  handleProps,
  label,
}: {
  handleProps: Record<string, unknown>
  label: string
}) {
  return (
    <button
      type="button"
      aria-label={label}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        border: 'none',
        background: 'transparent',
        padding: 2,
        cursor: 'grab',
        color: 'var(--mantine-color-dimmed)',
        touchAction: 'none',
      }}
      {...handleProps}
    >
      <IconGripVertical size={16} />
    </button>
  )
}

/** A queued goal row wrapped in a `@dnd-kit` sortable, with its projected trajectory. */
function SortableGoalItem({
  goal,
  saver,
  display,
  onAddLine,
  onEdit,
  onDelete,
}: {
  goal: Goal
  saver: Saver | undefined
  display: GoalDisplay
  onAddLine: () => void
  onEdit: () => void
  onDelete: () => void
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: goal.id,
  })
  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.6 : undefined,
      }}
    >
      <GoalItem
        goal={goal}
        saver={saver}
        display={display}
        contributionCents={0}
        baselineContributionCents={0}
        dragHandle={
          <DragHandle
            handleProps={{ ...attributes, ...listeners }}
            label={`Reorder ${goal.name}`}
          />
        }
        onAddLine={onAddLine}
        onEdit={onEdit}
        onDelete={onDelete}
      />
    </div>
  )
}

const REACHED_BODY_ID = 'reached-goals'

/** The household's savings goals with progress and ETA, plus inline add/edit forms. */
export function GoalList({
  goals,
  lines,
  savers,
  baselineGoals = goals,
  baselineLines = lines,
  onCreate,
  onUpdate,
  onDelete,
  onReorderQueue,
  onCreateLine,
  today,
  exchangeRates,
}: GoalListProps) {
  // The goal whose add-budget-item form is open.
  const [fundingId, setFundingId] = useState<string | null>(null)
  const [showReached, { toggle: toggleReached }] = useDisclosure(false)
  const now = useNow()
  const { active, queued } = partitionGoals(goals, lines)
  const queuedProjections = queuedProjectionsById(goals, lines, savers, now)
  const { upcoming, reached } = splitReached(queued, queuedProjections)
  const baselineQueuedProjections = queuedProjectionsById(baselineGoals, baselineLines, savers, now)

  const baselineGoalById = new Map(baselineGoals.map((goal) => [goal.id, goal]))
  // The real projection each goal is compared against: its baseline row (falling
  // back to the sandbox row for a goal created in the sandbox) at the real
  // funding rate.
  const baselineFor = (goal: Goal) => {
    const realGoal = baselineGoalById.get(goal.id) ?? goal
    const realContributionCents = contributionForGoal(goal.id, baselineLines)
    return {
      contributionCents: realContributionCents,
      projection: goalProjection(realGoal, linkedSaver(realGoal, savers), realContributionCents),
    }
  }

  const renderForm = ({ initial, onSubmit, onCancel }: FormControls<Goal, GoalInput>) =>
    initial && isManagedInUp(initial) ? (
      <ManagedGoalForm
        goal={initial}
        saver={linkedSaver(initial, savers)}
        onSubmit={async (settings) => {
          await onUpdate(initial.id, settings)
          onCancel()
        }}
        onCancel={onCancel}
      />
    ) : (
      <GoalForm initial={initial} savers={savers} onSubmit={onSubmit} onCancel={onCancel} />
    )

  /** The form adding a budget item that funds `goal`, shown beneath it while open. */
  const lineForm = (goal: Goal) =>
    fundingId === goal.id && (
      <BudgetLineForm
        draft={{
          name: goal.name,
          amountCents: goal.planned_contribution_cents ?? undefined,
          goalId: goal.id,
        }}
        defaultGroup="savings"
        goals={goals}
        exchangeRates={exchangeRates}
        today={today}
        onSubmit={async (input) => {
          await onCreateLine(input)
          setFundingId(null)
        }}
        onCancel={() => setFundingId(null)}
      />
    )

  /** What a queued goal's row shows and does, whether it is upcoming or reached. */
  const queuedItemProps = (goal: Goal, onEdit: () => void, onDeleteItem: () => void) => ({
    goal,
    saver: linkedSaver(goal, savers),
    display: queuedGoalDisplay(
      goal,
      linkedSaver(goal, savers),
      queuedProjections.get(goal.id)!,
      baselineQueuedProjections.get(goal.id),
    ),
    onAddLine: () => setFundingId(goal.id),
    onEdit: () => {
      setFundingId(null)
      onEdit()
    },
    onDelete: onDeleteItem,
  })

  const upcomingIds = upcoming.map((goal) => goal.id)
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const handleDragEnd = (event: DragEndEvent) => {
    if (!event.over) {
      return
    }
    const reordered = nextQueueOrder(upcomingIds, String(event.active.id), String(event.over.id))
    if (reordered) {
      void onReorderQueue?.(
        mergeQueueOrder(
          queued.map((goal) => goal.id),
          reordered,
        ),
      )
    }
  }

  return (
    <Stack gap="lg">
      <EditableList<Goal, GoalInput>
        items={active}
        addLabel="Add goal"
        emptyMessage={
          goals.length === 0
            ? 'No goals yet. A new goal waits under Upcoming until a Savings or Investments budget line funds it.'
            : 'No goal has a budget line funding it.'
        }
        deleteTarget={(goal) => ({ title: 'Delete goal?', itemLabel: goal.name })}
        onCreate={onCreate}
        onUpdate={onUpdate}
        onDelete={onDelete}
        renderItem={(goal, { onEdit, onDelete: onDeleteItem }) => {
          const baseline = baselineFor(goal)
          const contributionCents = contributionForGoal(goal.id, lines)
          return (
            <>
              <GoalItem
                goal={goal}
                saver={linkedSaver(goal, savers)}
                display={goalDisplay(
                  goal,
                  linkedSaver(goal, savers),
                  contributionCents,
                  baseline.projection,
                )}
                contributionCents={contributionCents}
                baselineContributionCents={baseline.contributionCents}
                onAddLine={isMaybuy(goal) ? undefined : () => setFundingId(goal.id)}
                onEdit={() => {
                  setFundingId(null)
                  onEdit()
                }}
                onDelete={onDeleteItem}
              />
              {lineForm(goal)}
            </>
          )
        }}
        renderForm={renderForm}
      />

      {upcoming.length > 0 && (
        <Stack gap="xs">
          <Title order={2} size="h5">
            Upcoming
          </Title>
          <Text size="xs" c="dimmed">
            Saved towards once the goals above finish. Drag to reorder. A new goal waits here until
            a Savings or Investments budget line funds it.
          </Text>
          <DndContext
            sensors={sensors}
            onDragEnd={handleDragEnd}
            modifiers={[restrictToVerticalAxis, restrictToParentElement]}
          >
            <SortableContext items={upcomingIds} strategy={verticalListSortingStrategy}>
              <EditableList<Goal, GoalInput>
                items={upcoming}
                addLabel="Add goal"
                showAdd={false}
                emptyMessage="No upcoming goals."
                deleteTarget={(goal) => ({ title: 'Delete goal?', itemLabel: goal.name })}
                onCreate={onCreate}
                onUpdate={onUpdate}
                onDelete={onDelete}
                renderItem={(goal, { onEdit, onDelete: onDeleteItem }) => (
                  <>
                    <SortableGoalItem {...queuedItemProps(goal, onEdit, onDeleteItem)} />
                    {lineForm(goal)}
                  </>
                )}
                renderForm={renderForm}
              />
            </SortableContext>
          </DndContext>
        </Stack>
      )}

      {reached.length > 0 && (
        <Stack gap="xs">
          <Title order={2} size="h5">
            <UnstyledButton
              onClick={toggleReached}
              aria-expanded={showReached}
              aria-controls={REACHED_BODY_ID}
              fz="inherit"
              fw="inherit"
              w="100%"
            >
              <Group gap={6} wrap="nowrap">
                {showReached ? <IconChevronDown size={16} /> : <IconChevronRight size={16} />}
                {`Reached (${reached.length})`}
              </Group>
            </UnstyledButton>
          </Title>
          <Collapse expanded={showReached} id={REACHED_BODY_ID}>
            <Stack gap="xs">
              <Text size="xs" c="dimmed">
                At their target with no budget line funding them. One whose balance drops below its
                target returns to its place under Upcoming.
              </Text>
              <EditableList<Goal, GoalInput>
                items={reached}
                addLabel="Add goal"
                showAdd={false}
                emptyMessage="No reached goals."
                deleteTarget={(goal) => ({ title: 'Delete goal?', itemLabel: goal.name })}
                onCreate={onCreate}
                onUpdate={onUpdate}
                onDelete={onDelete}
                renderItem={(goal, { onEdit, onDelete: onDeleteItem }) => (
                  <>
                    <GoalItem
                      {...queuedItemProps(goal, onEdit, onDeleteItem)}
                      contributionCents={0}
                      baselineContributionCents={0}
                    />
                    {lineForm(goal)}
                  </>
                )}
                renderForm={renderForm}
              />
            </Stack>
          </Collapse>
        </Stack>
      )}
    </Stack>
  )
}
