import { Fragment, useState } from 'react'
import {
  ActionIcon,
  Button,
  Divider,
  Group,
  SegmentedControl,
  Select,
  Text,
  TextInput,
} from '@mantine/core'
import { IconCircleMinus } from '@tabler/icons-react'
import { useFormSubmit } from '../hooks/useFormSubmit'
import type { GiftBudget, GiftPurchase, GiftRecipient } from '../hooks/useGifts'
import type { GiftLinkRecipient } from '../lib/giftCandidates'
import { compareRecipients } from '../lib/gifts'
import {
  canSubmitSplit,
  newGiftSplitPortion,
  splitDraftOf,
  splitLeftCents,
  splitRpcPortions,
  type GiftSplitDestination,
  type GiftSplitDraft,
  type GiftSplitPortion,
  type GiftSplitRpcPortion,
} from '../lib/giftSplit'
import { centsToDollars, dollarsToCents, formatCents } from '../lib/money'
import { FormShell } from './FormShell'
import { MoneyInput } from './MoneyInput'

/** What a purchase row needs to split its purchase, shared by every card listing purchases. */
export interface GiftSplitSupport {
  /** Every purchase the member can see, so a linked purchase's split is found whole. */
  purchases: GiftPurchase[]
  budgets: GiftBudget[]
  /** The gifts a portion may count against, each recipient with their occasions. */
  recipientChoices: GiftLinkRecipient[]
  /** Every recipient, offered as an ad hoc portion's optional tag. */
  recipients: GiftRecipient[]
  /** The household's ad hoc buffer id, or null before its first edit. */
  discretionaryBudgetId: string | null
  onSplit: (purchaseId: string, portions: GiftSplitRpcPortion[]) => Promise<void>
}

const DESTINATIONS: { label: string; value: GiftSplitDestination }[] = [
  { label: 'A gift', value: 'gift' },
  { label: 'Ad hoc', value: 'adhoc' },
  { label: 'Unassigned', value: 'unassigned' },
]

interface GiftSplitFormProps {
  draft: GiftSplitDraft
  recipientChoices: GiftLinkRecipient[]
  recipients: GiftRecipient[]
  submitLabel: string
  /** A line said before the portions' total, e.g. what the date follows. */
  caption?: string
  errorMessage: string
  onSubmit: (draft: GiftSplitDraft) => Promise<void>
  onCancel: () => void
}

/**
 * Divides a whole amount into portions, each counting against a gift, the ad
 * hoc buffer, or nothing yet, saved only once they add up. A lone portion is the
 * whole amount, so it shows no amount field. Persistence is the caller's.
 */
