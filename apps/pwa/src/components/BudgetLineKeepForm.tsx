import { Button, Text } from '@mantine/core'
import type { BudgetLine } from '../hooks/useBudgetLines'
import { useFormSubmit } from '../hooks/useFormSubmit'
import { endsLabel, keepFailureMessage, LIFESPAN_COPY } from '../lib/budgetLineLifespan'
import { FormShell } from './FormShell'

interface BudgetLineKeepFormProps {
  line: Pick<BudgetLine, 'name' | 'retired_on'>
  /** The change coming to the line, as `changeLabel` names it; without one, only its end is coming. */
  change?: string | undefined
  /** Keeps the line as it is: cancels the change, or clears the end. */
  onSubmit: () => Promise<void>
  /** Opens the change to replace it with another. */
  onEditChange?: (() => void) | undefined
  onCancel: () => void
}

/** What is coming to a line, a change or an end, to cancel or, for a change, replace. */
export function BudgetLineKeepForm({
  line,
  change,
  onSubmit,
  onEditChange,
  onCancel,
}: BudgetLineKeepFormProps) {
  const { submitting, error, handleSubmit } = useFormSubmit({
    canSubmit: true,
    errorMessage: keepFailureMessage,
    onSubmit,
    buildInput: () => undefined,
  })
  return (
    <FormShell
      onSubmit={handleSubmit}
      error={error}
      submitting={submitting}
      canSubmit
      submitLabel={change ? 'Cancel change' : 'Keep budgeting'}
      onCancel={onCancel}
      cancelLabel="Close"
      status={
        change &&
        onEditChange && (
          <Button type="button" variant="default" onClick={onEditChange}>
            Edit change
          </Button>
        )
      }
    >
      <Text size="sm" fw={600}>
        {change ? `Upcoming change to ${line.name}` : `Keep budgeting for ${line.name}`}
      </Text>
      <Text size="sm" c="dimmed">
        {change
          ? `${change}. ${LIFESPAN_COPY.cancelChangeDescription}`
          : `${line.retired_on ? `${endsLabel(line.retired_on)}. ` : ''}${LIFESPAN_COPY.keepDescription}`}
      </Text>
    </FormShell>
  )
}
