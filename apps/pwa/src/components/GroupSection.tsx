import type { ReactNode } from 'react'
import { Group, Stack, Text, Title } from '@mantine/core'
import { formatPerFortnight } from '../lib/money'
import type { GroupSpend } from '../lib/spend'
import { GroupSpendLine } from './ActualSpend'

interface GroupSectionProps {
  title: string
  subtotalCents: number
  /** The group's actual spend against its subtotal; omitted or null shows none. */
  spend?: GroupSpend | null | undefined
  children: ReactNode
}

/** A titled budget section with its fortnightly subtotal, any actual spend, and stacked contents. */
export function GroupSection({ title, subtotalCents, spend, children }: GroupSectionProps) {
  return (
    <Stack gap="xs">
      <Group justify="space-between" align="baseline" wrap="nowrap">
        <Title order={3} size="h5">
          {title}
        </Title>
        <Text fw={700} aria-label={`${title} fortnightly subtotal`}>
          {formatPerFortnight(subtotalCents)}
        </Text>
      </Group>
      {spend && <GroupSpendLine title={title} spend={spend} />}
      {children}
    </Stack>
  )
}
