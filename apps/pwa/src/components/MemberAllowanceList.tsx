import { Link } from 'react-router-dom'
import { ActionIcon, Badge, Group, Progress, Stack, Text, Title } from '@mantine/core'
import { IconChevronRight } from '@tabler/icons-react'
import { summariseAllowances, type AllowanceSummary } from '@nest/plan'
import type { BudgetLine } from '../hooks/useBudgetLines'
import { useInlineEditing } from '../hooks/useInlineEditing'
import type { MemberAllowance, MemberAllowanceInput } from '../hooks/useMemberAllowances'
import { allowanceName, toPlanAllowance, toPlanDrawableLine } from '../lib/allowances'
import { fundingRoute } from '../lib/budgetLineRoute'
import { formatFrequency } from '../lib/frequency'
import { formatPerFortnight } from '../lib/money'
import type { ItemSpend } from '../lib/spend'
import { ItemSpendLine } from './ActualSpend'
import { AppCard } from './AppCard'
import { BudgetLineItem } from './BudgetLineItem'
import { EditAction } from './EditAction'
import { MemberAllowanceForm } from './MemberAllowanceForm'
import { MoneyText } from './MoneyText'
import { RulesAction } from './RulesAction'

interface MemberAllowanceListProps {
  members: { id: string; name: string }[]
  allowances: MemberAllowance[]
  /** The signed-in member; only their allowance shows what is drawn from it. */
  currentMemberId: string | null
  /** The signed-in member's budget lines, so their allowance can total what is drawn from it. */
  lines: BudgetLine[]
  /** The household's accounts, offered as an allowance's funding account. */
  accounts?: { id: string; name: string }[]
  onUpdate: (id: string, input: MemberAllowanceInput) => Promise<void>
  /** Each member's allowance spend; omitted shows none. */
  spendOf?: ((memberId: string) => ItemSpend | null) | undefined
  /** Opens the signed-in member's allowance rules; omitted, as in planning mode, shows none. */
  onRules?: ((memberId: string, name: string) => void) | undefined
}

/**
 * One member's allowance: its amount and cadence for everyone, and for its owner
 * alone what is drawn from it and what is left.
 */
function AllowanceCard({
  allowance,
  memberName,
  summary,
  own,
  spend,
  onEdit,
  onRules,
}: {
  allowance: MemberAllowance
  memberName: string
  summary: AllowanceSummary
  /** Whether the allowance is the signed-in member's; a co-member's drawn lines are private. */
  own: boolean
  spend: ItemSpend | null | undefined
  onEdit: () => void
  onRules?: (() => void) | undefined
}) {
  const { drawn, remaining } = summary
  const share = summary.allowance.fortnightlyCents
  const used = share === 0 ? 0 : Math.min(100, (drawn.fortnightlyCents / share) * 100)
  return (
    <AppCard withBorder padding="xs">
      <Stack gap={6}>
        <Group justify="space-between" wrap="nowrap" gap="sm">
          <Stack gap={2} style={{ minWidth: 0 }}>
            <Text fw={600} size="sm" truncate>
              {allowanceName(memberName)}
            </Text>
            <Group gap={6} wrap="nowrap">
              <MoneyText cents={allowance.amount_cents} size="xs" c="dimmed" />
              <Badge size="xs" variant="default">
                {formatFrequency(allowance.frequency, allowance.interval_count)}
              </Badge>
              <Text size="xs" c="dimmed">
                {formatPerFortnight(summary.allowance.fortnightlyCents)}
              </Text>
            </Group>
          </Stack>
          <Group gap="xxs" wrap="nowrap" style={{ flexShrink: 0 }}>
            {onRules && <RulesAction name={allowanceName(memberName)} onClick={onRules} />}
            <EditAction onClick={onEdit} />
            {own && (
              <ActionIcon
                component={Link}
                to="/allowance"
                variant="subtle"
                aria-label="Open allowance items"
              >
                <IconChevronRight size={16} />
              </ActionIcon>
            )}
          </Group>
        </Group>
        {own && (
          <>
            <Progress
              value={used}
              color="positive"
              size="sm"
              aria-label={`${allowanceName(memberName)} drawn`}
            />
            <Group justify="space-between" gap="sm">
              <Text size="xs" c="dimmed">
                Drawn {formatPerFortnight(drawn.fortnightlyCents)}
              </Text>
              <Group gap={4}>
                <Text size="xs" c="dimmed">
                  Left
                </Text>
                <MoneyText cents={Math.max(0, remaining.fortnightlyCents)} size="xs" fw={600} />
              </Group>
            </Group>
          </>
        )}
        {spend && <ItemSpendLine title={allowanceName(memberName)} spend={spend} />}
      </Stack>
    </AppCard>
  )
}

/**
 * Each household member's permanent spending allowance: an amount a person can
 * spend on themselves, edited but never deleted. The owner sees the budget items drawn from it counted against it and
 * what is left alongside; to everyone else it is just the amount and cadence. Money stays pooled — the
 * allowance is a budgeting envelope, not a separate account.
 */
export function MemberAllowanceList({
  members,
  allowances,
  currentMemberId,
  lines,
  accounts = [],
  onUpdate,
  spendOf,
  onRules,
}: MemberAllowanceListProps) {
  const { editingId, startEditing, close } = useInlineEditing<string>()
  const summaries = new Map(
    summariseAllowances(lines.map(toPlanDrawableLine), allowances.map(toPlanAllowance)).map(
      (summary) => [summary.memberId, summary],
    ),
  )

  return (
    <Stack gap="xs">
      <Title order={3} size="h5">
        Spending allowances
      </Title>
      <Text size="xs" c="dimmed">
        An amount each person can spend on themselves. Items drawn from it count against it, not on
        top of it.
      </Text>
      {members.map((member) => {
        const allowance = allowances.find((candidate) => candidate.member_id === member.id)
        const summary = summaries.get(member.id)
        if (!allowance || !summary) return null
        if (editingId === allowance.id) {
          return (
            <MemberAllowanceForm
              key={member.id}
              memberName={member.name}
              initial={allowance}
              accounts={accounts}
              drawnAnnualCents={summary.drawn.annualCents}
              onSubmit={async (input) => {
                await onUpdate(allowance.id, input)
                close()
              }}
              onCancel={close}
            />
          )
        }
        if (member.id !== currentMemberId) {
          const account = accounts.find(
            (candidate) => candidate.id === allowance.destination_account_id,
          )
          return (
            <BudgetLineItem
              key={member.id}
              line={{
                name: allowanceName(member.name),
                amount_cents: allowance.amount_cents,
                frequency: allowance.frequency,
                interval_count: allowance.interval_count,
                management_url: null,
              }}
              route={account && fundingRoute(account.name)}
              onEdit={() => startEditing(allowance.id)}
              spend={spendOf?.(member.id)}
            />
          )
        }
        return (
          <AllowanceCard
            key={member.id}
            allowance={allowance}
            memberName={member.name}
            summary={summary}
            own={member.id === currentMemberId}
            spend={spendOf?.(member.id)}
            onEdit={() => startEditing(allowance.id)}
            onRules={
              member.id === currentMemberId && onRules
                ? () => onRules(member.id, allowanceName(member.name))
                : undefined
            }
          />
        )
      })}
    </Stack>
  )
}
