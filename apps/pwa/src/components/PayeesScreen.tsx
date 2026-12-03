import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Anchor, Group, Loader, Stack, Text, Title } from '@mantine/core'
import { suggestionText, type SpendChoiceSection } from '../lib/countsToward'
import type { PayeeSetupPresentation, PayeeSetupRow } from '../lib/payees'
import type { SpendTarget } from '../lib/spend'
import { RULE_ORDER_PATH } from '../lib/spendRules'
import { AppCard } from './AppCard'
import { RuleSuggestion, SpendTargetMenu } from './CountsTowardPicker'
import { EmptyState } from './EmptyState'
import { FormError } from './FormError'
import { MoneyText } from './MoneyText'
import { PageSection } from './PageSection'

function PayeeSummary({ row }: { row: PayeeSetupRow }) {
  return (
    <Group gap="xs" wrap="nowrap" align="flex-start">
      <Stack gap={2} style={{ flex: 1, minWidth: 0 }}>
        <Text size="sm" fw={600} truncate>
          {row.payee}
        </Text>
        <Text size="xs" c="dimmed">
          {row.detail}
        </Text>
      </Stack>
      <MoneyText cents={row.spentCents} size="sm" fw={600} ta="right" style={{ flexShrink: 0 }} />
    </Group>
  )
}

/** A payee still counting automatically: its spend, where it counts, a Send to menu, and any suggested rule. */
function PayeeRow({
  row,
  choices,
  onSend,
  onDismiss,
}: {
  row: PayeeSetupRow
  choices: readonly SpendChoiceSection[]
  onSend: (payee: string, target: SpendTarget) => Promise<string | null>
  onDismiss: (payee: string, target: SpendTarget) => void
}) {
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)

  async function send(target: SpendTarget) {
    setSaving(true)
    setFailure(null)
    setFailure(await onSend(row.payee, target))
    setSaving(false)
  }

  return (
    <Stack gap="xs" py={4} data-testid="payee-row">
      <PayeeSummary row={row} />
      <Group gap="xs" wrap="nowrap">
        <SpendTargetMenu
          choices={choices}
          current={null}
          label="Send to…"
          ariaLabel={`Send ${row.payee} to`}
          disabled={saving}
          onPick={(target) => target && void send(target)}
        />
        {saving && <Loader size="xs" />}
      </Group>
      {row.suggestion && (
        <RuleSuggestion
          text={suggestionText(row.payee, row.suggestion.name, row.suggestion.count)}
          disabled={saving}
          onAccept={() => void send(row.suggestion!.target)}
          onDismiss={() => onDismiss(row.payee, row.suggestion!.target)}
        />
      )}
      {failure && <FormError>{failure}</FormError>}
    </Stack>
  )
}

/**
 * The Payees screen (`/transactions/payees`): the past three months of spending
 * grouped by payee, largest first. Sending a payee to a budget item, the
 * member's own allowance or Not budgeted makes a rule for exactly that payee,
 * applied over those months; a payee members keep sending to one target offers
 * that rule. Payees rules already place are listed apart, beside a link to the
 * household's rule order.
 */
export function PayeesScreen({
  presentation,
  onSend,
  onDismiss,
}: {
  presentation: PayeeSetupPresentation
  onSend: (payee: string, target: SpendTarget) => Promise<string | null>
  onDismiss: (payee: string, target: SpendTarget) => void
}) {
  return (
    <PageSection
      title="Payees"
      intro="The past three months of spending by payee, largest first. Send a payee somewhere to make a rule for it, applied to those months too. A choice made on a transaction still beats every rule."
    >
      <AppCard density="compact">
        <Stack gap="xs">
          <Title order={2} size="h5">
            To sort
          </Title>
          {presentation.toSort.length === 0 && <EmptyState>Every payee is sorted.</EmptyState>}
          {presentation.toSort.map((row) => (
            <PayeeRow
              key={row.id}
              row={row}
              choices={presentation.choices}
              onSend={onSend}
              onDismiss={onDismiss}
            />
          ))}
        </Stack>
      </AppCard>
      {presentation.sorted.length > 0 && (
        <AppCard density="compact">
          <Stack gap="xs">
            <Title order={2} size="h5">
              Sorted by rules
            </Title>
            {presentation.sorted.map((row) => (
              <PayeeSummary key={row.id} row={row} />
            ))}
          </Stack>
        </AppCard>
      )}
      <Anchor
        component={Link}
        to={RULE_ORDER_PATH}
        state={{ from: '/transactions/payees' }}
        size="sm"
      >
        Rule order
      </Anchor>
    </PageSection>
  )
}
