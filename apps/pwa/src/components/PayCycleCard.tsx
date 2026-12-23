import { useState } from 'react'
import { Alert, Badge, Button, Group, Stack, Text, Title } from '@mantine/core'
import type { UsePayCycleResult } from '../hooks/usePayCycle'
import { nextPaydayLabel, PAY_CYCLE_COPY, pendingLabel } from '../lib/payCycle'
import { PERIOD_COPY } from '../lib/viewPeriod'
import { AppCard } from './AppCard'
import { PayCycleModal } from './PayCycleModal'

/** The household's pay cycle: what is in force, the change to come, and changing it. */
export function PayCycleCard({ payCycle }: { payCycle: UsePayCycleResult }) {
  const { loaded, cadence, nextPayday, pending } = payCycle
  const [changing, setChanging] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [failed, setFailed] = useState(false)

  const cancel = async () => {
    setCancelling(true)
    setFailed(false)
    try {
      await payCycle.cancelPending()
    } catch {
      setFailed(true)
    } finally {
      setCancelling(false)
    }
  }

  return (
    <AppCard>
      <Stack gap="md">
        <Title order={3} size="h5">
          Pay cycle
        </Title>
        <Stack gap={2}>
          <Text fw={600}>{loaded ? PERIOD_COPY[cadence].title : ' '}</Text>
          <Text size="sm" c="dimmed">
            {loaded ? nextPaydayLabel(nextPayday) : ' '}
          </Text>
        </Stack>
        {pending && (
          <Group gap="xs">
            <Badge variant="light" color="info">
              {pendingLabel(pending, cadence)}
            </Badge>
            <Button
              size="compact-xs"
              variant="subtle"
              color="red"
              loading={cancelling}
              onClick={() => void cancel()}
            >
              Cancel this change
            </Button>
          </Group>
        )}
        {failed && (
          <Alert
            color="negative"
            variant="light"
            title="Couldn’t cancel the change"
            onClose={() => setFailed(false)}
            withCloseButton
            closeButtonLabel="Dismiss"
          >
            {PAY_CYCLE_COPY.saveError}
          </Alert>
        )}
        <Text size="sm" c="dimmed">
          {PAY_CYCLE_COPY.effects}
        </Text>
        <Button variant="light" disabled={!loaded} onClick={() => setChanging(true)}>
          {PAY_CYCLE_COPY.change}
        </Button>
      </Stack>
      <PayCycleModal payCycle={payCycle} opened={changing} onClose={() => setChanging(false)} />
    </AppCard>
  )
}
