import type { BudgetLine } from '../hooks/useBudgetLines'
import type { Inflow } from '../hooks/useInflows'
import type { Member } from '../hooks/useMembers'
import type { OpenfeedConnection } from '../hooks/useOpenfeedConnections'
import type { RedbarkConnection } from '../hooks/useRedbarkConnections'

/** One setup step: what to do, why, the route that does it, and whether it is done. */
export interface GetStartedStep {
  title: string
  description: string
  to: string
  done: boolean
}

interface GetStartedInput {
  /** The household's real inflows, or null when they could not be loaded. */
  inflows: Pick<Inflow, 'id'>[] | null
  /** The household's real budget lines, or null when they could not be loaded. */
  budgetLines: Pick<BudgetLine, 'amount_cents'>[] | null
  members: Pick<Member, 'up_connected_at'>[]
  redbarkConnections: Pick<RedbarkConnection, 'id'>[]
  openfeedConnections: Pick<OpenfeedConnection, 'member_id'>[]
}

/**
 * The setup steps a new household works through, or null when there is nothing
 * to guide: income and a budget are both in place, or either could not be
 * loaded. A budget counts only once a line has an amount, since a breakdown's
 * or gifts' line can sit at $0. Connecting a bank is optional, so it never
 * keeps the steps showing.
 */
export function getStartedSteps({
  inflows,
  budgetLines,
  members,
  redbarkConnections,
  openfeedConnections,
}: GetStartedInput): GetStartedStep[] | null {
  if (!inflows || !budgetLines) {
    return null
  }
  const hasIncome = inflows.length > 0
  const hasBudget = budgetLines.some((line) => line.amount_cents > 0)
  if (hasIncome && hasBudget) {
    return null
  }
  return [
    {
      title: 'Add your income',
      description: 'Your pay and any other money coming in. Nest works out the tax.',
      to: '/inflows',
      done: hasIncome,
    },
    {
      title: 'Add your budget',
      description: "Your bills, spending and savings, to see what's left over.",
      to: '/budget',
      done: hasBudget,
    },
    {
      title: 'Connect your bank',
      description: 'Optional. Brings in your balances and transactions.',
      to: '/settings/connections',
      done:
        members.some((member) => member.up_connected_at !== null) ||
        redbarkConnections.length > 0 ||
        openfeedConnections.length > 0,
    },
  ]
}
