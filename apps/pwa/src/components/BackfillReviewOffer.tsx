import { useState } from 'react'
import { Alert, Button, Group, Stack, Text } from '@mantine/core'
import { DateInput } from '@mantine/dates'
import { useBackfillReview } from '../hooks/useBackfillReview'
import {
  BACKFILL_SCOPES,
  backfillAction,
  backfillOutcome,
  backfillRange,
  backfillSummary,
  type BackfillRange,
  type BackfillScope,
} from '../lib/backfillReview'
import { AppCard } from './AppCard'
import { EnumSegmentedControl } from './EnumSelect'

/**
 * Offers to mark the transactions a synced Up history brought in reviewed: all of
 * them, or those made up to or since a day. Marking or keeping them closes the
 * offer until a later sync brings in more. Renders nothing when there is nothing
 * to offer.
 */
export function BackfillReviewOffer() {
  const [scope, setScope] = useState<BackfillScope>('all')
  const [picked, setPicked] = useState<string | null>(null)
  const [busy, setBusy] = useState<'mark' | 'keep' | null>(null)
  const [failed, setFailed] = useState(false)
  const [marked, setMarked] = useState<number | null>(null)
  const { offer, selected, answer } = useBackfillReview(backfillRange(scope, picked))

  async function close(range: BackfillRange | null) {
    setBusy(range ? 'mark' : 'keep')
    setFailed(false)
    try {
      const count = await answer(range)
      setMarked(range ? count : null)
      setScope('all')
      setPicked(null)
    } catch {
      setFailed(true)
    } finally {
      setBusy(null)
    }
  }

  if (!offer) {
    return marked === null ? null : (
      <Alert
        color="positive"
        variant="light"
        p="xs"
        withCloseButton
        closeButtonLabel="Dismiss"
        onClose={() => setMarked(null)}
      >
        <Text size="sm">{backfillOutcome(marked)}</Text>
      </Alert>
    )
  }

  return (
    <AppCard density="compact">
      <Stack gap="sm">
        <Stack gap={2}>
          <Text fw={600}>Mark older transactions reviewed?</Text>
          <Text size="sm" c="dimmed">
            {backfillSummary(offer)}
          </Text>
        </Stack>
        <Group gap="sm" align="flex-end">
          <EnumSegmentedControl
            size="xs"
            aria-label="Which to mark reviewed"
            data={BACKFILL_SCOPES}
            value={scope}
            onChange={(next) => {
              setScope(next)
              setPicked(next === 'until' ? offer.lastOn : next === 'since' ? offer.firstOn : null)
            }}
            disabled={busy !== null}
          />
          {scope !== 'all' && (
            <DateInput
              size="xs"
              aria-label={scope === 'until' ? 'Last day to mark' : 'First day to mark'}
              valueFormat="D MMM YYYY"
              minDate={offer.firstOn}
              maxDate={offer.lastOn}
              value={picked}
              onChange={(day) => day && setPicked(day)}
              disabled={busy !== null}
              w={140}
            />
          )}
        </Group>
        {failed && (
          <Text size="sm" c="negative">
            That didn't save. Try again.
          </Text>
        )}
        <Group gap="xs">
          <Button
            size="xs"
            loading={busy === 'mark'}
            disabled={busy === 'keep' || !selected}
            onClick={() => void close(backfillRange(scope, picked))}
          >
            {backfillAction(selected)}
          </Button>
          <Button
            size="xs"
            variant="subtle"
            loading={busy === 'keep'}
            disabled={busy === 'mark'}
            onClick={() => void close(null)}
          >
            Keep them to review
          </Button>
        </Group>
      </Stack>
    </AppCard>
  )
}
