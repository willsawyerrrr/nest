/**
 * The service-role I/O behind `notify.ts`'s delivery loop and the
 * transaction-review and low-balance prompts, shared by `notify-eval`,
 * `up-sync` and `up-webhook`. Every read is scoped to one household.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { type ApnsSender, createApnsSender, loadApnsKeys } from './apns.ts'
import type { PayeeCategoryRow } from './categorySuggestions.ts'
import type {
  ApnsDeviceRow,
  DeliveryDeps,
  LogRow,
  PreferenceRow,
  SubscriptionRow,
} from './notify.ts'
import { type MemberThreshold, notifyLowBalances, type SpendingAccount } from './lowBalance.ts'
import {
  notifyInsertedTransactions,
  type ReviewContext,
  type ReviewTransactionRow,
  type UpCategoryNameRow,
  type UpHandleRow,
} from './transactionReview.ts'
import { loadVapidKeys } from './vapid.ts'
import { createPushSender, type PushSender } from './webpush.ts'
import { log } from './telemetry.ts'

/** How far back `notification_log` is read for the dedupe check. */
const LOG_LOOKBACK_DAYS = 40

/**
 * The most ids one read filters on, keeping its URL short: a history backfill
 * inserts thousands of rows in a run.
 */
const ID_BATCH_SIZE = 100

/** The `transactions` columns the review prompt reads. */
export const REVIEW_TRANSACTION_COLUMNS =
  'id, account_id, description, amount_cents, posted_at, created_at, is_categorizable, reviewed_at, external_category, performing_customer_name'

/** The configured senders; a channel that is unset or malformed is null. */
export interface Senders {
  sendPush: PushSender | null
  sendApns: ApnsSender | null
}

/** Binds the Web Push and APNs senders from their Vault-held keys. */
export async function loadSenders(admin: SupabaseClient): Promise<Senders> {
  const [sendPush, sendApns] = await Promise.all([
    loadVapidKeys(admin).then((keys) => keys && createPushSender(keys)).catch(() => null),
    loadApnsKeys(admin).then((keys) => keys && createApnsSender(keys)).catch(() => null),
  ])
  return { sendPush, sendApns }
}

/** Stands in for a sender that is not configured; its devices are never loaded. */
const unconfigured = () => Promise.resolve({ delivered: false, gone: false } as const)

/** The delivery loop's reads and writes, on a service-role client. */
export function deliveryDeps(admin: SupabaseClient, senders: Senders): DeliveryDeps {
  const sinceIso = new Date(Date.now() - LOG_LOOKBACK_DAYS * 86_400_000).toISOString()
  return {
    loadSubscriptions: async (householdId) => {
      if (!senders.sendPush) return []
      const { data, error } = await admin
        .from('push_subscription')
        .select('id, member_id, endpoint, p256dh, auth')
        .eq('household_id', householdId)
      if (error) throw new Error(`Failed to read push_subscription: ${error.message}`)
      return (data ?? []) as SubscriptionRow[]
    },
    loadApnsDevices: async (householdId) => {
      if (!senders.sendApns) return []
      const { data, error } = await admin
        .from('apns_device')
        .select('id, member_id, token, environment')
        .eq('household_id', householdId)
      if (error) throw new Error(`Failed to read apns_device: ${error.message}`)
      return (data ?? []) as ApnsDeviceRow[]
    },
    loadPreferences: async (householdId) => {
      const { data, error } = await admin
        .from('notification_preference')
        .select('member_id, trigger, enabled')
        .eq('household_id', householdId)
      if (error) throw new Error(`Failed to read notification_preference: ${error.message}`)
      return (data ?? []) as PreferenceRow[]
    },
    loadRecentLog: async (householdId) => {
      const { data, error } = await admin
        .from('notification_log')
        .select('member_id, trigger, dedupe_key, sent_at')
        .eq('household_id', householdId)
        .gte('sent_at', sinceIso)
      if (error) throw new Error(`Failed to read notification_log: ${error.message}`)
      return (data ?? []) as LogRow[]
    },
    sendPush: senders.sendPush ?? unconfigured,
    sendApns: senders.sendApns ?? unconfigured,
    prune: async (deviceIds) => {
      const { error } = await admin.from('push_subscription').delete().in('id', deviceIds)
      if (error) throw new Error(`Failed to prune push_subscription: ${error.message}`)
    },
    pruneApns: async (deviceIds) => {
      const { error } = await admin.from('apns_device').delete().in('id', deviceIds)
      if (error) throw new Error(`Failed to prune apns_device: ${error.message}`)
    },
    // `ignoreDuplicates`: a concurrent pass (a webhook and the poll, or the
    // daily backstop) that logged the same send first is not an error.
    recordLog: async ({ householdId, memberId, trigger, dedupeKey }) => {
      const { error } = await admin.from('notification_log').upsert({
        household_id: householdId,
        member_id: memberId,
        trigger,
        dedupe_key: dedupeKey,
      }, { onConflict: 'member_id,trigger,dedupe_key', ignoreDuplicates: true })
      if (error) throw new Error(`Failed to record notification_log: ${error.message}`)
    },
  }
}

