import { NumberInput } from '@mantine/core'
import { MoneyInput } from './MoneyInput'

interface GoalSettingsFieldsProps {
  interestRate: number | string
  onInterestRateChange: (value: number | string) => void
  plannedContribution: number | string
  onPlannedContributionChange: (value: number | string) => void
  /** Whether the goal is saved in instalments, whose own dates the interest never moves. */
  inInstalments?: boolean
}

/** The fields only Nest's projections read, on every goal's form. */
export function GoalSettingsFields({
  interestRate,
  onInterestRateChange,
  plannedContribution,
  onPlannedContributionChange,
  inInstalments = false,
}: GoalSettingsFieldsProps) {
  return (
    <>
      <NumberInput
        label="Modelled interest rate (% p.a.)"
        size="sm"
        description={
          inInstalments
            ? 'Optional. Counts the interest this money earns in your tax estimate.'
            : 'Optional. Compounds fortnightly in the projected ETA and required contribution.'
        }
        suffix="%"
        decimalScale={2}
        min={0}
        max={100}
        hideControls
        value={interestRate}
        onChange={onInterestRateChange}
      />

      {!inInstalments && (
        <MoneyInput
          label="Planned fortnightly contribution"
          size="sm"
          description="Optional. What this goal draws from freed-up saving once the goals above it finish. Blank draws the whole available amount."
          min={0}
          hideControls
          value={plannedContribution}
          onChange={onPlannedContributionChange}
        />
      )}
    </>
  )
}
