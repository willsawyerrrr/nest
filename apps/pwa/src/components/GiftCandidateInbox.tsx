import { Fragment, useState, type ReactNode } from 'react'
import {
  ActionIcon,
  Badge,
  Button,
  Collapse,
  Group,
  Stack,
  Text,
  Title,
  UnstyledButton,
} from '@mantine/core'
import { useDisclosure } from '@mantine/hooks'
import {
  IconArrowBackUp,
  IconBan,
  IconChevronDown,
  IconChevronRight,
  IconGift,
} from '@tabler/icons-react'
import type { GiftRecipient } from '../hooks/useGifts'
import { formatIsoDate } from '../lib/dates'
import type {
  DismissedGiftCandidate,
  GiftCandidate,
  GiftLinkRecipient,
} from '../lib/giftCandidates'
import { linkDraftFor, splitLinkRows, type GiftSplitLinkRow } from '../lib/giftSplit'
import { AppCard } from './AppCard'
import { GiftSplitForm } from './GiftSplitForm'
import { ListRow } from './ListRow'
import { MoneyText } from './MoneyText'

interface GiftCandidateInboxProps {
  /** The unclaimed gift-category transactions, newest first. */
  candidates: GiftCandidate[]
  /** The candidates set aside as "not a gift", newest first. */
  dismissed: DismissedGiftCandidate[]
  /** The recipients a candidate may be linked to, with their occasions (own gifts excluded). */
  recipientChoices: GiftLinkRecipient[]
  /** Every recipient, offered as an ad hoc portion's optional tag. */
  recipients: GiftRecipient[]
  /** The household's ad hoc buffer id, or null before its first edit. */
  discretionaryBudgetId: string | null
  /** Links a candidate as one purchase per portion of its split. */
  onLink: (rows: GiftSplitLinkRow[]) => Promise<void>
  onDismiss: (transactionId: string) => Promise<void>
  onRestore: (dismissalId: string) => Promise<void>
}

/** A candidate's own words, falling back to a generic label for an unnamed transaction. */
function candidateLabel(candidate: GiftCandidate): string {
  return candidate.description || 'Card purchase'
}

/**
 * One candidate as a compact row: description and date on the left, a `Pending`
 * pill while the transaction is held, the amount as an aligned figure, then the
 * row's actions. The held-transaction note sits in the caption.
 */
function CandidateRow({ candidate, children }: { candidate: GiftCandidate; children?: ReactNode }) {
  return (
    <ListRow
      data-testid="gift-candidate-row"
      gap="sm"
      caption={
        candidate.pending ? 'Still held by Up — the amount can change when it settles.' : undefined
      }
    >
      <Stack gap={0} style={{ flex: 1, minWidth: 0 }}>
        <Group gap="xxs" wrap="nowrap" style={{ minWidth: 0 }}>
          <Text size="sm" fw={600} truncate style={{ minWidth: 0 }}>
            {candidateLabel(candidate)}
          </Text>
          {candidate.pending && (
            <Badge size="xs" variant="light" color="warning" style={{ flexShrink: 0 }}>
              Pending
            </Badge>
          )}
        </Group>
        <Text size="xs" c="dimmed">
          {formatIsoDate(candidate.postedOn)}
        </Text>
      </Stack>
      <MoneyText
        cents={candidate.amountCents}
        size="sm"
        fw={600}
        ta="right"
        style={{ width: '5.5rem', flexShrink: 0 }}
      />
      <Group gap="xxs" wrap="nowrap" style={{ flexShrink: 0 }}>
        {children}
      </Group>
    </ListRow>
  )
}

const INBOX_BODY_ID = 'gift-candidate-inbox-body'

/**
 * The gift inbox: the gift-category card spending Up synced that is not yet
 * accounted for, each row offering a link or a "not a gift" set-aside. Linking
 * divides the payment into portions, each counting against a gift, the ad hoc
 * buffer, or nothing yet; one portion is the common case, the whole payment. Up files charity donations under the same category, so setting one
 * aside is routine — and reversible from the set-aside list.
 *
 * The rows sit behind a collapsed header, so the planner below stays the first
 * thing the tab shows; the header carries the count of candidates waiting, which
 * is the signal that there is anything to act on.
 *
 * The section renders only when there is something in it, so a household with no
 * synced gift spending sees nothing at all.
 */
