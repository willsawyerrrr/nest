import { useState, type FormEvent } from 'react'
import { Button, Group, Modal, Stack, Text, TextInput } from '@mantine/core'
import { HOUSEHOLD_NAME_LIMIT, validHouseholdName } from '../hooks/useHousehold'

/**
 * The household rename dialog: a name field seeded with the current name, Save
 * (enabled only for a valid name) and Cancel. A failed save keeps the dialog
 * open with an error; closing is blocked while the save is in flight.
 */
export function RenameHouseholdModal({
  opened,
  currentName,
  onRename,
  onClose,
}: {
  opened: boolean
  currentName: string
  onRename: (name: string) => Promise<void>
  onClose: () => void
}) {
  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title="Rename household"
      centered
      closeOnClickOutside={false}
    >
      {/* Mounted only while open, so each opening starts from the current name. */}
      {opened && <RenameForm currentName={currentName} onRename={onRename} onClose={onClose} />}
    </Modal>
  )
}

function RenameForm({
  currentName,
  onRename,
  onClose,
}: {
  currentName: string
  onRename: (name: string) => Promise<void>
  onClose: () => void
}) {
  const [name, setName] = useState(currentName)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const valid = validHouseholdName(name) !== null

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!valid || saving) {
      return
    }
    setSaving(true)
    setFailed(false)
    try {
      await onRename(name)
      onClose()
    } catch {
      setFailed(true)
      setSaving(false)
    }
  }

  return (
    <form onSubmit={handleSubmit}>
      <Stack gap="md">
        <Text size="sm">Every member sees the new name. Up to 100 characters.</Text>
        <TextInput
          aria-label="Household name"
          placeholder="Household name"
          value={name}
          maxLength={HOUSEHOLD_NAME_LIMIT}
          data-autofocus
          onChange={(event) => setName(event.currentTarget.value)}
        />
        {failed && (
          <Text role="alert" c="red" size="sm">
            Couldn&apos;t rename the household. Something went wrong. Please try again.
          </Text>
        )}
        <Group grow>
          <Button type="submit" disabled={!valid} loading={saving}>
            Save
          </Button>
          <Button type="button" variant="default" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
        </Group>
      </Stack>
    </form>
  )
}