/** The Up handles each member's own individual accounts carry. */
export async function readUpHandles(
  admin: SupabaseClient,
  householdId: string,
): Promise<UpHandleRow[]> {
  const { data, error } = await admin.rpc('up_customer_handles', { p_household_id: householdId })
  if (error) throw new Error(`Failed to read Up handles: ${error.message}`)
  return (data ?? []) as UpHandleRow[]
}

/** Up's category names. */
export async function readUpCategories(admin: SupabaseClient): Promise<UpCategoryNameRow[]> {
  const { data, error } = await admin.from('up_category').select('id, name')
  if (error) throw new Error(`Failed to read up_category: ${error.message}`)
  return (data ?? []) as UpCategoryNameRow[]
}

/**
 * The categories the payees of `transactions` have had. Best effort: a failure
 * is logged and suggests nothing, so the prompt still goes out.
 */
export async function readPayeeCategories(
  admin: SupabaseClient,
  householdId: string,
  transactions: readonly ReviewTransactionRow[],
): Promise<PayeeCategoryRow[]> {
  if (transactions.length === 0) return []
  const { data, error } = await admin.rpc('payee_categories', {
    p_household_id: householdId,
    p_payees: [...new Set(transactions.map((transaction) => transaction.description))],
  })
  if (error) {
    log.error(`Failed to read payee categories: ${error.message}`)
    return []
  }
  return (data ?? []) as PayeeCategoryRow[]
}

/** Everything besides the transactions the review prompt reads for one household. */
async function readReviewContext(
  admin: SupabaseClient,
  householdId: string,
  transactions: readonly ReviewTransactionRow[],
): Promise<ReviewContext> {
  const [accounts, members, handles, categories, purchases, payeeCategories] = await Promise.all(
    [
      admin.from('accounts').select('id, owner_member_id').eq('household_id', householdId),
      admin.from('members').select('id, name').eq('household_id', householdId),
      readUpHandles(admin, householdId),
      readUpCategories(admin),
      admin.from('gift_purchase').select('transaction_id').eq('household_id', householdId)
        .not('transaction_id', 'is', null),
      readPayeeCategories(admin, householdId, transactions),
    ],
  )
  for (
    const [table, result] of [
      ['accounts', accounts],
      ['members', members],
      ['gift_purchase', purchases],
    ] as const
  ) {
    if (result.error) throw new Error(`Failed to read ${table}: ${result.error.message}`)
  }
  return {
    accounts: accounts.data ?? [],
    members: members.data ?? [],
    handles,
    categories,
    linkedTransactionIds: new Set(
      (purchases.data ?? []).map((row) => row.transaction_id as string),
    ),
    payeeCategories,
  }
}

/**
 * Prompts review of the Up transactions an ingestion pass just inserted. Best
 * effort: a failure is logged, never thrown, so it costs the ingestion
 * nothing, and `notify-eval`'s daily backstop retries the delivery. Senders
 * are bound only when there is something to send.
 */
export async function promptReviewOfInserted(
  admin: SupabaseClient,
  householdId: string,
  ids: readonly string[],
): Promise<void> {
  if (ids.length === 0) return
  try {
    await notifyInsertedTransactions(
      {
        loadTransactions: async (household, transactionIds) => {
          const rows: ReviewTransactionRow[] = []
          for (let i = 0; i < transactionIds.length; i += ID_BATCH_SIZE) {
            const { data, error } = await admin
              .from('transactions')
              .select(REVIEW_TRANSACTION_COLUMNS)
              .eq('household_id', household)
              .eq('source', 'up')
              .in('id', transactionIds.slice(i, i + ID_BATCH_SIZE))
            if (error) throw new Error(`Failed to read transactions: ${error.message}`)
            rows.push(...(data ?? []) as ReviewTransactionRow[])
          }
          return rows
        },
        loadContext: (household, transactions) => readReviewContext(admin, household, transactions),
        delivery: async () => deliveryDeps(admin, await loadSenders(admin)),
      },
      householdId,
      ids,
      new Date(),
    )
  } catch (error) {
    log.error(`Prompting review of new transactions in household ${householdId} failed:`, error)
  }
}

