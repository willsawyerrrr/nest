import { SegmentedControl } from '@mantine/core'
import type { PlanPeriod } from '@nest/plan'
import { useSpendingRange, useViewPeriod } from '../hooks/useViewPeriod'
import { PERIOD_COPY, RANGE_COPY, viewPeriod, type SpendingRange } from '../lib/viewPeriod'

const PERIODS = (Object.keys(PERIOD_COPY) as PlanPeriod[]).map((value) => ({
  value,
  label: PERIOD_COPY[value].label,
}))

const RANGES = (Object.keys(RANGE_COPY) as SpendingRange[]).map((value) => ({
  value,
  label: RANGE_COPY[value].label,
}))

/** The Week / Fortnight / Month switch over the plan's figures, shared by every screen that shows them. */
export function PeriodSwitch() {
  return (
    <SegmentedControl
      fullWidth
      w="100%"
      maw={360}
      aria-label="Show amounts per"
      value={useViewPeriod()}
      onChange={viewPeriod.setPeriod}
      data={PERIODS}
    />
  )
}

/** The Pay cycle / Calendar month switch over actual spend. */
export function SpendingRangeSwitch() {
  return (
    <SegmentedControl
      fullWidth
      w="100%"
      maw={360}
      aria-label="Show spending over"
      value={useSpendingRange()}
      onChange={viewPeriod.setSpendingRange}
      data={RANGES}
    />
  )
}
