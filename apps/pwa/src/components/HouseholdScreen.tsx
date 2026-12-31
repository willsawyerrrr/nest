import { useState } from 'react'
import { Alert, Anchor, Button, Code, CopyButton, Group, Stack, Text, Title } from '@mantine/core'
import type { UsePayCycleResult } from '../hooks/usePayCycle'
import { AppCard } from './AppCard'
import { ConfirmDeleteModal } from './ConfirmDeleteModal'
import { PageSection } from './PageSection'
import { PayCycleCard } from './PayCycleCard'
import { RenameHouseholdModal } from './RenameHouseholdModal'

interface HouseholdScreenProps {
  householdName: string
  email: string
  onSignOut: () => void
  payCycle: UsePayCycleResult
  inviteCode: string | null
  inviteCodeExpiresAt: string | null
  onCreateInviteCode: () => Promise<void>
  onRevokeInviteCode: () => Promise<void>
  /** Whether the household has another member, so there is a household to leave. */
  canLeave: boolean
  onLeave: () => Promise<void>
  onRenameHousehold: (name: string) => Promise<void>
}

/** Describes when an active invite code lapses, e.g. "Expires in 3 days". */
function expiryLabel(expiresAt: string): string {
  const msLeft = new Date(expiresAt).getTime() - Date.now()
  const days = Math.ceil(msLeft / 86_400_000)
  if (days <= 1) {
    return 'Expires within a day'
  }
  return `Expires in ${days} days`
}

/** The confirmation's account of what moves with a leaving member and what stays. */
function leaveMessage(householdName: string): string {
  return `Your income, payslips, tax and super, HELP debt, deductions, equity, investments, your own accounts and their transactions, your Up and bank connections, and your allowance’s items move with you into a new household of your own, where they become plain budget items. The budget, breakdowns, goals, gifts, wishlist and household settings stay with ${householdName}. Joint accounts stay too, and you take a copy of each with its transactions. Joint income is split by each person’s share.`
}

/**
 * Presentational household settings: household name with rename, signed-in
 * email, sign out, the pay cycle, the partner invite code (create, regenerate, or revoke), and,
 * while the household has another member, leaving it.
 */
export function HouseholdScreen({
  householdName,
  email,
  onSignOut,
  payCycle,
  inviteCode,
  inviteCodeExpiresAt,
  onCreateInviteCode,
  onRevokeInviteCode,
  canLeave,
  onLeave,
  onRenameHousehold,
}: HouseholdScreenProps) {
  const [renaming, setRenaming] = useState(false)
  const [confirmingLeave, setConfirmingLeave] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [leaveFailed, setLeaveFailed] = useState(false)

  const leave = async () => {
    setLeaving(true)
    setLeaveFailed(false)
    try {
      await onLeave()
    } catch {
      setLeaveFailed(true)
    } finally {
      setLeaving(false)
      setConfirmingLeave(false)
    }
  }

  const codeActive =
    inviteCode !== null &&
    inviteCodeExpiresAt !== null &&
    // Reading the clock in render is flagged as impure, and it is — a code that
    // expires while this screen sits open keeps showing until the next render.
    // That is harmless here: the code is single-use and the server rejects a
    // stale one, and any parent state change re-renders this before it matters.
    // oxlint-disable-next-line react/purity
    new Date(inviteCodeExpiresAt).getTime() > Date.now()

  return (
    <PageSection title="Household">
      <AppCard>
        <Stack align="center" gap="md">
          <Title order={1} ta="center">
            {householdName}
          </Title>
          <Button
            size="xs"
            variant="light"
            aria-label="Rename household"
            onClick={() => setRenaming(true)}
          >
            Rename
          </Button>
          <Text c="dimmed">Signed in as {email}</Text>
          <Button variant="default" fullWidth onClick={onSignOut}>
            Sign out
          </Button>
          <Anchor href="/privacy" size="sm" c="dimmed">
            Privacy policy
          </Anchor>
        </Stack>
      </AppCard>

      <PayCycleCard payCycle={payCycle} />

      <AppCard>
        <Stack gap="md">
          <Title order={3} size="h5">
            Invite someone
          </Title>
          {codeActive && inviteCode !== null && inviteCodeExpiresAt !== null ? (
            <Stack gap="xs">
              <Group gap="xs" wrap="wrap">
                <Text>Invite code:</Text>
                <Code fz="md">{inviteCode}</Code>
                <CopyButton value={inviteCode}>
                  {({ copied, copy }) => (
                    <Button size="xs" variant="light" onClick={copy}>
                      {copied ? 'Copied' : 'Copy'}
                    </Button>
                  )}
                </CopyButton>
              </Group>
              <Text size="sm" c="dimmed">
                Share this code with others so they can join your household. It works once and then
                expires. {expiryLabel(inviteCodeExpiresAt)}.
              </Text>
              <Group gap="xs">
                <Button size="xs" variant="light" onClick={() => void onCreateInviteCode()}>
                  Regenerate
                </Button>
                <Button
                  size="xs"
                  variant="subtle"
                  color="red"
                  onClick={() => void onRevokeInviteCode()}
                >
                  Revoke
                </Button>
              </Group>
            </Stack>
          ) : (
            <Stack gap="xs">
              <Text size="sm" c="dimmed">
                Generate a single-use code to let someone join your household. It expires after 7
                days.
              </Text>
              <Button variant="light" onClick={() => void onCreateInviteCode()}>
                Create invite code
              </Button>
            </Stack>
          )}
        </Stack>
      </AppCard>

      {canLeave && (
        <AppCard>
          <Stack gap="md">
            <Title order={3} size="h5">
              Leave household
            </Title>
            <Text size="sm" c="dimmed">
              Leave {householdName} and take your own money with you into a new household.
            </Text>
            <Button
              variant="subtle"
              color="red"
              loading={leaving}
              onClick={() => setConfirmingLeave(true)}
            >
              Leave household
            </Button>
            {leaveFailed && (
              <Alert
                color="negative"
                variant="light"
                title="Couldn’t leave the household"
                onClose={() => setLeaveFailed(false)}
                withCloseButton
                closeButtonLabel="Dismiss"
              >
                Something went wrong. Please try again.
              </Alert>
            )}
          </Stack>
          <ConfirmDeleteModal
            target={
              confirmingLeave
                ? {
                    title: 'Leave household?',
                    itemLabel: householdName,
                    confirmLabel: 'Leave',
                    description: leaveMessage(householdName),
                    onConfirm: leave,
                  }
                : null
            }
            deleting={leaving}
            onConfirm={() => void leave()}
            onCancel={() => setConfirmingLeave(false)}
          />
        </AppCard>
      )}

      <RenameHouseholdModal
        opened={renaming}
        currentName={householdName}
        onRename={onRenameHousehold}
        onClose={() => setRenaming(false)}
      />
    </PageSection>
  )
}
