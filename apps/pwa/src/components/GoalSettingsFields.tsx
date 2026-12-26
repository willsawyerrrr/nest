import { NumberInput } from '@mantine/core'
import { MoneyInput } from './MoneyInput'

interface GoalSettingsFieldsProps {
  interestRate: number | string
  onInterestRateChange: (value: number | string) => void
  plannedContribution: number | string
  onPlannedContributionChange: (value: number | string) => void
}

/** The fields only Nest's projections read, on every goal's form. */
export function GoalSettingsFields({
  interestRate,
  onInterestRateChange,
  plannedContribution,
  onPlannedContributionChange,
}: GoalSettingsFieldsProps) {
  return (
    <>
      <NumberInput
        label="Modelled interest rate (% p.a.)"
        size="sm"
        description="Optional. Compounds fortnightly in the projected ETA and required contribution."
        suffix="%"
        decimalScale={2}
        min={0}
        max={100}
        hideControls
        value={interestRate}
        onChange={onInterestRateChange}
      />

      <MoneyInput
        label="Planned fortnightly contribution"
        size="sm"
        description="Optional. What this goal draws from freed-up saving once the goals above it finish. Blank draws the whole available amount."
        min={0}
        hideControls
        value={plannedContribution}
        onChange={onPlannedContributionChange}
      />
    </>
  )
}
