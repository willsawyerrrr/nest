import { ActionIcon, Anchor, Group, Stack, Text } from '@mantine/core'
import { IconChevronLeft, IconChevronRight } from '@tabler/icons-react'
import { moneyColor } from '../lib/money'
import {
  CUT_NOTE,
  isCut,
  periodLabel,
  spendHeading,
  type BudgetSpendPeriods,
  type GroupSpend,
  type ItemSpend,
} from '../lib/spend'
import { AppCard } from './AppCard'
import { FormError } from './FormError'
import { SpendingRangeSwitch } from './PeriodSwitch'

/**
 * The Spending screen's actual-spend controls: the switch between pay cycle and
 * calendar month, the reconciled span with steppers back and forward (never past
 * the current one), the spend counting toward Not budgeted, and the way into Not budgeted's rules.
 */
export function ActualSpendBar({
  noun,
  periods,
  isCurrent,
  notBudgeted,
  failed,
  onPrevious,
  onNext,
  onNotBudgetedRules,
}: {
  /** One of the spans shown, as in "Spent this fortnight". */
  noun: string
  periods: BudgetSpendPeriods | null
  isCurrent: boolean
  /** `$45.10 not budgeted`; null while it loads. */
  notBudgeted: string | null
  failed: boolean
  onPrevious: () => void
  onNext: () => void
  /** Opens Not budgeted's rules; omitted, as in planning mode, shows no link. */
  onNotBudgetedRules?: (() => void) | undefined
}) {
  return (
    <AppCard density="compact">
      <Stack gap={4}>
        <SpendingRangeSwitch />
        <Group justify="space-between" wrap="nowrap">
          <ActionIcon variant="default" aria-label={`Previous ${noun}`} onClick={onPrevious}>
            <IconChevronLeft size={14} />
          </ActionIcon>
          <Stack gap={0} align="center">
            <Text size="xs" c="dimmed">
              {spendHeading(noun, isCurrent)}
            </Text>
            <Text size="sm" fw={600} ff="monospace" aria-label={`Reconciled ${noun}`}>
              {periods ? periodLabel(periods.shown) : ' '}
            </Text>
          </Stack>
          <ActionIcon
            variant="default"
            aria-label={`Next ${noun}`}
            onClick={onNext}
            disabled={isCurrent}
          >
            <IconChevronRight size={14} />
          </ActionIcon>
        </Group>
        {periods && isCut(periods) && (
          <Text size="xs" c="dimmed" ta="center">
            {CUT_NOTE}
          </Text>
        )}
        <Group justify="space-between" wrap="nowrap" gap="xs">
          <Text size="xs" c="dimmed">
            {notBudgeted ?? ' '}
          </Text>
          {onNotBudgetedRules && (
            <Anchor
              component="button"
              type="button"
              size="xs"
              fw={600}
              onClick={onNotBudgetedRules}
            >
              Not budgeted rules
            </Anchor>
          )}
        </Group>
        {failed && <FormError>Could not load spending. Please try again.</FormError>}
      </Stack>
    </AppCard>
  )
}

function SpendRow({
  title,
  label,
  text,
  remaining,
  leftCents,
}: {
  title: string
  label: string
  text: string
  remaining: string
  leftCents: number
}) {
  return (
    <Group
      justify="space-between"
      wrap="nowrap"
      gap="xs"
      aria-label={`${title} ${label} ${text}, ${remaining}`}
    >
      <Text size="xs" c="dimmed">
        {text}
      </Text>
      <Text size="xs" c={moneyColor(leftCents) ?? 'dimmed'} style={{ flexShrink: 0 }}>
        {remaining}
      </Text>
    </Group>
  )
}

/** An item's or allowance's spend beneath it: over its own window, and the year to date against what should have accrued. */
export function ItemSpendLine({ title, spend }: { title: string; spend: ItemSpend }) {
  return (
    <Stack gap={0} px={4}>
      <SpendRow
        title={title}
        label="spent"
        text={spend.period}
        remaining={spend.remaining}
        leftCents={spend.leftCents}
      />
      {spend.toDate && spend.toDateRemaining && (
        <SpendRow
          title={title}
          label="spent to date"
          text={spend.toDate}
          remaining={spend.toDateRemaining}
          leftCents={spend.toDateLeftCents}
        />
      )}
    </Stack>
  )
}

/** A group's spend beneath its planned subtotal: what was spent, and what is left or by how much it went over. */
export function GroupSpendLine({ title, spend }: { title: string; spend: GroupSpend }) {
  return (
    <Group justify="space-between" wrap="nowrap">
      <Text size="sm" c="dimmed" aria-label={`${title} actual spend ${spend.spent}`}>
        {spend.spent}
      </Text>
      <Text
        size="sm"
        c={moneyColor(spend.leftCents) ?? 'dimmed'}
        aria-label={`${title} left to spend ${spend.remaining}`}
      >
        {spend.remaining}
      </Text>
    </Group>
  )
}
