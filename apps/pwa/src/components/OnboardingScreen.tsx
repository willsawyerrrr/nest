import { useState, type FormEvent } from 'react'
import { Button, Card, Center, Stack, Text, TextInput, Title } from '@mantine/core'
import { HOUSEHOLD_NAME_LIMIT, validHouseholdName } from '../hooks/useHousehold'
import { EnumSegmentedControl } from './EnumSelect'
import { Logo } from './Logo'

interface OnboardingScreenProps {
  onCreate: (name: string, memberName: string) => void | Promise<void>
  onJoin: (code: string, memberName: string) => void | Promise<void>
  onSignOut: () => void
}

type Mode = 'create' | 'join'

/**
 * Presentational onboarding: create a household or join one by invite code, or
 * sign out to use another account.
 */
export function OnboardingScreen({ onCreate, onJoin, onSignOut }: OnboardingScreenProps) {
  const [mode, setMode] = useState<Mode>('create')
  const [name, setName] = useState('')
  const [code, setCode] = useState('')
  const [memberName, setMemberName] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const firstFieldValid = mode === 'create' ? validHouseholdName(name) !== null : code.trim() !== ''
  const canSubmit = firstFieldValid && memberName.trim() !== '' && !submitting

  const switchMode = (next: Mode) => {
    setMode(next)
    setError(null)
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canSubmit) {
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      if (mode === 'create') {
        await onCreate(name.trim(), memberName.trim())
      } else {
        // Codes are lower-case hex, which a keyboard may capitalise.
        await onJoin(code.trim().toLowerCase(), memberName.trim())
      }
    } catch {
      setError(
        mode === 'create'
          ? 'Could not create your household. Please try again.'
          : 'Could not join that household. Check the invite code and try again.',
      )
      setSubmitting(false)
    }
  }

  return (
    <Center component="main" className="full-screen">
      <Card withBorder shadow="sm" radius="md" p="lg" maw={400} w="100%">
        <Stack gap="md">
          <Logo variant="lockup" size={40} />
          <Title order={2}>
            {mode === 'create' ? 'Create your household' : 'Join a household'}
          </Title>
          <Text c="dimmed">
            {mode === 'create'
              ? 'Name your household and yourself to get started.'
              : 'Enter the invite code your partner shared with you.'}
          </Text>
          <EnumSegmentedControl
            fullWidth
            value={mode}
            onChange={switchMode}
            data={[
              { value: 'create', label: 'Create' },
              { value: 'join', label: 'Join' },
            ]}
          />
          <form onSubmit={handleSubmit}>
            <Stack gap="md">
              {mode === 'create' ? (
                <TextInput
                  label="Household name"
                  value={name}
                  maxLength={HOUSEHOLD_NAME_LIMIT}
                  onChange={(event) => setName(event.currentTarget.value)}
                  autoFocus
                />
              ) : (
                <TextInput
                  label="Invite code"
                  value={code}
                  autoCapitalize="none"
                  autoCorrect="off"
                  onChange={(event) => setCode(event.currentTarget.value)}
                  autoFocus
                />
              )}
              <TextInput
                label="Your name"
                value={memberName}
                onChange={(event) => setMemberName(event.currentTarget.value)}
              />
              {error && (
                <Text role="alert" c="red" size="sm">
                  {error}
                </Text>
              )}
              <Button type="submit" fullWidth disabled={!canSubmit}>
                {mode === 'create'
                  ? submitting
                    ? 'Creating…'
                    : 'Create household'
                  : submitting
                    ? 'Joining…'
                    : 'Join household'}
              </Button>
            </Stack>
          </form>
          <Button variant="subtle" fullWidth onClick={onSignOut}>
            Sign out
          </Button>
        </Stack>
      </Card>
    </Center>
  )
}
