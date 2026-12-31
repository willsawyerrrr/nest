import { useState } from 'react'
import { ActionIcon, Alert, Button, PasswordInput, Select, Stack, Text, Title } from '@mantine/core'
import { IconPlugConnectedX } from '@tabler/icons-react'
import type { CalendarFeedRow } from '../hooks/useCalendarFeed'
import type { Member } from '../hooks/useMembers'
import { DEFAULT_UP_HISTORY, UP_HISTORY_OPTIONS, type UpHistoryRange } from '../lib/upHistory'
import { AppCard } from './AppCard'
import { CalendarFeedControl } from './CalendarFeedControl'
import { ConfirmDeleteModal } from './ConfirmDeleteModal'
import { ConnectOpenfeedCard, type ConnectOpenfeedCardProps } from './ConnectOpenfeedCard'
import { ListRow } from './ListRow'
import { PageSection } from './PageSection'
import { StatusBadge, type StatusBadgeProps } from './StatusBadge'

interface ConnectionsScreenProps {
  currentUserId: string
  members: Member[]
  onConnectUp: (token: string, history: UpHistoryRange) => Promise<void>
  onDisconnectUp: () => Promise<void>
  upBusy: boolean
  openfeed: ConnectOpenfeedCardProps['openfeed']
  calendarFeed: {
    status: CalendarFeedRow | null
    onCreate: () => Promise<string>
    onRevoke: () => Promise<void>
  }
}

/** A member's Up-connection status: connected, needing reconnection, or not connected. */
function upConnectionStatus(member: Member): StatusBadgeProps {
  if (member.up_sync_failed_at != null) return { label: 'Needs reconnecting', color: 'warning' }
  if (member.up_connected_at != null) return { label: 'Connected', color: 'green' }
  return { label: 'Not connected', color: 'gray' }
}

/**
 * The Up-connection card: connect for the signed-in member, plus one status row per member;
 * the signed-in member's own row carries a confirmed Disconnect action while connected.
 */
function ConnectUpCard({
  currentUserId,
  members,
  onConnectUp,
  onDisconnectUp,
  upBusy,
}: Pick<
  ConnectionsScreenProps,
  'currentUserId' | 'members' | 'onConnectUp' | 'onDisconnectUp' | 'upBusy'
>) {
  const [token, setToken] = useState('')
  const [history, setHistory] = useState<UpHistoryRange>(DEFAULT_UP_HISTORY)
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false)
  const me = members.find((member) => member.user_id === currentUserId)
  const connected = me?.up_connected_at != null
  const needsReconnecting = me?.up_sync_failed_at != null

  return (
    <AppCard>
      <Stack gap="md">
        <Title order={3} size="h5">
          Connect Up
        </Title>

        {needsReconnecting && (
          <Alert color="warning" variant="light" title="Your Up connection needs reconnecting">
            Up rejected your personal access token. Paste a fresh one to resume syncing.
          </Alert>
        )}

        {!connected && (
          <Stack gap="xs">
            <Text size="sm" c="dimmed">
              Paste your Up personal access token to connect your accounts. It is stored securely
              and never shown again.
            </Text>
            <PasswordInput
              label="Up personal access token"
              placeholder="up:yeah:…"
              value={token}
              onChange={(event) => setToken(event.currentTarget.value)}
            />
            <Select
              label="How far back do you want to sync?"
              allowDeselect={false}
              data={UP_HISTORY_OPTIONS}
              value={history}
              onChange={(value) => {
                if (value) {
                  setHistory(value)
                }
              }}
            />
            <Button
              variant="light"
              disabled={token.trim() === ''}
              loading={upBusy}
              onClick={() => {
                void onConnectUp(token.trim(), history)
                setToken('')
              }}
            >
              {needsReconnecting ? 'Reconnect' : 'Connect'}
            </Button>
          </Stack>
        )}

        <Stack gap={0}>
          {members.map((member) => {
            const status = upConnectionStatus(member)
            return (
              <ListRow key={member.id} gap="sm">
                <Text size="sm" truncate style={{ flex: 1, minWidth: 0 }}>
                  {member.name}
                </Text>
                <StatusBadge label={status.label} color={status.color} width="7rem" />
                {connected && (
                  <div style={{ width: 28, flexShrink: 0 }}>
                    {member.id === me?.id && (
                      <ActionIcon
                        variant="subtle"
                        color="red"
                        aria-label="Disconnect Up"
                        loading={upBusy}
                        onClick={() => setConfirmingDisconnect(true)}
                      >
                        <IconPlugConnectedX size={16} />
                      </ActionIcon>
                    )}
                  </div>
                )}
              </ListRow>
            )
          })}
        </Stack>
      </Stack>
      <ConfirmDeleteModal
        target={
          confirmingDisconnect
            ? {
                title: 'Disconnect Up?',
                itemLabel: 'Up',
                confirmLabel: 'Disconnect',
                description: 'Your Up accounts stop syncing.',
                onConfirm: onDisconnectUp,
              }
            : null
        }
        deleting={upBusy}
        onConfirm={() => {
          void onDisconnectUp()
          setConfirmingDisconnect(false)
        }}
        onCancel={() => setConfirmingDisconnect(false)}
      />
    </AppCard>
  )
}

/** Presentational outside-source connections: Up, openfeed, and the calendar feed. */
export function ConnectionsScreen({
  currentUserId,
  members,
  onConnectUp,
  onDisconnectUp,
  upBusy,
  openfeed,
  calendarFeed,
}: ConnectionsScreenProps) {
  return (
    <PageSection title="Connections">
      <ConnectUpCard
        currentUserId={currentUserId}
        members={members}
        onConnectUp={onConnectUp}
        onDisconnectUp={onDisconnectUp}
        upBusy={upBusy}
      />

      <ConnectOpenfeedCard currentUserId={currentUserId} members={members} openfeed={openfeed} />

      <CalendarFeedControl
        status={calendarFeed.status}
        onCreate={calendarFeed.onCreate}
        onRevoke={calendarFeed.onRevoke}
      />
    </PageSection>
  )
}
