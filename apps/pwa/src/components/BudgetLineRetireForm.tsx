import { useState } from 'react'
import { Select, Text } from '@mantine/core'
import { DateInput } from '@mantine/dates'
import type { BudgetLine } from '../hooks/useBudgetLines'
import { useFormSubmit } from '../hooks/useFormSubmit'
import {
  LIFESPAN_COPY,
  retireFailureMessage,
  type BudgetLineRetirement,
} from '../lib/budgetLineLifespan'
import { FormShell } from './FormShell'

interface BudgetLineRetireFormProps {
  line: Pick<BudgetLine, 'name' | 'starts_on' | 'retired_on'>
  /** The household's local day, the default stop day. */
  today: string
  /** Whether the line is the household default on a day or later, so stopping it needs a new one. */
  isDefaultFrom: (day: string) => boolean
  /** The lines that may take over as the default on a day. */
  defaultCandidates: (day: string) => { id: string; name: string }[]
  onSubmit: (retirement: BudgetLineRetirement) => Promise<void>
  onCancel: () => void
}

/**
 * The "Stop budgeting" form: the day the line stops (today by default, after
 * its start) and, where the line is the household default then, the item that
 * takes over. The line leaves the plan from that day; its counted spending stays.
 */
export function BudgetLineRetireForm({
  line,
  today,
  isDefaultFrom,
  defaultCandidates,
  onSubmit,
  onCancel,
}: BudgetLineRetireFormProps) {
  const [retireOn, setRetireOn] = useState<string | null>(today)
  const [newDefaultLineId, setNewDefaultLineId] = useState<string | null>(null)
  // A Temporary line with an end still to come can only stop before it.
  const dayError =
    retireOn === null
      ? undefined
      : retireOn <= line.starts_on
        ? LIFESPAN_COPY.changeBeforeStart
        : line.retired_on && retireOn >= line.retired_on
          ? LIFESPAN_COPY.changeAfterEnd
          : undefined
  const needsNewDefault = retireOn !== null && isDefaultFrom(retireOn)
  const candidates = retireOn ? defaultCandidates(retireOn) : []
  const canSubmit =
    retireOn !== null && dayError === undefined && (!needsNewDefault || newDefaultLineId !== null)

  const { submitting, error, handleSubmit } = useFormSubmit({
    canSubmit,
    errorMessage: retireFailureMessage,
    onSubmit,
    buildInput: (): BudgetLineRetirement => ({
      retireOn: retireOn ?? today,
      newDefaultLineId: needsNewDefault ? newDefaultLineId : null,
    }),
  })

  return (
    <FormShell
      onSubmit={handleSubmit}
      error={error}
      submitting={submitting}
      canSubmit={canSubmit}
      submitLabel="Stop budgeting"
      onCancel={onCancel}
    >
      <Text size="sm" fw={600}>
        Stop budgeting for {line.name}
      </Text>
      <DateInput
        label="Stop on"
        size="sm"
        description={LIFESPAN_COPY.stopDescription}
        valueFormat="D MMM YYYY"
        value={retireOn}
        onChange={setRetireOn}
        error={dayError}
      />
      {needsNewDefault && (
        <Select
          label="New default item"
          size="sm"
          description={LIFESPAN_COPY.newDefaultDescription}
          placeholder="Pick an item"
          data={candidates.map((candidate) => ({ value: candidate.id, label: candidate.name }))}
          value={newDefaultLineId}
          onChange={setNewDefaultLineId}
          clearable
          searchable
        />
      )}
    </FormShell>
  )
}
