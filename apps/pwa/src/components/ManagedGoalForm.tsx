import { useState } from 'react'
import { Button, Divider, Group, Stack, Text } from '@mantine/core'
import { useFormSubmit } from '../hooks/useFormSubmit'
import type { Goal, GoalSettings } from '../hooks/useGoals'
import type { Saver } from '../hooks/useSavers'
import { formatIsoDate } from '../lib/dates'
import { effectiveBalanceCents } from '../lib/goalProjection'
import { interestBpsToPercent, interestPercentToBps } from '../lib/goals'
import { instalmentLabel, isMaybuy } from '../lib/managedInUp'
import { centsToDollars, dollarsToCents, formatCents } from '../lib/money'
import { canHaveUpApp, UP_APP_URL } from '../lib/upApp'
import { FormShell } from './FormShell'
import { GoalSettingsFields } from './GoalSettingsFields'

interface ManagedGoalFormProps {
  goal: Goal
  saver: Saver | undefined
  onSubmit: (settings: GoalSettings) => Promise<void>
  onCancel: () => void
}

/** A section title over its dimmed note. */
function Heading({ title, note }: { title: string; note: string }) {
  return (
    <Stack gap={4}>
      <Text size="sm" fw={600}>
        {title}
      </Text>
      <Text size="xs" c="dimmed">
        {note}
      </Text>
    </Stack>
  )
}

/**
 * The form for a goal Up manages: what Up set, read-only, above the planning
 * settings Nest keeps.
 */
export function ManagedGoalForm({ goal, saver, onSubmit, onCancel }: ManagedGoalFormProps) {
  const [interestRate, setInterestRate] = useState<number | string>(
    interestBpsToPercent(goal.annual_interest_bps),
  )
  const [plannedContribution, setPlannedContribution] = useState<number | string>(
    centsToDollars(goal.planned_contribution_cents),
  )
  const { submitting, error, handleSubmit } = useFormSubmit({
    canSubmit: true,
    errorMessage: 'Could not save this goal. Please try again.',
    onSubmit,
    buildInput: (): GoalSettings => ({
      annual_interest_bps: interestPercentToBps(interestRate),
      planned_contribution_cents: dollarsToCents(plannedContribution),
    }),
  })
  const maybuy = isMaybuy(goal)
  const balance = formatCents(effectiveBalanceCents(goal, saver))
  const date = goal.target_date ? formatIsoDate(goal.target_date) : 'None'
  const details = maybuy
    ? [
        ['Name', goal.name],
        ['Price', formatCents(goal.target_amount_cents)],
        ['Instalment', instalmentLabel(goal)],
        goal.maybuy_status === 'active'
          ? ['Last instalment', date]
          : ['Status', goal.maybuy_status === 'paused' ? 'Paused' : 'Saved'],
        ['Balance', balance],
      ]
    : [
        ['Name', goal.name],
        ['Target', formatCents(goal.target_amount_cents)],
        ['Target date', date],
        ['Balance', balance],
      ]

  return (
    <FormShell
      onSubmit={handleSubmit}
      error={error}
      submitting={submitting}
      submitLabel="Save settings"
      onCancel={onCancel}
    >
      <Heading
        title="Managed in Up"
        note={
          maybuy
            ? 'Up sets this Maybuy’s name, price, instalments and balance. Nest picks up changes when it next syncs.'
            : 'Up sets this goal’s name, target, date and balance. Nest picks up changes when it next syncs.'
        }
      />
      {details.map(([label, value]) => (
        <Group key={label} justify="space-between" wrap="nowrap">
          <Text size="sm" c="dimmed">
            {label}
          </Text>
          <Text size="sm">{value}</Text>
        </Group>
      ))}
      {canHaveUpApp() ? (
        <Button component="a" href={UP_APP_URL} variant="default">
          Open Up
        </Button>
      ) : (
        <Text size="xs" c="dimmed">
          Make changes in the Up app on your phone.
        </Text>
      )}
      <Divider />
      <Heading
        title="Nest planning settings"
        note={
          maybuy
            ? 'Only Nest uses this. The Maybuy’s own instalments fund it.'
            : 'Only Nest uses these. Fund the goal with a Savings or Investments budget line; until then, drag it under Upcoming to set its place.'
        }
      />
      <GoalSettingsFields
        interestRate={interestRate}
        onInterestRateChange={setInterestRate}
        plannedContribution={plannedContribution}
        onPlannedContributionChange={setPlannedContribution}
        inInstalments={maybuy}
      />
    </FormShell>
  )
}
