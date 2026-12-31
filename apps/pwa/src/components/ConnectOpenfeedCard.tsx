import { useState } from 'react'
import { ActionIcon, Alert, Anchor, Button, Stack, Text, Title } from '@mantine/core'
import { IconPlugConnectedX } from '@tabler/icons-react'
import type { Member } from '../hooks/useMembers'
import type { OpenfeedConnection, OpenfeedResult } from '../hooks/useOpenfeedConnections'
import { AppCard } from './AppCard'
import { ConfirmDeleteModal } from './ConfirmDeleteModal'
import { ListRow } from './ListRow'
import { StatusBadge, type StatusBadgeProps } from './StatusBadge'

const OPENFEED_DASHBOARD_URL = 'https://app.openfeed.au'

export interface ConnectOpenfeedCardProps {
  currentUserId: string
  members: Member[]
  openfeed: {
    connections: OpenfeedConnection[]
    busy: boolean
    result: OpenfeedResult | null
    onConnect: () => Promise<void>
    onDisconnect: () => Promise<void>
    onDismissResult: () => void
  }
}

/** A connection's status: sharing, held up on Nest's side, or ended. */
function connectionStatus(connection: OpenfeedConnection): StatusBadgeProps {
  switch (connection.status) {
    case 'active':
      return { label: 'Connected', color: 'green' }
    case 'paused':
      return { label: 'Updates paused', color: 'gray' }
    default:
      return { label: 'Needs reconnecting', color: 'warning' }
  }
}

/** The button's label for the member's own `connection`. */
function actionLabel(connection: OpenfeedConnection | undefined): string {
  if (!connection) return 'Connect with openfeed'
  return connection.status === 'needs_reconnect' ? 'Reconnect' : 'Change shared accounts'
}

/** Our own copy for a failed openfeed step, keyed on the edge function's stable error code. */
function failureMessage(code: string | null): string {
  switch (code) {
    case 'bank_connections_unavailable':
      return 'Bank connections are unavailable right now. Try again later.'
    case 'connection_expired':
      return 'That connection attempt has expired. Connect your bank again.'
    case 'connection_failed':
      return 'Your bank wasn’t connected. Try again.'
    default:
      return 'openfeed is unavailable right now. Try again shortly.'
  }
}

/** The dismissible outcome of the last attempt or disconnection. */
function ResultBanner({ result, onDismiss }: { result: OpenfeedResult; onDismiss: () => void }) {
  const banner = {
    connected: {
      color: 'positive',
      title: 'Bank connected',
      message: 'Your accounts appear once their first update finishes.',
    },
    declined: {
      color: 'info',
      title: 'No bank connected',
      message: 'You didn’t share any accounts, so nothing was collected.',
    },
    failed: {
      color: 'negative',
      title: 'Something went wrong',
      message: failureMessage(result.status === 'failed' ? result.code : null),
    },
    consent_remains: {
      color: 'info',
      title: 'Disconnected from Nest',
      message: 'Nest has stopped collecting. To end your consent as well, remove Nest in openfeed.',
    },
  }[result.status]

  return (
    <Alert
      color={banner.color}
      variant="light"
      title={banner.title}
      onClose={onDismiss}
      withCloseButton
      closeButtonLabel="Dismiss"
    >
      {banner.message}
      {result.status === 'consent_remains' && (
        <>
          {' '}
          <Anchor href={OPENFEED_DASHBOARD_URL} target="_blank" rel="noopener noreferrer" size="sm">
            Open openfeed
          </Anchor>
        </>
      )}
    </Alert>
  )
}

/** What the member should know about their own connection, if anything. */
function ConnectionNotice({ connection }: { connection: OpenfeedConnection }) {
  if (connection.status === 'needs_reconnect') {
    return (
      <Alert color="warning" variant="light" title="Your bank connection needs reconnecting">
        Nest can’t collect from your banks. Reconnect to resume updates.
      </Alert>
    )
  }
  if (connection.status === 'paused') {
    return (
      <Alert color="info" variant="light" title="Bank updates are paused">
        Your balances may be out of date. Updates resume on their own, so there’s nothing for you to
        do.
      </Alert>
    )
  }
  const count = connection.balances_unavailable
  if (count === 0) return null
  return (
    <Alert
      color="info"
      variant="light"
      title={count === 1 ? '1 balance not updated' : `${count} balances not updated`}
    >
      Your bank didn’t share {count === 1 ? 'it' : 'them'} in the last update. Nest tries again
      every hour.
    </Alert>
  )
}

/** The openfeed card: connect banks or change what is shared, plus each member's connection. */
export function ConnectOpenfeedCard({
  currentUserId,
  members,
  openfeed,
}: ConnectOpenfeedCardProps) {
  const { connections, busy, result, onConnect, onDisconnect, onDismissResult } = openfeed
  const [confirming, setConfirming] = useState(false)
  const me = members.find((member) => member.user_id === currentUserId)
  const mine = connections.find((connection) => connection.member_id === me?.id)

  return (
    <AppCard>
      <Stack gap="md">
        <Title order={3} size="h5">
          Connect a bank with openfeed
        </Title>

        {result && <ResultBanner result={result} onDismiss={onDismissResult} />}
        {mine && <ConnectionNotice connection={mine} />}

        <Text size="sm" c="dimmed">
          Choose accounts from your banks to share with Nest through openfeed. Nest collects each
          account’s name, type and balance every hour, to show your balances and fund budget items,
          pay splits and savings goals. It never sees your banking password, and doesn’t collect
          your transactions.
        </Text>
        <Button variant="light" loading={busy} onClick={() => void onConnect()}>
          {actionLabel(mine)}
        </Button>

        {connections.length > 0 && (
          <Stack gap={0}>
            {connections.map((connection) => (
              <ListRow key={connection.member_id} gap="sm">
                <Text size="sm" fw={600} truncate style={{ flex: 1, minWidth: 0 }}>
                  {connection.institution_names.join(', ') || 'No accounts yet'}
                </Text>
                <Text size="xs" c="dimmed" truncate style={{ width: '4.5rem', flexShrink: 0 }}>
                  {members.find((member) => member.id === connection.member_id)?.name ?? 'Unknown'}
                </Text>
                <StatusBadge {...connectionStatus(connection)} width="7rem" />
                <div style={{ width: 28, flexShrink: 0 }}>
                  {connection === mine && (
                    <ActionIcon
                      variant="subtle"
                      color="red"
                      aria-label="Disconnect openfeed"
                      loading={busy}
                      onClick={() => setConfirming(true)}
                    >
                      <IconPlugConnectedX size={16} />
                    </ActionIcon>
                  )}
                </div>
              </ListRow>
            ))}
          </Stack>
        )}
      </Stack>
      <ConfirmDeleteModal
        target={
          confirming
            ? {
                title: 'Disconnect openfeed?',
                itemLabel: 'openfeed',
                confirmLabel: 'Disconnect',
                description:
                  'Nest stops collecting from every bank you shared and deletes their balances. Accounts your plan uses stay by name.',
                onConfirm: onDisconnect,
              }
            : null
        }
        deleting={busy}
        onConfirm={() => {
          void onDisconnect()
          setConfirming(false)
        }}
        onCancel={() => setConfirming(false)}
      />
    </AppCard>
  )
}
