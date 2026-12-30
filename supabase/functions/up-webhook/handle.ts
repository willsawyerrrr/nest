/**
 * The webhook delivery flow, with its I/O injected so verification and routing
 * are unit-tested without a network or database. `index.ts` wires the real
 * Vault reads, Up client, and ledger RPCs.
 */

import { isUpAuthError, type UpTransaction } from '../_shared/up.ts'
import {
  type CoverUpsert,
  mapCover,
  mapTransaction,
  type SyncedAccount,
  type TransactionUpsert,
} from '../up-sync/map.ts'
import type { SyncedTransaction } from '../up-sync/sync.ts'
import { isSignatureValid } from './signature.ts'
import { log } from '../_shared/telemetry.ts'

/** The webhook event types Up delivers. */
type UpEventType = 'PING' | 'TRANSACTION_CREATED' | 'TRANSACTION_SETTLED' | 'TRANSACTION_DELETED'

/** A webhook delivery payload (subset of the JSON:API shape). */
interface UpWebhookEvent {
  readonly data: {
    readonly attributes: { readonly eventType: UpEventType }
    readonly relationships: {
      readonly transaction?: { readonly data: { readonly id: string } | null }
    }
  }
}

/** One delivery as it reached the function. */
export interface Delivery {
  /** The `m` query parameter naming whose webhook this is. */
  memberId: string | null
  /** The `X-Up-Authenticity-Signature` header. */
  signature: string | null
  rawBody: string
}

export interface DeliveryDeps {
  /** The member's webhook secret, or null when none is stored. */
  secretFor: (memberId: string) => Promise<string | null>
  /** The member's household, or null when the member is gone. */
  householdFor: (memberId: string) => Promise<string | null>
  /** The member's Up token, or null when none is stored. */
  tokenFor: (memberId: string) => Promise<string | null>
  /** Reads one Up transaction, or null when Up no longer has it. */
  getTransaction: (token: string, id: string) => Promise<UpTransaction | null>
  /** Resolves a household's local Up account by its Up id, or null when unsynced. */
  accountFor: (householdId: string, upAccountId: string) => Promise<SyncedAccount | null>
  /**
   * Where the account's history starts: its owner's, or for a joint account
   * (`owner_member_id` null) the earliest among the household's connected members.
   */
  historyStartFor: (account: SyncedAccount) => Promise<Date>
  /** Whether the household's ledger already holds the Up transaction. */
  isStored: (householdId: string, externalId: string) => Promise<boolean>
  syncTransactions: (householdId: string, rows: TransactionUpsert[]) => Promise<SyncedTransaction[]>
  /** Deletes a household's Up rows Up no longer has, keeping any a gift purchase links. */
  deleteTransactions: (householdId: string, externalIds: string[]) => Promise<void>
  /**
   * Records the covers read on one of a household's accounts and re-pairs all
   * of the account's covers with its purchases.
   */
  recordCovers: (householdId: string, accountId: string, covers: CoverUpsert[]) => Promise<void>
  /** Prompts review of the rows this delivery newly inserted. Best effort: it logs rather than throws. */
  promptReview: (householdId: string, insertedIds: string[]) => Promise<void>
  /**
   * Refreshes the account's stored balance from Up and warns the members who see
   * it when it is low. Best effort: it logs rather than throws.
   */
  checkBalance: (householdId: string, account: SyncedAccount, token: string) => Promise<void>
}

