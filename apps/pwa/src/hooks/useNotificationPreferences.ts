import { useCallback } from 'react'
import type { Enums, Tables } from '../lib/database.types'
import { useHouseholdUpsertCollection } from './useCollection'

export type NotificationTrigger = Enums<'notification_trigger'>
export type NotificationPreference = Tables<'notification_preference'>

/** The triggers, in the order the settings list shows them. */
export const NOTIFICATION_TRIGGERS: readonly NotificationTrigger[] = [
  'buffer_negative',
  'pay_split_change',
  'goal_eta_slipped',
  'temporary_item_expiring',
  'fy_boundary',
  'gift_purchase_unassigned',
  'gift_candidate_new',
  'transaction_review',
  'account_balance_low',
]

/** The balance an account must fall below to notify a member who has not chosen their own. */
export const DEFAULT_LOW_BALANCE_THRESHOLD_CENTS = 100_00

/**
 * Whether a trigger is on for a member with no preference row, matching the
 * evaluator's `DEFAULT_ENABLED`: every trigger but `transaction_review`, a
 * prompt per transaction that a member opts in to.
 */
export function enabledByDefault(trigger: NotificationTrigger): boolean {
  return trigger !== 'transaction_review'
}

interface PreferenceUpsert {
  member_id: string
  trigger: NotificationTrigger
  enabled: boolean
  threshold_cents?: number
}

export interface UseNotificationPreferencesResult {
  loading: boolean
  /** Whether a trigger is on for the signed-in member — {@link enabledByDefault} when no row exists yet. */
  enabled: (trigger: NotificationTrigger) => boolean
  /** Turns a trigger on or off for the signed-in member (upserts its row). */
  setEnabled: (trigger: NotificationTrigger, next: boolean) => Promise<void>
  /** The signed-in member's `account_balance_low` threshold — {@link DEFAULT_LOW_BALANCE_THRESHOLD_CENTS} when none is stored. */
  lowBalanceThresholdCents: number
  /** Stores the signed-in member's `account_balance_low` threshold, turning the trigger on. */
  setLowBalanceThreshold: (cents: number) => Promise<void>
}

/**
 * The signed-in member's notification on/off choices. RLS scopes
 * `notification_preference` to the member, so a household read returns only
 * their own rows; an absent row means {@link enabledByDefault}, matching the
 * evaluator. `memberId` is null until the members load resolves,
 * which only blocks writing.
 */
export function useNotificationPreferences(
  memberId: string | null,
): UseNotificationPreferencesResult {
  const { rows, loading, upsert } = useHouseholdUpsertCollection<
    'notification_preference',
    PreferenceUpsert
  >({ table: 'notification_preference', onConflict: 'member_id,trigger' })

  const enabled = useCallback(
    (trigger: NotificationTrigger) =>
      rows?.find((row) => row.trigger === trigger)?.enabled ?? enabledByDefault(trigger),
    [rows],
  )

  const lowBalanceThresholdCents =
    rows?.find((row) => row.trigger === 'account_balance_low')?.threshold_cents ??
    DEFAULT_LOW_BALANCE_THRESHOLD_CENTS

  const save = useCallback(
    async (preference: Omit<PreferenceUpsert, 'member_id'>) => {
      if (memberId === null) {
        throw new Error('The signed-in user has no member row to set a preference against')
      }
      await upsert({ member_id: memberId, ...preference })
    },
    [memberId, upsert],
  )

  const setEnabled = useCallback(
    (trigger: NotificationTrigger, next: boolean) => save({ trigger, enabled: next }),
    [save],
  )

  const setLowBalanceThreshold = useCallback(
    (cents: number) =>
      save({ trigger: 'account_balance_low', enabled: true, threshold_cents: cents }),
    [save],
  )

  return { loading, enabled, setEnabled, lowBalanceThresholdCents, setLowBalanceThreshold }
}
