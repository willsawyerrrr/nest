import { useState } from 'react'
import { Button, Modal, SegmentedControl, SimpleGrid, Stack, Text } from '@mantine/core'
import { DateInput } from '@mantine/dates'
import type { PlanPeriod } from '@nest/plan'
import { useFormSubmit } from '../hooks/useFormSubmit'
import type { UsePayCycleResult } from '../hooks/usePayCycle'
import { offerCopy, PAY_CYCLE_COPY, startsLabel, type PayCycleSwitch } from '../lib/payCycle'
import { PERIOD_COPY } from '../lib/viewPeriod'
import { FormError } from './FormError'

const CADENCES = (Object.keys(PERIOD_COPY) as PlanPeriod[]).map((value) => ({
  value,
  label: PERIOD_COPY[value].title,
}))

interface PayCycleModalProps {
  payCycle: UsePayCycleResult
  opened: boolean
  onClose: () => void
}

/** Changes the household's pay cycle to any cadence, from any payday. */
export function PayCycleModal({ payCycle, opened, onClose }: PayCycleModalProps) {
  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={PAY_CYCLE_COPY.change}
      centered
      closeOnClickOutside={false}
    >
      {/* Mounted only while open, so each opening starts from the current cycle. */}
      {opened && <PayCycleForm payCycle={payCycle} offer={null} onClose={onClose} />}
    </Modal>
  )
}

/** Asks, once an inflow is saved, whether to switch to the pay cycle it calls for. */
export function PayCycleOffer({ payCycle }: { payCycle: UsePayCycleResult }) {
  const { offer, dismissOffer } = payCycle
  return (
    <Modal
      opened={offer !== null}
      onClose={dismissOffer}
      title={offer && offerCopy(offer).title}
      centered
      closeOnClickOutside={false}
    >
      {offer && <PayCycleForm payCycle={payCycle} offer={offer} onClose={dismissOffer} />}
    </Modal>
  )
}

function PayCycleForm({
  payCycle,
  offer,
  onClose,
}: {
  payCycle: UsePayCycleResult
  offer: PayCycleSwitch | null
  onClose: () => void
}) {
  const [initial] = useState(() => ({
    cadence: payCycle.pending?.cadence ?? payCycle.cadence,
    payday: payCycle.nextPayday,
  }))
  const [cadence, setCadence] = useState(offer?.cadence ?? initial.cadence)
  const [payday, setPayday] = useState(offer ? offer.firstPayday : initial.payday)
  const canSave =
    payday !== null && (offer !== null || cadence !== initial.cadence || payday !== initial.payday)
  const copy = offer && offerCopy(offer)
  const { submitting, error, handleSubmit } = useFormSubmit({
    canSubmit: canSave,
    buildInput: () => payday!,
    onSubmit: async (day) => {
      await payCycle.change(cadence, day)
      onClose()
    },
    errorMessage: PAY_CYCLE_COPY.saveError,
  })

  return (
    <form onSubmit={handleSubmit}>
      <Stack gap="md">
        <Text size="sm" c="dimmed">
          {copy?.message ?? PAY_CYCLE_COPY.effects}
        </Text>
        {!offer && (
          <SegmentedControl
            fullWidth
            aria-label="Pay cycle"
            value={cadence}
            onChange={setCadence}
            data={CADENCES}
          />
        )}
        <DateInput
          label="Payday"
          description={PAY_CYCLE_COPY.paydayDescription}
          placeholder="Choose a day"
          valueFormat="D MMM YYYY"
          clearable
          value={payday}
          onChange={setPayday}
        />
        {canSave && (
          <Text size="sm" fw={500}>
            {startsLabel(payday, payCycle.today)}
          </Text>
        )}
        {error && <FormError>{error}</FormError>}
        <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm">
          <Button type="submit" disabled={!canSave} loading={submitting}>
            {copy?.accept ?? 'Save'}
          </Button>
          <Button type="button" variant="default" onClick={onClose} disabled={submitting}>
            {copy?.decline ?? 'Cancel'}
          </Button>
        </SimpleGrid>
      </Stack>
    </form>
  )
}
