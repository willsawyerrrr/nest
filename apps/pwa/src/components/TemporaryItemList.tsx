import { Badge, Group, Stack, Text, type TextProps } from '@mantine/core'
import { amountIn, amountsFromFortnightly, isTemporaryActive } from '@nest/plan'
import { useIsWide } from '../hooks/useIsWide'
import { useNow } from '../hooks/useNow'
import type { TemporaryItem, TemporaryItemInput } from '../hooks/useTemporaryItems'
import { useViewPeriod } from '../hooks/useViewPeriod'
import { formatIsoDate } from '../lib/dates'
import { formatCents } from '../lib/money'
import { PERIOD_COPY } from '../lib/viewPeriod'
import { AppCard } from './AppCard'
import { EditableList } from './EditableList'
import { EditDeleteActions } from './EditDeleteActions'
import { GroupSection } from './GroupSection'
import { ListRow } from './ListRow'
import { MoneyText } from './MoneyText'
import { TemporaryItemForm } from './TemporaryItemForm'

interface TemporaryItemListProps {
  items: TemporaryItem[]
  /** Reference instant for the active/expired check; defaults to now. */
  now?: Date
  onCreate: (input: TemporaryItemInput) => Promise<void>
  onUpdate: (id: string, input: TemporaryItemInput) => Promise<void>
  onDelete: (id: string) => void
}

interface TemporaryItemItemProps {
  item: TemporaryItem
  now: Date
  onEdit: () => void
  onDelete: () => void
}

/** An item's contribution in the view period, naming the period for assistive tech. */
function Contribution({ item, ...textProps }: { item: TemporaryItem } & TextProps) {
  const period = useViewPeriod()
  const cents = amountIn(amountsFromFortnightly(item.contribution_cents), period)
  return (
    <MoneyText
      cents={cents}
      fw={700}
      size="sm"
      aria-label={`${formatCents(cents)} a ${PERIOD_COPY[period].noun}`}
      {...textProps}
    />
  )
}

/**
 * One temporary item as a dense table-like row for desktop: the name grows with
 * its active/expired flag beside it, its contribution right-aligned in a fixed
 * column, the controls at the end, and its end date on the caption line beneath.
 */
function TemporaryItemRow({ item, now, onEdit, onDelete }: TemporaryItemItemProps) {
  const active = isTemporaryActive({ contributionCents: 0, targetDate: item.target_date }, now)
  return (
    <ListRow gap="sm" caption={`until ${formatIsoDate(item.target_date)}`}>
      <Group gap={6} wrap="nowrap" style={{ flex: 1, minWidth: 0 }}>
        <Text fw={600} size="sm" truncate>
          {item.name}
        </Text>
        <Badge size="xs" variant="light" color={active ? 'teal' : 'gray'}>
          {active ? 'Active' : 'Expired'}
        </Badge>
      </Group>
      <Contribution item={item} ta="right" style={{ width: '7rem', flexShrink: 0 }} />
      <Group gap="xxs" wrap="nowrap" style={{ flexShrink: 0 }}>
        <EditDeleteActions onEdit={onEdit} onDelete={onDelete} />
      </Group>
    </ListRow>
  )
}

/** One temporary item as a compact bordered card for mobile, with its active/expired state. */
function TemporaryItemCard({ item, now, onEdit, onDelete }: TemporaryItemItemProps) {
  const active = isTemporaryActive({ contributionCents: 0, targetDate: item.target_date }, now)
  return (
    <AppCard withBorder padding="xs">
      <Group justify="space-between" wrap="nowrap" gap="sm">
        <Stack gap={2} style={{ minWidth: 0 }}>
          <Text fw={600} size="sm" truncate>
            {item.name}
          </Text>
          <Group gap={6} wrap="nowrap">
            <Text size="xs" c="dimmed">
              until {formatIsoDate(item.target_date)}
            </Text>
            <Badge size="xs" variant="light" color={active ? 'teal' : 'gray'}>
              {active ? 'Active' : 'Expired'}
            </Badge>
          </Group>
        </Stack>
        <Group gap="xxs" wrap="nowrap" style={{ flexShrink: 0 }}>
          <Contribution item={item} />
          <EditDeleteActions onEdit={onEdit} onDelete={onDelete} />
        </Group>
      </Group>
    </AppCard>
  )
}

/**
 * A single temporary item, rendered as a dense table-like row from the `sm`
 * breakpoint up and as a compact bordered card below it.
 */
function TemporaryItemItem(props: TemporaryItemItemProps) {
  const wide = useIsWide()
  return wide ? <TemporaryItemRow {...props} /> : <TemporaryItemCard {...props} />
}

/** The household's temporary items with an add affordance and inline add/edit forms. */
export function TemporaryItemList({
  items,
  now: nowProp,
  onCreate,
  onUpdate,
  onDelete,
}: TemporaryItemListProps) {
  const period = useViewPeriod()
  const currentNow = useNow()
  const now = nowProp ?? currentNow
  const activeSubtotal = items.reduce(
    (total, item) =>
      isTemporaryActive({ contributionCents: 0, targetDate: item.target_date }, now)
        ? total + item.contribution_cents
        : total,
    0,
  )

  return (
    <GroupSection
      title="Temporary"
      subtotalCents={amountIn(amountsFromFortnightly(activeSubtotal), period)}
      period={period}
    >
      <EditableList<TemporaryItem, TemporaryItemInput>
        items={items}
        addLabel="Add temporary item"
        emptyMessage="No temporary items yet."
        deleteTarget={(item) => ({ title: 'Delete temporary item?', itemLabel: item.name })}
        onCreate={onCreate}
        onUpdate={onUpdate}
        onDelete={onDelete}
        renderItem={(item, { onEdit, onDelete: onDeleteItem }) => (
          <TemporaryItemItem item={item} now={now} onEdit={onEdit} onDelete={onDeleteItem} />
        )}
        renderForm={({ initial, onSubmit, onCancel }) => (
          <TemporaryItemForm initial={initial} onSubmit={onSubmit} onCancel={onCancel} />
        )}
      />
    </GroupSection>
  )
}
