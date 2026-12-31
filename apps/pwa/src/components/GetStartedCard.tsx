import { Link } from 'react-router-dom'
import { Group, Stack, Text, ThemeIcon, Title, UnstyledButton, VisuallyHidden } from '@mantine/core'
import { IconCheck, IconChevronRight } from '@tabler/icons-react'
import type { GetStartedStep } from '../lib/getStarted'
import { AppCard } from './AppCard'

/** The Summary's setup guide: each step links to its screen and shows whether it is done. */
export function GetStartedCard({ steps }: { steps: GetStartedStep[] }) {
  return (
    <AppCard padding="md">
      <Stack gap="md">
        <Stack gap={0}>
          <Title order={3} size="h5">
            Get started
          </Title>
          <Text size="sm" c="dimmed">
            Set these up to see where your money goes.
          </Text>
        </Stack>
        {steps.map(({ title, description, to, done }) => (
          <UnstyledButton key={to} component={Link} to={to}>
            <Group gap="sm" wrap="nowrap">
              <ThemeIcon
                size="sm"
                radius="xl"
                variant={done ? 'light' : 'default'}
                color="positive"
                aria-hidden
              >
                {done && <IconCheck size={14} />}
              </ThemeIcon>
              <Stack gap={0} style={{ flex: 1, minWidth: 0 }}>
                <Text size="sm" fw={600}>
                  {title}
                  <VisuallyHidden> ({done ? 'done' : 'not done'})</VisuallyHidden>
                </Text>
                <Text size="sm" c="dimmed">
                  {description}
                </Text>
              </Stack>
              <IconChevronRight size={16} aria-hidden />
            </Group>
          </UnstyledButton>
        ))}
      </Stack>
    </AppCard>
  )
}
