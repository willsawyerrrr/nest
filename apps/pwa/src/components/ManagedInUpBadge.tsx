import { Badge } from '@mantine/core'

/** Marks a goal or budget item whose details Up manages. */
export function ManagedInUpBadge() {
  return (
    <Badge size="xs" variant="light" color="gray" style={{ flexShrink: 0 }}>
      Managed in Up
    </Badge>
  )
}
