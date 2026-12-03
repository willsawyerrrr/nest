import { useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Anchor, Card, Group, Loader, Modal, Stack, Text } from '@mantine/core'
import { IconArrowsSort } from '@tabler/icons-react'
import { useRuleMove, useSpendRules } from '../hooks/useSpendRules'
import type { SpendTarget } from '../lib/spend'
import {
  appliesFrom,
  describeConditions,
  itemRuleConditions,
  itemRuleLifespan,
  reorderedWithin,
  RULE_ORDER_PATH,
  rulesFor,
  SpendRuleCopy,
  targetName,
} from '../lib/spendRules'
import { AddButton } from './AddButton'
import { EmptyState } from './EmptyState'
import { FormError } from './FormError'
import { SpendRuleForm, SpendRuleRetireForm } from './SpendRuleForm'
import { SpendRuleRow } from './SpendRuleRow'

/** The target whose rules are open, and the sheet's title. */
export interface SpendRulesTarget {
  target: SpendTarget
  title: string
}

type Editing = { kind: 'add' } | { kind: 'edit'; id: string } | { kind: 'retire'; id: string }

/**
 * A target's spend rules: the item's implicit rule read-only at the top, then
 * its rules in the household's order with move up and down, edit and stop, Add
 * rule, and Rule order for the household's whole order. A rule's form previews
 * the recent spend it matches, names the rules ahead that take some of it, and,
 * backdated, what it would move.
 */
export function SpendRulesModal({
  rules: open,
  onClose,
}: {
  rules: SpendRulesTarget
  onClose: () => void
}) {
  const { target, title } = open
  const { pathname } = useLocation()
  const rules = useSpendRules(true)
  const { failure, setFailure, move } = useRuleMove(rules.reorder)
  const [editing, setEditing] = useState<Editing | null>(null)
  const { data } = rules
  const own = data ? rulesFor(data.rules, target) : []
  const itemRule =
    data && target.kind === 'budget_line'
      ? data.itemRules.find((rule) => rule.budget_line_id === target.id)
      : undefined
  const close = () => setEditing(null)

  return (
    <Modal opened onClose={onClose} title={title} size="lg">
      <Stack gap="sm">
        {rules.failed && <FormError>Could not load the rules. Please try again.</FormError>}
        {!data ? (
          !rules.failed && <Loader size="sm" />
        ) : (
          <>
            <Text size="sm" c="dimmed">
              Spend meeting every condition of a rule counts toward {targetName(data.names, target)}
              . The household’s rules are tried in order and the first match wins; a choice made on
              a transaction beats every rule.
            </Text>
            <Anchor
              component={Link}
              to={RULE_ORDER_PATH}
              state={{ from: pathname }}
              size="xs"
              fw={600}
              style={{ alignSelf: 'flex-start' }}
            >
              <Group gap={4} wrap="nowrap">
                <IconArrowsSort size={12} />
                {SpendRuleCopy.orderTitle}
              </Group>
            </Anchor>
            {itemRule && (
              <Stack gap={4} data-testid="item-spend-rule">
                <Text size="sm" fw={500}>
                  {SpendRuleCopy.itemRuleTitle}
                </Text>
                <Card withBorder radius="md" p="xs">
                  {describeConditions(data.words, itemRuleConditions(itemRule)).map((condition) => (
                    <Text key={condition} size="sm">
                      {condition}
                    </Text>
                  ))}
                  {itemRuleLifespan(itemRule, data.today) && (
                    <Text size="xs" c="dimmed">
                      {itemRuleLifespan(itemRule, data.today)}
                    </Text>
                  )}
                </Card>
                <Text size="xs" c="dimmed">
                  {SpendRuleCopy.itemRuleFooter}
                </Text>
                <Text size="sm" fw={500} mt="xs">
                  {SpendRuleCopy.householdRulesTitle}
                </Text>
              </Stack>
            )}
            {failure && <FormError>{failure}</FormError>}
            {own.length === 0 && editing?.kind !== 'add' && <EmptyState>No rules yet.</EmptyState>}
            {own.map((rule, index) =>
              editing?.kind === 'edit' && editing.id === rule.id ? (
                <SpendRuleForm
                  key={rule.id}
                  data={data}
                  rules={rules}
                  target={target}
                  rule={rule}
                  onMoveFailure={setFailure}
                  onDone={close}
                />
              ) : editing?.kind === 'retire' && editing.id === rule.id ? (
                <SpendRuleRetireForm
                  key={rule.id}
                  data={data}
                  rules={rules}
                  rule={rule}
                  onDone={close}
                />
              ) : (
                <SpendRuleRow
                  key={rule.id}
                  conditions={describeConditions(data.words, rule)}
                  since={appliesFrom(rule, data.localDay)}
                  isFirst={index === 0}
                  isLast={index === own.length - 1}
                  onMove={(step) => void move(reorderedWithin(data.rules, rule.id, step, target))}
                  onEdit={() => setEditing({ kind: 'edit', id: rule.id })}
                  onRetire={() => setEditing({ kind: 'retire', id: rule.id })}
                />
              ),
            )}
            {editing?.kind === 'add' ? (
              <SpendRuleForm
                data={data}
                rules={rules}
                target={target}
                rule={null}
                onMoveFailure={setFailure}
                onDone={close}
              />
            ) : (
              <AddButton label="Add rule" onClick={() => setEditing({ kind: 'add' })} />
            )}
          </>
        )}
      </Stack>
    </Modal>
  )
}
