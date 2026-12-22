import type { ReactNode } from 'react'
import { Group, Stack, Text, Title } from '@mantine/core'
import type { PlanPeriod } from '@nest/plan'
import { formatPer } from '../lib/money'
import type { GroupSpend } from '../lib/spend'
import { PERIOD_COPY } from '../lib/viewPeriod'
import { GroupSpendLine } from './ActualSpend'

interface GroupSectionProps {
  title: string
  /** The planned subtotal for `period`. */
  subtotalCents: number
  period: PlanPeriod
  /** The group's actual spend against its subtotal; omitted or null shows none. */
  spend?: GroupSpend | null | undefined
  children: ReactNode
}

/** A titled budget section with its planned subtotal, any actual spend, and stacked contents. */
export function GroupSection({ title, subtotalCents, period, spend, children }: GroupSectionProps) {
  return (
    <Stack gap="xs">
      <Group justify="space-between" align="baseline" wrap="nowrap">
        <Title order={3} size="h5">
          {title}
        </Title>
        <Text fw={700} aria-label={`${title} ${PERIOD_COPY[period].adjective} subtotal`}>
          {formatPer(period, subtotalCents)}
        </Text>
      </Group>
      {spend && <GroupSpendLine title={title} spend={spend} />}
      {children}
    </Stack>
  )
}