export function GiftSplitForm({
  draft: initial,
  recipientChoices,
  recipients,
  submitLabel,
  caption,
  errorMessage,
  onSubmit,
  onCancel,
}: GiftSplitFormProps) {
  const [draft, setDraft] = useState(initial)
  const left = splitLeftCents(draft)
  const multiple = draft.portions.length > 1
  const tagOptions = [...recipients]
    .sort(compareRecipients)
    .map((recipient) => ({ value: recipient.id, label: recipient.name }))

  const { submitting, error, handleSubmit } = useFormSubmit({
    canSubmit: canSubmitSplit(draft),
    errorMessage,
    buildInput: () => draft,
    onSubmit,
  })

  function update(key: string, fields: Partial<GiftSplitPortion>) {
    setDraft((current) => ({
      ...current,
      portions: current.portions.map((portion) =>
        portion.key === key ? { ...portion, ...fields } : portion,
      ),
    }))
  }

  // A second portion starts with what is left, the first taking the whole until
  // then; it inherits the first's description, the common case being one shop.
  function addPortion() {
    setDraft((current) => {
      const portions =
        current.portions.length === 1 &&
        dollarsToCents(current.portions[0]!.amount) !== current.totalCents
          ? [{ ...current.portions[0]!, amount: centsToDollars(current.totalCents) }]
          : current.portions
      return {
        ...current,
        portions: [
          ...portions,
          newGiftSplitPortion({
            amount: centsToDollars(Math.max(0, splitLeftCents({ ...current, portions }))),
            description: portions[0]?.description ?? '',
          }),
        ],
      }
    })
  }

  function removePortion(key: string) {
    setDraft((current) => ({
      ...current,
      portions: current.portions.filter((portion) => portion.key !== key),
    }))
  }

  const total = `Portions add up to ${formatCents(draft.totalCents)}.`

  return (
    <FormShell
      onSubmit={handleSubmit}
      error={error}
      submitting={submitting}
      canSubmit={canSubmitSplit(draft)}
      submitLabel={submitLabel}
      onCancel={onCancel}
    >
      {draft.portions.map((portion, index) => {
        const chosenRecipient = recipientChoices.find(
          (choice) => choice.value === portion.recipientId,
        )
        return (
          <Fragment key={portion.key}>
            {index > 0 && <Divider />}
            <Group gap="xs" wrap="nowrap">
              <SegmentedControl
                fullWidth
                size="sm"
                aria-label="Counts against"
                style={{ flex: 1 }}
                value={portion.destination}
                onChange={(value) =>
                  update(portion.key, { destination: value as GiftSplitDestination })
                }
                data={DESTINATIONS}
              />
              {multiple && (
                <ActionIcon
                  variant="subtle"
                  color="red"
                  aria-label="Remove portion"
                  onClick={() => removePortion(portion.key)}
                >
                  <IconCircleMinus size={16} />
                </ActionIcon>
              )}
            </Group>

            {portion.destination === 'gift' && (
              <>
                {/* An unset select takes `null`, not `''`: a `Select` shows its
                    placeholder for the former and keeps its last label for the latter. */}
                <Select
                  label="Recipient"
                  size="sm"
                  placeholder="Choose a recipient"
                  data={recipientChoices.map(({ value, label }) => ({ value, label }))}
                  value={portion.recipientId || null}
                  onChange={(value) => {
                    // A recipient's occasions are their own, so switching recipient
                    // starts the occasion afresh — on their sole one where they have one.
                    const next = recipientChoices.find((choice) => choice.value === value)
                    update(portion.key, {
                      recipientId: value ?? '',
                      budgetId: next?.occasions.length === 1 ? next.occasions[0]!.value : '',
                    })
                  }}
                  allowDeselect={false}
                  disabled={recipientChoices.length === 0}
                />
                <Select
                  label="Occasion"
                  size="sm"
                  placeholder={chosenRecipient ? 'Choose an occasion' : 'Choose a recipient first'}
                  data={chosenRecipient?.occasions ?? []}
                  value={portion.budgetId || null}
                  onChange={(value) => update(portion.key, { budgetId: value ?? '' })}
                  allowDeselect={false}
                  disabled={!chosenRecipient}
                />
                {recipientChoices.length === 0 && (
                  <Text size="xs" c="dimmed">
                    No gift budgets yet — add one to count a portion against a gift.
                  </Text>
                )}
              </>
            )}

            {portion.destination === 'adhoc' &&
              (draft.discretionaryBudgetId === null ? (
                <Text size="xs" c="dimmed">
                  Set the ad hoc gifts budget before counting a portion against it.
                </Text>
              ) : (
                <Select
                  label="Recipient"
                  description="Optional. Record-keeping only — this doesn't budget for them."
                  size="sm"
                  placeholder="Untagged"
                  clearable
                  clearButtonProps={{ 'aria-label': 'Clear recipient' }}
                  data={tagOptions}
                  value={portion.tagRecipientId}
                  onChange={(value) => update(portion.key, { tagRecipientId: value })}
                />
              ))}

            <TextInput
              label="Description"
              size="sm"
              value={portion.description}
              onChange={(event) => update(portion.key, { description: event.currentTarget.value })}
            />

            {multiple && (
              <MoneyInput
                label="Amount"
                size="sm"
                min={0}
                hideControls
                value={portion.amount}
                onChange={(amount) => update(portion.key, { amount })}
              />
            )}
          </Fragment>
        )
      })}

      <Group justify="space-between">
        <Button size="xs" variant="light" onClick={addPortion}>
          Add portion
        </Button>
        {multiple && (
          <Text
            size="sm"
            fw={600}
            c={left === 0 ? 'dimmed' : 'negative'}
            style={{ fontVariantNumeric: 'tabular-nums lining-nums' }}
          >
            {left < 0 ? `Over by ${formatCents(-left)}` : `Left to split ${formatCents(left)}`}
          </Text>
        )}
      </Group>

      <Text size="xs" c="dimmed">
        {caption ? `${caption} ${total}` : total}
      </Text>
    </FormShell>
  )
}

/** Splits a purchase, or the whole card payment it is a portion of, across gifts. */
export function GiftPurchaseSplitForm({
  purchase,
  support,
  onDone,
}: {
  purchase: GiftPurchase
  support: GiftSplitSupport
  onDone: () => void
}) {
  return (
    <GiftSplitForm
      draft={splitDraftOf(
        purchase,
        support.purchases,
        support.budgets,
        support.discretionaryBudgetId,
      )}
      recipientChoices={support.recipientChoices}
      recipients={support.recipients}
      submitLabel="Save split"
      {...(purchase.transaction_id !== null && { caption: 'Splits the whole card payment.' })}
      errorMessage="Could not split this purchase. Please try again."
      onSubmit={async (draft) => {
        await support.onSplit(purchase.id, splitRpcPortions(draft))
        onDone()
      }}
      onCancel={onDone}
    />
  )
}
