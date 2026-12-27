/**
 * Pure mappers from Up API resources to household ledger upsert rows. Kept in a
 * server-free module so they can be unit-tested without starting the function.
 */

import type { UpAccount, UpCategory, UpSaver, UpTransaction } from '../_shared/up.ts'

/** A row shaped for upsert into public.accounts (source = 'up'). */
export interface AccountUpsert {
  external_id: string
  name: string
  type: 'transaction' | 'savings' | 'home_loan' | 'other'
  balance_cents: number
  currency: string
  source: 'up'
}

/**
 * A row shaped for the `sync_up_transactions` RPC (source = 'up'). It carries no
 * `notes`: that column belongs to the household, and the sync never writes it.
 */
export interface TransactionUpsert {
  household_id: string
  account_id: string
  member_id: string | null
  external_id: string
  external_category: string | null
  external_parent_category: string | null
  is_categorizable: boolean
  transaction_type: string | null
  deep_link_url: string
  up_message: string | null
  up_note: string | null
  performing_customer_name: string | null
  posted_at: string
  amount_cents: number
  description: string
  kind: 'income' | 'expense' | 'transfer'
  status: 'pending' | 'settled'
}

/** A local ledger account already synced from Up, keyed by its Up account id. */
export interface SyncedAccount {
  /** Up's account id, as a transaction's `account` relationship names it. */
  external_id: string
  /** The local `accounts.id`. */
  id: string
  household_id: string
  /** Null for a joint account, which is shared across the household. */
  owner_member_id: string | null
}

/** Maps an Up account to a ledger account row. */
export function mapAccount(account: UpAccount): AccountUpsert {
  const typeByUp: Record<UpAccount['attributes']['accountType'], AccountUpsert['type']> = {
    TRANSACTIONAL: 'transaction',
    SAVER: 'savings',
    HOME_LOAN: 'home_loan',
  }
  return {
    external_id: account.id,
    name: account.attributes.displayName,
    type: typeByUp[account.attributes.accountType],
    balance_cents: account.attributes.balance.valueInBaseUnits,
    currency: account.attributes.balance.currencyCode,
    source: 'up',
  }
}

/** A saver's target, shaped for the `sync_up_goals` RPC. */
export interface GoalTarget {
  /** The Up id of the account holding the saver's balance. */
  external_id: string
  name: string
  target_amount_cents: number
  /** Null for a Maybuy, whose date the RPC works out from its instalments. */
  target_date: string | null
  /** Set for a Maybuy only. */
  maybuy?: MaybuyPlan
}

/** The instalments of a Maybuy, shaped for the `sync_up_goals` RPC. */
export interface MaybuyPlan {
  status: 'active' | 'paused' | 'saved'
  instalment_cents: number
  instalment_frequency: 'daily' | 'weekly' | 'fortnightly' | 'monthly'
  /** The instalments to come and when the next is due; null unless active. */
  instalments_remaining: number | null
  next_instalment_at: string | null
  /** When the plan began, whose day monthly instalments keep to; null when unknown. */
  created_at: string | null
}

/** What a Maybuy says about its goal: its target, that it is over, or neither. */
export type MaybuyReading =
  | { kind: 'goal'; target: GoalTarget }
  | { kind: 'over' }
  | { kind: 'unreadable'; reason: string }

const MAYBUY_FREQUENCY: Readonly<Record<string, MaybuyPlan['instalment_frequency']>> = {
  DAILY: 'daily',
  WEEKLY: 'weekly',
  FORTNIGHTLY: 'fortnightly',
  MONTHLY: 'monthly',
}

/** Bought, declined once saved, or cancelled. */
const MAYBUY_OVER: ReadonlySet<string> = new Set(['BOUGHT', 'NOT_BOUGHT', 'DELETED'])

/** The most instalments a readable plan has left, far beyond any real one. */
const MAX_INSTALMENTS = 10_000

const isPositiveInteger = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0

/** `value` as an ISO instant, or null when it is not one. */
function instant(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const at = new Date(value)
  return Number.isNaN(at.getTime()) ? null : at.toISOString()
}

/**
 * Reads a Maybuy on `accountId`. One that is active with nothing left to save
 * counts as saved. Anything Up does not document makes it unreadable, so its
 * goal is left as it is.
 */
