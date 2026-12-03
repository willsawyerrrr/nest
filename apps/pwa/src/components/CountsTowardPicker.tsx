import { useState } from 'react'
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Group,
  Input,
  Loader,
  Menu,
  Stack,
  Text,
} from '@mantine/core'
import { IconCheck, IconSelector } from '@tabler/icons-react'
import {
  countsTowardDetail,
  sameTarget,
  suggestionText,
  type CountsToward,
  type SpendChoiceAction,
  type SpendChoiceSection,
} from '../lib/countsToward'
import { targetKey, type SpendTarget } from '../lib/spend'
import { FormError } from './FormError'

/**
 * A menu of spend targets grouped by section, the current one checked, with
 * Automatic first when `allowsAutomatic`.
 */
export function SpendTargetMenu({
  choices,
  current,
  label,
  ariaLabel,
  allowsAutomatic = false,
  disabled = false,
  onPick,
}: {
  choices: readonly SpendChoiceSection[]
  current: SpendTarget | null
  label: string
  ariaLabel: string
  allowsAutomatic?: boolean
  disabled?: boolean
  onPick: (target: SpendTarget | null) => void
}) {
  return (
    <Menu position="bottom-start" withinPortal>
      <Menu.Target>
        <Button
          variant="default"
          size="xs"
          disabled={disabled}
          rightSection={<IconSelector size={14} />}
          aria-label={ariaLabel}
          styles={{ inner: { justifyContent: 'space-between' } }}
          style={{ minWidth: '12rem', maxWidth: '100%' }}
        >
          <Text size="sm" truncate>
            {label}
          </Text>
        </Button>
      </Menu.Target>
      <Menu.Dropdown mah="60vh" style={{ overflowY: 'auto' }}>
        {allowsAutomatic && <Menu.Item onClick={() => onPick(null)}>Automatic</Menu.Item>}
        {choices.map((section) => (
          <Box key={section.title}>
            <Menu.Label>{section.title}</Menu.Label>
            {section.choices.map((choice) => (
              <Menu.Item
                key={targetKey(choice.target)}
                rightSection={
                  sameTarget(choice.target, current) ? <IconCheck size={14} /> : undefined
                }
                onClick={() => onPick(choice.target)}
              >
                {choice.name}
              </Menu.Item>
            ))}
          </Box>
        ))}
      </Menu.Dropdown>
    </Menu>
  )
}

/** A suggested rule with Make it a rule and Not now. */
export function RuleSuggestion({
  text,
  disabled = false,
  onAccept,
  onDismiss,
}: {
  text: string
  disabled?: boolean
  onAccept: () => void
  onDismiss: () => void
}) {
  return (
    <Alert color="info" variant="light" p="xs" data-testid="rule-suggestion">
      <Stack gap="xs">
        <Text size="xs" c="info">
          {text}
        </Text>
        <Group gap="xs">
          <Button size="compact-xs" variant="light" disabled={disabled} onClick={onAccept}>
            Make it a rule
          </Button>
          <Button size="compact-xs" variant="default" disabled={disabled} onClick={onDismiss}>
            Not now
          </Button>
        </Group>
      </Stack>
    </Alert>
  )
}

/**
 * "Counts toward": where a transaction's spend counts and why, picking an item
 * live on its posting day, the member's own allowance or Not budgeted as their
 * choice, or Automatic to return it to rules and the default. A pick saves at
 * once. A new payee asks where it counts and offers to make that a rule from
 * the posting day on; a payee members keep sending to one target offers that
 * rule, or to set the suggestion aside.
 */
export function CountsTowardPicker({
  countsToward,
  onAction,
}: {
  countsToward: CountsToward
  onAction: (action: SpendChoiceAction) => Promise<string | null>
}) {
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [makeRule, setMakeRule] = useState(true)
  const { prompt } = countsToward

  async function run(action: SpendChoiceAction) {
    setSaving(true)
    setFailure(null)
    setFailure(await onAction(action))
    setSaving(false)
  }

  /** A pick as the member's choice, or for a new payee with Always send on, a rule from the posting day. */
  function pick(target: SpendTarget | null) {
    void run(
      prompt?.kind === 'new_payee' && makeRule && target
        ? { kind: 'make_rule', payee: prompt.payee, target, applyFrom: countsToward.postedOn }
        : { kind: 'choose', target },
    )
  }

  return (
    <Input.Wrapper
      label="Counts toward"
      description={countsTowardDetail(countsToward)}
      data-testid="counts-toward"
    >
      <Stack gap="xs" mt={4}>
        {prompt?.kind === 'new_payee' && (
          <>
            <Alert color="info" variant="light" p="xs" title="New payee">
              <Text size="xs">Pick where spending at {prompt.payee} counts.</Text>
            </Alert>
            <Checkbox
              size="xs"
              label={`Always send ${prompt.payee} there`}
              checked={makeRule}
              disabled={saving}
              onChange={(event) => setMakeRule(event.currentTarget.checked)}
            />
          </>
        )}
        <Group gap="xs" wrap="nowrap">
          <SpendTargetMenu
            choices={countsToward.choices}
            current={countsToward.current}
            label={countsToward.name}
            ariaLabel="Counts toward"
            allowsAutomatic={countsToward.isChosen}
            disabled={saving}
            onPick={pick}
          />
          {saving && <Loader size="xs" />}
        </Group>
        {prompt?.kind === 'suggest_rule' && (
          <RuleSuggestion
            text={suggestionText(prompt.payee, prompt.name, prompt.count)}
            disabled={saving}
            onAccept={() =>
              void run({
                kind: 'make_rule',
                payee: prompt.payee,
                target: prompt.target,
                applyFrom: null,
              })
            }
            onDismiss={() =>
              void run({ kind: 'dismiss_suggestion', payee: prompt.payee, target: prompt.target })
            }
          />
        )}
        {failure && <FormError>{failure}</FormError>}
      </Stack>
    </Input.Wrapper>
  )
}
