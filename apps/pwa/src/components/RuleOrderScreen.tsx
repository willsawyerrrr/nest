import { Loader, Stack, Text } from '@mantine/core'
import type { SpendRulesData } from '../hooks/useSpendRules'
import { spendTarget } from '../lib/spend'
import { describeConditions, reordered, SpendRuleCopy, targetName } from '../lib/spendRules'
import { BreakdownPageLayout } from './BreakdownPageLayout'
import { EmptyState } from './EmptyState'
import { FormError } from './FormError'
import { SpendRuleRow } from './SpendRuleRow'

/**
 * Every live rule the member can see, in the order they are tried, each with
 * its target and conditions, moved up or down across targets.
 */
export function RuleOrderScreen({
  data,
  failed,
  failure,
  backTo,
  backLabel,
  onMove,
}: {
  /** Null while the rules load. */
  data: Pick<SpendRulesData, 'rules' | 'names' | 'words'> | null
  failed: boolean
  /** Why the last move failed. */
  failure: string | null
  backTo: string
  backLabel: string
  /** Orders every visible rule as `order`. */
  onMove: (order: string[] | null) => void
}) {
  return (
    <BreakdownPageLayout backTo={backTo} backLabel={backLabel} title={SpendRuleCopy.orderTitle}>
      <Stack gap="sm">
        <Text size="sm" c="dimmed">
          {SpendRuleCopy.orderIntro}
        </Text>
        {failure && <FormError>{failure}</FormError>}
        {failed && <FormError>Could not load the rules. Please try again.</FormError>}
        {!data ? (
          !failed && <Loader size="sm" />
        ) : data.rules.length === 0 ? (
          <EmptyState>No rules yet.</EmptyState>
        ) : (
          data.rules.map((rule, index) => (
            <SpendRuleRow
              key={rule.id}
              title={targetName(data.names, spendTarget(rule))}
              conditions={describeConditions(data.words, rule)}
              isFirst={index === 0}
              isLast={index === data.rules.length - 1}
              onMove={(step) => onMove(reordered(data.rules, rule.id, step))}
            />
          ))
        )}
      </Stack>
    </BreakdownPageLayout>
  )
}
