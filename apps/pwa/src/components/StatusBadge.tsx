import { Badge } from '@mantine/core'

export interface StatusBadgeProps {
  label: string
  color: 'green' | 'gray' | 'warning'
  width?: string
}

/**
 * A fixed-width status pill, so statuses align down a list of rows. `width` fits the
 * list's longest status.
 */
export function StatusBadge({ label, color, width = '5.5rem' }: StatusBadgeProps) {
  return (
    <Badge size="xs" variant="light" color={color} style={{ width, flexShrink: 0 }}>
      {label}
    </Badge>
  )
}