export function readMaybuy(saver: UpSaver, accountId: string): MaybuyReading {
  const info = saver.attributes.maybuyInfo
  const unreadable = (reason: string): MaybuyReading => ({ kind: 'unreadable', reason })
  if (!info) return unreadable('no maybuyInfo')
  if (MAYBUY_OVER.has(info.status ?? '')) return { kind: 'over' }

  const name = saver.attributes.saverInfo?.name
  const price = info.price?.valueInBaseUnits
  const amount = info.installmentAmount?.valueInBaseUnits
  const frequency = Object.hasOwn(MAYBUY_FREQUENCY, info.installmentFrequency ?? '')
    ? MAYBUY_FREQUENCY[info.installmentFrequency!]
    : undefined
  if (!name) return unreadable('no name')
  if (!isPositiveInteger(price)) return unreadable('no price')
  if (!isPositiveInteger(amount)) return unreadable('no installmentAmount')
  if (!frequency) return unreadable('unknown installmentFrequency')

  const goal = (
    plan: Pick<MaybuyPlan, 'status'> & Partial<MaybuyPlan>,
  ): MaybuyReading => ({
    kind: 'goal',
    target: {
      external_id: accountId,
      name,
      target_amount_cents: price,
      target_date: null,
      maybuy: {
        instalment_cents: amount,
        instalment_frequency: frequency,
        instalments_remaining: null,
        next_instalment_at: null,
        created_at: instant(info.createdAt),
        ...plan,
      },
    },
  })

  if (info.status === 'SAVED') return goal({ status: 'saved' })
  if (info.status === 'PAUSED') return goal({ status: 'paused' })
  if (info.status !== 'ACTIVE') return unreadable('unknown status')

  const remaining = info.remainingInstallments
  if (remaining === 0) return goal({ status: 'saved' })
  if (!isPositiveInteger(remaining) || remaining > MAX_INSTALMENTS) {
    return unreadable('no remainingInstallments')
  }
  const next = instant(info.nextScheduledAt)
  if (!next) return unreadable('no nextScheduledAt')
  return goal({ status: 'active', instalments_remaining: remaining, next_instalment_at: next })
}

/**
 * Maps an Up saver to the savings goal it stands for, or null when it stands for
 * none: it has no target, or no account to link. A Maybuy goes through
 * {@link readMaybuy}.
 */
export function mapSaverGoal(saver: UpSaver): GoalTarget | null {
  const { saverType, saverInfo } = saver.attributes
  const account = saver.relationships.account.data
  const target = saverInfo.goalAmount?.valueInBaseUnits ?? 0
  if (saverType === 'MAYBUY' || !account || target <= 0) return null
  return {
    external_id: account.id,
    name: saverInfo.name,
    target_amount_cents: target,
    target_date: saverInfo.goalDate,
  }
}

/** Up transaction types that are always a move Up makes on the owner's behalf. */
const AUTOMATIC_TRANSFER_TYPES: ReadonlySet<string> = new Set(['Round Up', 'Scheduled Transfer'])

/**
 * How Up describes an automatic move it types as a plain `Transfer`: a cover or
 * its undo, a forward, a closed saver's final interest payment, or Save Up's sweep.
 */
const AUTOMATIC_TRANSFER_DESCRIPTION =
  /^(?:(?:(?:Undo )?Cover|Forward|Final interest payment) (?:to|from) |Saved Up$)/

/**
 * Whether Up made `tx` on its owner's behalf rather than the owner or anyone
 * else making it: a round-up, a scheduled auto transfer, a cover (or its undo),
 * a forward, a closed saver's final interest payment, or Save Up's sweep. Such
 * a move is not a transaction in Nest. Up flags none of them, so a `Transfer`
 * is told apart by its description; a transfer the owner makes, a Quick save or
 * a Top Up, is not automatic.
 */
export function isAutomaticTransfer(tx: UpTransaction): boolean {
  const { transactionType, description } = tx.attributes
  if (transactionType === null) return false
  return AUTOMATIC_TRANSFER_TYPES.has(transactionType) ||
    (transactionType === 'Transfer' && AUTOMATIC_TRANSFER_DESCRIPTION.test(description))
}

