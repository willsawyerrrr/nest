import { useLocation } from 'react-router-dom'
import { RuleOrderScreen } from '../components/RuleOrderScreen'
import { useRuleMove, useSpendRules } from '../hooks/useSpendRules'

/** The screens that open Rule order, by path, named for its back link. */
const BACK_LABELS: Record<string, string> = {
  '/spending': 'Spending',
  '/allowance': 'Allowance',
  '/transactions/payees': 'Payees',
}

/**
 * `/budget/rules/order`: the household's rules in the order they are tried.
 * Its back link returns to the `from` path in the navigation state, else Spending.
 */
export function RuleOrderSection() {
  const location = useLocation()
  const rules = useSpendRules(false)
  const { failure, move } = useRuleMove(rules.reorder)
  const from = (location.state as { from?: string } | null)?.from
  const backTo = from && from in BACK_LABELS ? from : '/spending'
  return (
    <RuleOrderScreen
      data={rules.data}
      failed={rules.failed}
      failure={failure}
      backTo={backTo}
      backLabel={BACK_LABELS[backTo]!}
      onMove={(order) => void move(order)}
    />
  )
}