export interface DeliveryResult {
  status: number
  body: string
  /** The ledger rows this delivery newly inserted (not ones it updated). */
  insertedIds: string[]
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function result(status: number, body: string, insertedIds: string[] = []): DeliveryResult {
  return { status, body, insertedIds }
}

/**
 * Handles one Up delivery for the member its URL names.
 *
 * The member's own secret verifies the HMAC before anything else is read, and
 * an unknown member, a missing secret, or a bad signature are one
 * indistinguishable `401`. `PING` is a bare `200`. `TRANSACTION_CREATED` and
 * `TRANSACTION_SETTLED` re-read the transaction with the member's token, map it
 * as `up-sync` does, and upsert it through `sync_up_transactions`, so a joint
 * account's two deliveries (one per member's webhook) collapse to one row in a
 * household its holders share, and land in each one's own household otherwise; a
 * transaction on an account not yet synced is skipped for the poll to land.
 * One made before the account's history starts updates the row the ledger holds
 * and is otherwise skipped, so a late settlement adds no older row.
 * A newly inserted row prompts its owner, or a joint account's purchaser, to
 * review it, and its account's balance is refreshed and checked against each
 * member's low-balance threshold. A cover (or its undo) on a spending account is never landed: it is
 * recorded through `record_up_covers`, which marks the purchase it covered; a
 * landed expense re-pairs its account's covers, so one read first resolves.
 * `TRANSACTION_DELETED` deletes the row unless a gift purchase links it.
 *
 * A failure retrying could fix (the database, an Up outage or rate limit) is a
 * `500`, so Up redelivers; one it could not (a token Up rejects, a member
 * without one) is acknowledged with a `200` and logged.
 */
export async function handleDelivery(
  delivery: Delivery,
  deps: DeliveryDeps,
): Promise<DeliveryResult> {
  const { memberId, signature, rawBody } = delivery
  if (!memberId || !UUID.test(memberId) || !signature) return result(401, 'Unauthorized')

  let secret: string | null
  try {
    secret = await deps.secretFor(memberId)
  } catch (error) {
    log.error(`Reading the webhook secret for member ${memberId} failed:`, error)
    return result(500, 'Error')
  }
  if (!secret || !(await isSignatureValid(rawBody, signature, secret))) {
    return result(401, 'Unauthorized')
  }

  let event: UpWebhookEvent
  try {
    event = JSON.parse(rawBody) as UpWebhookEvent
  } catch {
    return result(400, 'Invalid body')
  }
  const eventType = event.data?.attributes?.eventType
  if (eventType === 'PING') return result(200, 'OK')
  if (
    eventType !== 'TRANSACTION_CREATED' && eventType !== 'TRANSACTION_SETTLED' &&
    eventType !== 'TRANSACTION_DELETED'
  ) {
    return result(200, 'Ignored')
  }
  const transactionId = event.data.relationships?.transaction?.data?.id
  if (!transactionId) return result(400, 'Invalid body')

  try {
    const householdId = await deps.householdFor(memberId)
    if (!householdId) return result(200, 'Ignored')

    if (eventType === 'TRANSACTION_DELETED') {
      await deps.deleteTransactions(householdId, [transactionId])
      return result(200, 'OK')
    }

    const token = await deps.tokenFor(memberId)
    if (!token) return result(200, 'Ignored')
    const transaction = await deps.getTransaction(token, transactionId)
    if (!transaction) return result(200, 'Ignored')

    const upAccountId = transaction.relationships.account.data.id
    const account = await deps.accountFor(householdId, upAccountId)
    if (!account) return result(200, 'Ignored')
    const cover = mapCover(transaction)
    if (cover) {
      await deps.recordCovers(householdId, account.id, [cover])
      return result(200, 'OK')
    }
    const row = mapTransaction(transaction, new Map([[upAccountId, account]]))
    if (!row) return result(200, 'Ignored')

    const start = await deps.historyStartFor(account)
    if (
      Date.parse(row.posted_at) < start.getTime() &&
      !(await deps.isStored(householdId, transactionId))
    ) {
      return result(200, 'Ignored')
    }

    const synced = await deps.syncTransactions(householdId, [row])
    const insertedIds = synced.filter((tx) => tx.inserted).map((tx) => tx.id)
    if (row.kind === 'expense') await deps.recordCovers(householdId, account.id, [])
    await deps.promptReview(householdId, insertedIds)
    if (insertedIds.length > 0) await deps.checkBalance(householdId, account, token)
    return result(200, 'OK', insertedIds)
  } catch (error) {
    log.error(`Handling ${eventType} for member ${memberId} failed:`, error)
    return isUpAuthError(error) ? result(200, 'Ignored') : result(500, 'Error')
  }
}