/** A household's open Up spending accounts with a balance, or just `accountId` when given. */
async function readSpendingAccounts(
  admin: SupabaseClient,
  householdId: string,
  accountId?: string,
): Promise<SpendingAccount[]> {
  let accountsQuery = admin
    .from('accounts')
    .select('id, name, owner_member_id')
    .eq('household_id', householdId)
    .eq('source', 'up')
    .eq('type', 'transaction')
    .is('deleted_from_source_at', null)
  if (accountId) accountsQuery = accountsQuery.eq('id', accountId)
  const [accounts, balances] = await Promise.all([
    accountsQuery,
    admin.from('account_balance').select('account_id, balance_cents')
      .eq('household_id', householdId),
  ])
  if (accounts.error) throw new Error(`Failed to read accounts: ${accounts.error.message}`)
  if (balances.error) throw new Error(`Failed to read account_balance: ${balances.error.message}`)
  const balanceByAccount = new Map(
    (balances.data ?? []).map((row) => [row.account_id as string, row.balance_cents as number]),
  )
  return (accounts.data ?? []).flatMap((account) => {
    const balance_cents = balanceByAccount.get(account.id)
    return balance_cents === undefined ? [] : [{ ...account, balance_cents }]
  })
}

/** Every member of a household with their low-balance threshold. */
async function readThresholds(
  admin: SupabaseClient,
  householdId: string,
): Promise<MemberThreshold[]> {
  const [members, preferences] = await Promise.all([
    admin.from('members').select('id').eq('household_id', householdId),
    admin.from('notification_preference').select('member_id, threshold_cents')
      .eq('household_id', householdId).eq('trigger', 'account_balance_low'),
  ])
  if (members.error) throw new Error(`Failed to read members: ${members.error.message}`)
  if (preferences.error) {
    throw new Error(`Failed to read notification_preference: ${preferences.error.message}`)
  }
  const thresholds = new Map(
    (preferences.data ?? []).map((row) => [row.member_id, row.threshold_cents]),
  )
  return (members.data ?? []).map(({ id }) => ({
    member_id: id,
    threshold_cents: thresholds.get(id) ?? null,
  }))
}

/**
 * Warns of a household's low spending-account balances, or just `accountId`'s,
 * as stored. Best effort: a failure is logged, never thrown, and the next poll
 * checks again. The dedupe reads the trigger's log however old, since a balance
 * can stay low for longer than {@link LOG_LOOKBACK_DAYS}.
 */
export async function warnOfLowBalances(
  admin: SupabaseClient,
  householdId: string,
  accountId?: string,
): Promise<void> {
  try {
    await notifyLowBalances(
      {
        loadAccounts: (household) => readSpendingAccounts(admin, household, accountId),
        loadMembers: (household) => readThresholds(admin, household),
        clearLog: async (recovered) => {
          const accountsByMember = Map.groupBy(recovered, (row) => row.memberId)
          for (const [memberId, rows] of accountsByMember) {
            const { error } = await admin.from('notification_log').delete()
              .eq('member_id', memberId)
              .eq('trigger', 'account_balance_low')
              .in('dedupe_key', rows.map((row) => row.accountId))
            if (error) throw new Error(`Failed to clear notification_log: ${error.message}`)
          }
        },
        delivery: async () => ({
          ...deliveryDeps(admin, await loadSenders(admin)),
          loadRecentLog: async (household) => {
            const { data, error } = await admin
              .from('notification_log')
              .select('member_id, trigger, dedupe_key, sent_at')
              .eq('household_id', household)
              .eq('trigger', 'account_balance_low')
            if (error) throw new Error(`Failed to read notification_log: ${error.message}`)
            return (data ?? []) as LogRow[]
          },
        }),
      },
      householdId,
      new Date(),
    )
  } catch (error) {
    log.error(`Checking for low balances in household ${householdId} failed:`, error)
  }
}
