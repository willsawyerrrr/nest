import { Select } from '@mantine/core'
import type { DeductionGroupRow } from '../hooks/useDeductionGroups'

/**
 * The picker's "no group" option. A Select's value is a string, and null is what
 * the column holds, so standing on its own needs an option of its own — leaving
 * it to the placeholder would make clearing the picker the only way back out,
 * which nothing on screen says is possible. No group id can collide: they are
 * uuids.
 */
const NO_GROUP = 'none'

interface DeductionGroupPickerProps {
  groups: DeductionGroupRow[]
  /** The chosen group, or null for None. */
  value: string | null
  /** Called for every choice, including picking the current option again. */
  onPick: (groupId: string | null) => void
}

/** Files a deduction under one of the member's groups, or leaves it on its own. */
export function DeductionGroupPicker({ groups, value, onPick }: DeductionGroupPickerProps) {
  return (
    <Select
      label="Group"
      size="sm"
      description="File this under a group, or leave it on its own."
      allowDeselect={false}
      data={[
        { value: NO_GROUP, label: 'None' },
        ...groups.map((group) => ({ value: group.id, label: group.name })),
      ]}
      value={value ?? NO_GROUP}
      // `onChange` skips the option already selected, but choosing None is a choice.
      onOptionSubmit={(option) => onPick(option === NO_GROUP ? null : option)}
      style={{ flex: '1 1 12rem' }}
    />
  )
}
