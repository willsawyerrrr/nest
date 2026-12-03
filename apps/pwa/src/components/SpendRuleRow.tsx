import { ActionIcon, Card, Group, Stack, Text } from '@mantine/core'
import { IconCalendarMinus, IconChevronDown, IconChevronUp } from '@tabler/icons-react'
import { EditAction } from './EditAction'

/**
 * A rule in a list: its target as `title` where the list spans targets, its
 * conditions, move up and down, and edit and stop where offered.
 */
export function SpendRuleRow({
  title,
  conditions,
  since,
  isFirst,
  isLast,
  onMove,
  onEdit,
  onRetire,
}: {
  title?: string | undefined
  conditions: string[]
  since?: string | null | undefined
  isFirst: boolean
  isLast: boolean
  onMove: (step: -1 | 1) => void
  onEdit?: (() => void) | undefined
  onRetire?: (() => void) | undefined
}) {
  return (
    <Card withBorder radius="md" p="xs" data-testid="spend-rule-row">
      <Group justify="space-between" wrap="nowrap" align="flex-start" gap="xs">
        <Stack gap={2} style={{ minWidth: 0 }}>
          {title && (
            <Text size="sm" fw={600} truncate>
              {title}
            </Text>
          )}
          {conditions.map((condition) => (
            <Text key={condition} size="sm">
              {condition}
            </Text>
          ))}
          {since && (
            <Text size="xs" c="dimmed">
              {since}
            </Text>
          )}
        </Stack>
        <Group gap="xxs" wrap="nowrap" style={{ flexShrink: 0 }}>
          <ActionIcon
            variant="subtle"
            color="gray"
            aria-label="Move rule up"
            disabled={isFirst}
            onClick={() => onMove(-1)}
          >
            <IconChevronUp size={16} />
          </ActionIcon>
          <ActionIcon
            variant="subtle"
            color="gray"
            aria-label="Move rule down"
            disabled={isLast}
            onClick={() => onMove(1)}
          >
            <IconChevronDown size={16} />
          </ActionIcon>
          {onEdit && <EditAction variant="subtle" aria-label="Edit rule" onClick={onEdit} />}
          {onRetire && (
            <ActionIcon variant="subtle" color="negative" aria-label="Stop rule" onClick={onRetire}>
              <IconCalendarMinus size={16} />
            </ActionIcon>
          )}
        </Group>
      </Group>
    </Card>
  )
}
