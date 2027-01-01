import { useState } from 'react'
import { TextInput } from '@mantine/core'
import { useFormSubmit } from '../hooks/useFormSubmit'
import { ACCOUNT_NAME_LIMIT } from '../lib/accounts'
import { FormShell } from './FormShell'

interface RenameAccountFormProps {
  currentName: string
  /** The bank's name for the account, which a blank entry restores. */
  sourceName: string
  onSubmit: (name: string) => Promise<void>
  onCancel: () => void
}

/** Renames an openfeed account. Persistence lives in the caller. */
export function RenameAccountForm({
  currentName,
  sourceName,
  onSubmit,
  onCancel,
}: RenameAccountFormProps) {
  const [name, setName] = useState(currentName)
  const entered = name.trim()
  // The bank's own name can be longer than a member may enter.
  const canSubmit = [...entered].length <= ACCOUNT_NAME_LIMIT || entered === sourceName

  const { submitting, error, handleSubmit } = useFormSubmit({
    canSubmit,
    errorMessage: () => 'Could not rename this account. Please try again.',
    onSubmit,
    buildInput: () => entered || sourceName,
  })

  return (
    <FormShell
      onSubmit={handleSubmit}
      error={error}
      submitting={submitting}
      canSubmit={canSubmit}
      submitLabel="Save"
      onCancel={onCancel}
    >
      <TextInput
        label="Name"
        size="sm"
        description={`Shown everywhere in Nest. Leave blank to use the bank’s name, ${sourceName}.`}
        value={name}
        onChange={(event) => setName(event.currentTarget.value)}
        error={canSubmit ? undefined : `Use up to ${ACCOUNT_NAME_LIMIT} characters.`}
      />
    </FormShell>
  )
}
