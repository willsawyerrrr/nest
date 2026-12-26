/**
 * Who a savings goal may be shown to, for the functions reading goals with a
 * service-role client past `savings_goal`'s row-level security.
 */

/** The `savings_goal` column that says whose goal it is; null for the whole household's. */
export interface OwnedGoal {
  owner_member_id: string | null
}

/** The goals `memberId` sees in the app: the household's, and their own. */
export function goalsVisibleTo<Goal extends OwnedGoal>(
  goals: readonly Goal[],
  memberId: string,
): Goal[] {
  return goals.filter((goal) => goal.owner_member_id === null || goal.owner_member_id === memberId)
}

/** The goals every one of a household's `memberCount` members sees. */
export function goalsVisibleToAll<Goal extends OwnedGoal>(
  goals: readonly Goal[],
  memberCount: number,
): Goal[] {
  return goals.filter((goal) => goal.owner_member_id === null || memberCount === 1)
}
