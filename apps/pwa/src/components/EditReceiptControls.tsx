import { ActionIcon, Button, FileButton, Group } from '@mantine/core'
import { IconTrash } from '@tabler/icons-react'
import type { DeductionReceiptRow } from '../hooks/useDeductionReceipts'

/** Adds, replaces, or deletes the stored receipt of a deduction being edited. */
export function EditReceiptControls({
  receipt,
  onFile,
  onRemove,
}: {
  receipt: DeductionReceiptRow | undefined
  onFile: (file: File) => void
  onRemove: ((receipt: DeductionReceiptRow) => void) | undefined
}) {
  const label = receipt ? 'Replace receipt' : 'Add receipt'
  return (
    <Group gap="xs" wrap="nowrap">
      <FileButton
        inputProps={{ 'aria-label': label }}
        onChange={(file) => {
          if (file) {
            onFile(file)
          }
        }}
      >
        {(props) => (
          <Button {...props} variant="default" size="xs">
            {label}
          </Button>
        )}
      </FileButton>
      {receipt && onRemove && (
        <ActionIcon
          variant="subtle"
          color="red"
          size="sm"
          aria-label="Delete receipt"
          onClick={() => onRemove(receipt)}
        >
          <IconTrash size={14} />
        </ActionIcon>
      )}
    </Group>
  )
}
