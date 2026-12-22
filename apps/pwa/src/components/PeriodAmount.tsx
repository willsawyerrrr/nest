import { Group, Text, type GroupProps } from '@mantine/core'
import type { PlanPeriod } from '@nest/plan'
import { PERIOD_COPY } from '../lib/viewPeriod'
import { ComparedAmount } from './ComparedAmount'

interface PeriodAmountProps extends GroupProps {
  /** The figure for `period`, in integer cents. */
  cents: number
  period: PlanPeriod
  /**
   * The real figure this one was proposed over. When given and different (and
   * planning mode is on), the amount reads `real → proposed (±Δ)` via
   * {@link ComparedAmount}; otherwise it is the plain figure.
   */
  baselineCents?: number
}

/**
 * The emphasised figure for a period with its dimmed suffix (`/ fn`), baseline-aligned.
 * Extra `Group` props (alignment, width) spread onto the wrapper so a caller can
 * place it in a fixed-width, right-aligned column.
 */
export function PeriodAmount({ cents, period, baselineCents, ...groupProps }: PeriodAmountProps) {
  return (
    <Group gap={2} wrap="nowrap" align="baseline" {...groupProps}>
      <ComparedAmount
        baselineCents={baselineCents ?? cents}
        proposedCents={cents}
        fw={700}
        size="sm"
      />
      <Text size="xs" c="dimmed">
        {PERIOD_COPY[period].suffix}
      </Text>
    </Group>
  )
}
