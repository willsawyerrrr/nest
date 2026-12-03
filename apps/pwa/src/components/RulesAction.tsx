import { ActionIcon } from '@mantine/core'
import { IconFilter } from '@tabler/icons-react'

/** Opens a target's spend rules, labelled `Rules for <name>`. */
export function RulesAction({ name, onClick }: { name: string; onClick: () => void }) {
  return (
    <ActionIcon variant="subtle" color="gray" aria-label={`Rules for ${name}`} onClick={onClick}>
      <IconFilter size={16} />
    </ActionIcon>
  )
}