export function GiftCandidateInbox({
  candidates,
  dismissed,
  recipientChoices,
  recipients,
  discretionaryBudgetId,
  onLink,
  onDismiss,
  onRestore,
}: GiftCandidateInboxProps) {
  const [linkingId, setLinkingId] = useState<string | null>(null)
  const [opened, { toggle }] = useDisclosure(false)
  const [showDismissed, { toggle: toggleDismissed }] = useDisclosure(false)

  if (candidates.length === 0 && dismissed.length === 0) {
    return null
  }

  return (
    <AppCard withBorder padding="sm">
      <Stack gap="sm">
        <UnstyledButton
          onClick={toggle}
          aria-expanded={opened}
          aria-controls={INBOX_BODY_ID}
          w="100%"
        >
          <Stack gap="xxs">
            <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
              {opened ? <IconChevronDown size={18} /> : <IconChevronRight size={18} />}
              <Title order={3} size="h5" style={{ minWidth: 0 }}>
                {candidates.length > 0 ? `From your card (${candidates.length})` : 'From your card'}
              </Title>
            </Group>
            <Text size="xs" c="dimmed">
              Gift spending synced from Up. Link one to a gift, or set it aside.
            </Text>
          </Stack>
        </UnstyledButton>

        <Collapse expanded={opened} id={INBOX_BODY_ID}>
          <Stack gap="sm">
            {candidates.map((candidate) => (
              <Fragment key={candidate.transactionId}>
                <CandidateRow candidate={candidate}>
                  {linkingId !== candidate.transactionId && (
                    <>
                      <ActionIcon
                        variant="subtle"
                        aria-label="Link to a gift"
                        title="Link to a gift"
                        onClick={() => setLinkingId(candidate.transactionId)}
                      >
                        <IconGift size={16} />
                      </ActionIcon>
                      <ActionIcon
                        variant="subtle"
                        color="gray"
                        aria-label="Not a gift"
                        title="Not a gift"
                        onClick={() => void onDismiss(candidate.transactionId)}
                      >
                        <IconBan size={16} />
                      </ActionIcon>
                    </>
                  )}
                </CandidateRow>
                {linkingId === candidate.transactionId && (
                  <GiftSplitForm
                    draft={linkDraftFor(candidate, recipientChoices, discretionaryBudgetId)}
                    recipientChoices={recipientChoices}
                    recipients={recipients}
                    submitLabel="Link purchase"
                    caption="The date follows the transaction. Add a portion to split it across gifts."
                    errorMessage="Could not link this purchase. Please try again."
                    onSubmit={async (draft) => {
                      await onLink(
                        splitLinkRows(draft, candidate.transactionId, candidate.postedOn),
                      )
                      setLinkingId(null)
                    }}
                    onCancel={() => setLinkingId(null)}
                  />
                )}
              </Fragment>
            ))}

            {dismissed.length > 0 && (
              <Stack gap="xs">
                <Group justify="flex-start">
                  <Button size="xs" variant="subtle" onClick={toggleDismissed}>
                    {showDismissed ? 'Hide set aside' : `Set aside (${dismissed.length})`}
                  </Button>
                </Group>
                <Collapse expanded={showDismissed}>
                  <Stack gap={0}>
                    {dismissed.map((candidate) => (
                      <CandidateRow key={candidate.transactionId} candidate={candidate}>
                        <ActionIcon
                          variant="subtle"
                          aria-label="Undo"
                          title="Undo"
                          onClick={() => void onRestore(candidate.dismissalId)}
                        >
                          <IconArrowBackUp size={16} />
                        </ActionIcon>
                      </CandidateRow>
                    ))}
                  </Stack>
                </Collapse>
              </Stack>
            )}
          </Stack>
        </Collapse>
      </Stack>
    </AppCard>
  )
}
