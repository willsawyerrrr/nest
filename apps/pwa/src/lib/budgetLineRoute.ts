import type { BudgetLine } from '../hooks/useBudgetLines'
import { accountLabel } from './accountName'
import type { Tables } from './database.types'
import type { BudgetGroup } from './domain'

/** A goal as budget items link to it. */
export interface LinkableGoal {
  id: string
  name: string
  linkedAccountId?: string | null
  /** Set on an Up Maybuy, which no other item may fund. */
  maybuy_status?: Tables<'savings_goal'>['maybuy_status']
}

/** Whether lines in a group route via a savings goal rather than a funding account. */
function groupLinksGoal(group: BudgetGroup): boolean {
  return group === 'savings' || group === 'investments'
}

/** Where a budget line sends its money, ready to render as a route badge. */
export interface LineRoute {
  /** The account/saver name the icon is derived from. */
  iconName: string
  /** The route's emoji-stripped display text. */
  label: string
  /** The badge's hover text. */
  title: string
  /** True when the line is drawn from a member's allowance, so the badge shows a wallet rather than an account icon. */
  drawn?: boolean
}

/** The route naming the account that funds a line. */
export function fundingRoute(accountName: string): LineRoute {
  const label = accountLabel(accountName)
  return { iconName: accountName, label, title: `Funded from ${label}` }
}

/**
 * The route a line displays: a Savings/Investments line names its linked goal,
 * iconed by the goal's linked saver, as does a Temporary line with a goal and no
 * account, unless the goal only repeats its name; every other line names its
 * funding account.
 * A line drawn from a member's allowance names that allowance instead — it is
 * funded with the allowance, so it has no route of its own. Undefined when the
 * line is unrouted or the target is not in the supplied data.
 */
export function resolveRoute(
  line: BudgetLine,
  goals: readonly LinkableGoal[],
  accountNames: Map<string, string>,
  allowanceNames: Map<string, string> = new Map(),
): LineRoute | undefined {
  const allowanceName = line.allowance_member_id
    ? allowanceNames.get(line.allowance_member_id)
    : undefined
  if (allowanceName) {
    return {
      iconName: allowanceName,
      label: allowanceName,
      title: `Drawn from ${allowanceName}`,
      drawn: true,
    }
  }
  const linksGoal =
    groupLinksGoal(line.line_group) ||
    (line.line_group === 'temporary' && line.goal_id !== null && !line.destination_account_id)
  if (linksGoal) {
    const goal = line.goal_id ? goals.find((g) => g.id === line.goal_id) : undefined
    if (!goal || (line.line_group === 'temporary' && goal.name === line.name)) {
      return undefined
    }
    const label = accountLabel(goal.name)
    const linkedName = goal.linkedAccountId ? accountNames.get(goal.linkedAccountId) : undefined
    return { iconName: linkedName ?? goal.name, label, title: `Goal: ${label}` }
  }
  const name = line.destination_account_id
    ? accountNames.get(line.destination_account_id)
    : undefined
  if (!name) {
    return undefined
  }
  return fundingRoute(name)
}
