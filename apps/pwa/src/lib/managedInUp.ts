import type { Tables } from './database.types'
import { formatCents } from './money'

type Goal = Tables<'savings_goal'>

/** Whether Up keeps the goal or budget item: a goal then takes only planning settings, an item nothing. */
export function isManagedInUp(row: Partial<Pick<Goal, 'managed_by'>>): boolean {
  return row.managed_by === 'up'
}

/** Whether the goal is an Up Maybuy, funded by its own instalments and never queued. */
export function isMaybuy(goal: Partial<Pick<Goal, 'maybuy_status'>>): boolean {
  return goal.maybuy_status != null
}

const CADENCES: Record<NonNullable<Goal['instalment_frequency']>, string> = {
  daily: 'a day',
  weekly: 'a week',
  fortnightly: 'a fortnight',
  monthly: 'a month',
}

/** A Maybuy's instalment as Up takes it, `$50.00 a week`; null for any other goal. */
export function instalmentLabel(
  goal: Pick<Goal, 'instalment_cents' | 'instalment_frequency'>,
): string | null {
  return goal.instalment_cents === null || goal.instalment_frequency === null
    ? null
    : `${formatCents(goal.instalment_cents)} ${CADENCES[goal.instalment_frequency]}`
}

/** The copy for a write refused because Up manages the row or already funds the goal. */
export const MANAGED_IN_UP_COPY = {
  item: 'Up manages this item. Change it in the Up app.',
  funding: 'Up already funds this Maybuy with its own instalments. Pick another goal.',
  planItem:
    'This plan changes a budget item that is managed in Up. Reset that change to save the rest.',
  planFunding:
    'This plan funds a Maybuy, which Up already funds with its own instalments. Reset that change to save the rest.',
  planGoal: 'This plan changes a goal that is managed in Up. Reset that change to save the rest.',
} as const