/**
 * A spending-side cover or undo shaped for the `record_up_covers` RPC, which
 * pairs it with the purchase it covers. Never a ledger row.
 */
export interface CoverUpsert {
  /** Up's id for the cover or undo. */
  external_id: string
  /** Up's id for the saver the cover drew on, its `transferAccount`. */
  from_external_account_id: string
  /** As Up signs it on the spending account: positive for a cover, negative for an undo. */
  amount_cents: number
  /** Up's `createdAt`. */
  posted_at: string
}

/** How Up describes a cover (or its undo) on the spending account it covered. */
const SPENDING_SIDE_COVER = /^(Undo )?Cover from /

/**
 * The cover {@link isAutomaticTransfer} keeps out of the ledger, when `tx` is
 * one on the spending account it covered: `Cover from <saver>`, positive, or
 * `Undo Cover from <saver>`, negative, naming the saver as its
 * `transferAccount`. Null for anything else, the saver's mirror
 * `Cover to <spending>` included.
 */
export function mapCover(tx: UpTransaction): CoverUpsert | null {
  const { attributes, relationships } = tx
  const saver = relationships.transferAccount.data
  const match = SPENDING_SIDE_COVER.exec(attributes.description)
  if (attributes.transactionType !== 'Transfer' || !saver || !match) return null
  const amountCents = attributes.amount.valueInBaseUnits
  if ((match[1] === undefined) !== (amountCents > 0)) return null
  return {
    external_id: tx.id,
    from_external_account_id: saver.id,
    amount_cents: amountCents,
    posted_at: attributes.createdAt,
  }
}

/**
 * Maps an Up transaction to a ledger transaction row, resolving its account from
 * `accounts` (keyed by Up account id) so household and member attribution come
 * from the account the money moved through — `member_id` is the account's owner,
 * null for a joint account, mirroring how the account itself is attributed.
 * Returns null when the account is absent, which is what happens before the
 * account pass has landed it or when the token cannot see it, and for an
 * {@link isAutomaticTransfer}; such a transaction is skipped rather than failing
 * the pass.
 *
 * Amounts stay exactly as Up signs them, a debit negative, so a `HELD` amount
 * revised on settlement carries through unchanged. `posted_at` is Up's
 * `createdAt`, when the payment was made, which settlement never moves. A
 * transaction naming a `transferAccount` moved money between the owner's own
 * accounts and is a `transfer`; otherwise its sign makes it an expense or income.
 */
export function mapTransaction(
  tx: UpTransaction,
  accounts: ReadonlyMap<string, SyncedAccount>,
): TransactionUpsert | null {
  const account = accounts.get(tx.relationships.account.data.id)
  if (!account || isAutomaticTransfer(tx)) return null

  const { attributes, relationships } = tx
  const amountCents = attributes.amount.valueInBaseUnits
  return {
    household_id: account.household_id,
    account_id: account.id,
    member_id: account.owner_member_id,
    external_id: tx.id,
    external_category: relationships.category.data?.id ?? null,
    external_parent_category: relationships.parentCategory.data?.id ?? null,
    is_categorizable: attributes.isCategorizable,
    transaction_type: attributes.transactionType,
    deep_link_url: attributes.deepLinkURL,
    up_message: attributes.message,
    up_note: attributes.note?.text ?? null,
    performing_customer_name: attributes.performingCustomer?.displayName ?? null,
    posted_at: attributes.createdAt,
    amount_cents: amountCents,
    description: attributes.description,
    kind: relationships.transferAccount.data ? 'transfer' : amountCents < 0 ? 'expense' : 'income',
    status: attributes.status === 'SETTLED' ? 'settled' : 'pending',
  }
}

/** A row shaped for the `sync_up_categories` RPC. */
export interface CategoryUpsert {
  id: string
  name: string
  parent_id: string | null
}

/** Maps an Up category onto its `up_category` row; a parent has a null `parent_id`. */
export function mapCategory(category: UpCategory): CategoryUpsert {
  return {
    id: category.id,
    name: category.attributes.name,
    parent_id: category.relationships.parent.data?.id ?? null,
  }
}
