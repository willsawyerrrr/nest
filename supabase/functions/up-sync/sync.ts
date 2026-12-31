/**
 * The sync flow, with its I/O injected so the row-building and orchestration
 * logic is unit-tested without a network or database. `index.ts` wires the real
 * member enumeration, Vault token read, Up calls, and writes.
 *
 * Three passes per member, in order: every Up account's balance, every account's
 * transactions since its own high-water mark, then a rescan of the gift category
 * over a trailing window. The account pass runs first so a transaction resolves
 * against an account that is certain to be present.
 * The account pass also reconciles: the ids a member's token returned are the
 * authoritative set for that member's individually-owned Up accounts, and one
 * the token no longer reports is deleted when nothing references it or flagged
 * `deleted_from_source_at` when something does. Joint accounts need every
 * connected member of the household to have synced with a readable token in the
 * same run, so they are reconciled once per household after the member loop,
 * against the union of the ids those members' tokens returned.
 *
 * Before that reconcile, a savers pass keeps one savings goal in step with every
 * saver that has a target, so a closed saver's goal goes before the reconcile
 * looks for what still references its account. Joint savers' goals settle once
 * per household, before the joint reconcile.
 *
 * Once per run, the first member whose token lists their accounts also
 * refreshes `up_category` from Up's category taxonomy, which is the same for
 * every token. A member whose token lists their accounts but who has no Up
 * webhook stored gets one registered, best effort.
 */

import {
  isUpAuthError,
  type UpAccount,
  type UpCategory,
  type UpSaver,
  type UpTransaction,
} from '../_shared/up.ts'
import {
  type AccountUpsert,
  type CategoryUpsert,
  type CoverUpsert,
  type GoalTarget,
  mapAccount,
  mapCategory,
  mapCover,
  mapSaverGoal,
  mapTransaction,
  readMaybuy,
  type SyncedAccount,
  type TransactionUpsert,
} from './map.ts'
import { log } from '../_shared/telemetry.ts'
import { earliestHistoryStart } from '../_shared/upHistory.ts'

/**
 * The Up category the gift rescan polls. Up files gifts and charity donations
 * together, so a candidate may be either; the household tells them apart by
 * linking one to a gift budget or dismissing it.
 */
export const UP_GIFT_CATEGORY = 'gifts-and-charity'

/**
 * How far back each run rescans for gift-category transactions.
 *
 * The ledger pass follows a per-account high-water mark, which never revisits a
 * transaction once it is behind the mark. A transaction's category is not part
 * of any cursor Up offers: a transaction carries no `updatedAt`, no webhook
 * event fires when someone recategorises one in the Up app, and `filter[since]`
 * filters on `createdAt`, which never moves. Recategorising into gifts is the
 * normal case rather than the exception — Up files a purchase under its
 * merchant's category (`clothing-and-accessories` for a present bought at a
 * clothes shop) until the household moves it to gifts by hand, which can be long
 * after the purchase — so the gift category is rescanned in full every run over
 * this window, catching what the mark has stepped past.
 *
 * A year keeps a full annual cycle of occasions in scope, and the window is
 * sized for that rather than for volume: `filter[category]` narrows the rescan
 * to gifts and charity, a handful of pages across a whole year.
 *
 * A row recategorised away from gifts once it is older than the window is not
 * refreshed and keeps its gift category; dismissing it as "not a gift" is what
 * clears it from the inbox.
 */
export const GIFT_WINDOW_DAYS = 365

/**
 * The overlap the ledger pass re-reads behind how far it last read an account, so a hold that settles after a later transaction was synced, and
 * clock skew between Up and the ledger, are not stepped past. The upsert makes
 * re-reading harmless.
 */
export const LEDGER_OVERLAP_HOURS = 24

const MILLISECONDS_PER_HOUR = 60 * 60 * 1000
const MILLISECONDS_PER_DAY = 24 * MILLISECONDS_PER_HOUR

/** Rows per `sync_up_transactions` call, keeping a backfill's payloads modest. */
export const SYNC_BATCH_SIZE = 500

/** The start of the trailing gift window ending at `now`. */
export function giftWindowStart(now: Date = new Date()): Date {
  return new Date(now.getTime() - GIFT_WINDOW_DAYS * MILLISECONDS_PER_DAY)
}

/**
 * The span each ledger read covers. A longer one is read oldest first in windows
 * of this length, each landed and marked before the next, so a run cut short
 * resumes from its last window.
 */
export const HISTORY_WINDOW_DAYS = 90

/**
 * How long into a run the ledger pass keeps starting windows that end before
 * the present. It leaves the rest of the 150 seconds an edge function may take
 * for the final windows and the passes that follow; the next run carries on.
 */
export const HISTORY_BUDGET_MS = 60_000

/**
 * Where the ledger pass resumes one account: {@link LEDGER_OVERLAP_HOURS} behind
 * how far it has read there (`ledger_read_through`), the overlap never reaching
 * before `start`, or `start` itself when it has read nothing.
 */
export function ledgerSince(readThrough: string | null, start: Date): Date {
  if (readThrough === null) return start
  const mark = Date.parse(readThrough)
  return new Date(
    Math.max(mark - LEDGER_OVERLAP_HOURS * MILLISECONDS_PER_HOUR, Math.min(start.getTime(), mark)),
  )
}

/** A synced account as the ledger pass reads it. */
export interface LedgerAccount extends SyncedAccount {
  /**
   * Whether the account's next ledger pass re-reads from its history start
   * rather than its high-water mark, re-landing every row from there.
   */
  ledger_resync_pending: boolean
  /**
   * How far the ledger pass has read the account: the newest Up `createdAt`,
   * landed or not, so an account whose transactions are all automatic transfers
   * still advances, or while its history is still being read, the end of the last
   * window; null until it has read anything.
   */
  ledger_read_through: string | null
  /** Whether the ledger pass has read the account up to the present. */
  ledger_caught_up: boolean
}

/** A connected member and the household its accounts belong to. */
export interface ConnectedMember {
  memberId: string
  householdId: string
  /** The member's display name, used to disambiguate individual account names. */
  name: string
  /** Where the member's history starts (`members.up_history_start`), null for the default. */
  historyStart: string | null
}

/** An account upsert row stamped with its household and owning member. */
export interface AccountRow extends AccountUpsert {
  household_id: string
  owner_member_id: string | null
}

/** One row `sync_up_transactions` landed, and whether it was new to the ledger. */
export interface SyncedTransaction {
  id: string
  inserted: boolean
}

/** The local gift-category Up rows a member's gift rescan covers. */
export interface StoredGiftQuery {
  /** The local account ids the member's token can see. */
  accountIds: string[]
  /** The window's start, an RFC-3339 instant, bounding `posted_at`. */
  since: string
}

/** One member's authoritative Up-account set for the reconcile pass. */
export interface AccountReconcile {
  memberId: string
  householdId: string
  /** Every Up account id this member's token returned this run. */
  presentExternalIds: string[]
}

/**
 * One household's authoritative joint-Up-account set for the joint reconcile
 * pass. Only built for a household where every connected member in scope synced
 * with a readable token this run.
 */
export interface JointAccountReconcile {
  householdId: string
  /**
   * The union of every Up account id the household's members' tokens returned
   * this run — the set a joint account must be absent from to count as deleted
   * in Up.
   */
  presentExternalIds: string[]
}

/** The goals of one member's individual savers, or of a household's joint ones. */
export interface GoalSync {
  householdId: string
  /** The member whose individual savers these are; null for the household's joint ones. */
  ownerMemberId: string | null
  /** Every saver in scope with a target, Maybuys included. */
  targets: GoalTarget[]
  /**
   * The Up account ids of savers in scope Up reported in a form that cannot be
   * read, so their goals are left alone; null when some savers in scope went
   * unread and no goal may be removed.
   */
  unreadExternalIds: string[] | null
  /**
   * The Up account ids in scope with no saver reported: a Maybuy there is over,
   * and any other saver's goal is left alone.
   */
  missingExternalIds: string[]
}

export interface SyncDeps {
  /** Members whose Up token is stored (up_connected_at is not null). */
  listConnectedMembers: () => Promise<ConnectedMember[]>
  /** Reads a member's decrypted Up token, or null when unavailable. */
  tokenFor: (memberId: string) => Promise<string | null>
  /** Lists the token owner's Up accounts. */
  listAccounts: (token: string) => Promise<UpAccount[]>
  /** Lists the token owner's Up savers. */
  listSavers: (token: string) => Promise<UpSaver[]>
  /**
   * Creates, updates, and removes the savings goals Up manages so they match the
   * savers in scope.
   */
  syncGoals: (goals: GoalSync) => Promise<void>
  /** Upserts account rows on conflict (household_id, source, external_id). */
  upsertAccounts: (rows: AccountRow[]) => Promise<void>
  /**
   * Reconciles a member's individually-owned Up accounts against the ids their
   * token returned: deletes the unreferenced ones the token dropped and flags
   * the referenced ones `deleted_from_source_at`. Called only for a member whose
   * token read succeeded.
   */
  reconcileAccounts: (reconcile: AccountReconcile) => Promise<void>
  /**
   * Reconciles one household's joint (`owner_member_id IS NULL`) Up accounts
   * against the union of the ids its members' tokens returned: deletes the
   * unreferenced ones no member reports any more and flags the referenced ones
   * `deleted_from_source_at`. Called once per household, and only when every
   * connected member of that household synced with a readable token this run.
   */
  reconcileJointAccounts: (reconcile: JointAccountReconcile) => Promise<void>
  /** Resolves one household's local ledger rows for the given Up account ids. */
  listSyncedAccounts: (householdId: string, externalIds: string[]) => Promise<LedgerAccount[]>
  /**
   * Records how far a ledger pass has read one account once its rows have
   * landed: sets `ledger_read_through` to `readThrough` and `ledger_caught_up`
   * to `caughtUp`, and clears `ledger_resync_pending` only when the pass is a
   * resync (`resynced`), so one asked for while an ordinary pass runs is kept.
   */
  recordLedgerPass: (
    accountId: string,
    readThrough: string | null,
    resynced: boolean,
    caughtUp: boolean,
  ) => Promise<void>
  /** Lists one Up account's transactions created since `since`, up to `until` when given. */
  listAccountTransactions: (
    token: string,
    accountId: string,
    since: Date,
    until?: Date,
  ) => Promise<UpTransaction[]>
  /** Lists the token owner's gift-category transactions created since `since`. */
  listGiftTransactions: (token: string, since: Date) => Promise<UpTransaction[]>
  /** The Up ids of the stored gift-category rows the query covers. */
  listStoredGiftTransactionIds: (query: StoredGiftQuery) => Promise<string[]>
  /** Reads one Up transaction, or null when Up no longer has it. */
  getTransaction: (token: string, id: string) => Promise<UpTransaction | null>
  /** Upserts one household's rows on their Up ids, never touching `notes`. */
  syncTransactions: (householdId: string, rows: TransactionUpsert[]) => Promise<SyncedTransaction[]>
  /** Deletes a household's Up rows Up no longer has, keeping any a gift purchase links. */
  deleteTransactions: (householdId: string, externalIds: string[]) => Promise<void>
  /**
   * Records the covers read on one of a household's accounts and re-pairs all
   * of the account's covers with its purchases, setting each covered
   * purchase's `covered_from_account_id`.
   */
  recordCovers: (householdId: string, accountId: string, covers: CoverUpsert[]) => Promise<void>
  /** Lists Up's category taxonomy with the token. */
  listCategories: (token: string) => Promise<UpCategory[]>
  /** Upserts the taxonomy into `up_category`. */
  syncCategories: (rows: CategoryUpsert[]) => Promise<void>
  /**
   * Clears a member's Up connection and stamps the failure, so they are
   * prompted to reconnect rather than retried forever. Called only when the
   * token read is rejected with 401/403 — never on a transient failure, so a
   * network blip or an Up outage never costs the member their connection.
   */
  disconnectMember: (memberId: string) => Promise<void>
  /** The ids of the members with an Up webhook stored. */
  listMembersWithWebhook: () => Promise<string[]>
  /** Registers a member's Up webhook with their token; may throw. */
  registerWebhook: (memberId: string, token: string) => Promise<void>
  /**
   * Prompts review of the ledger rows the run newly inserted for one household.
   * Best effort: it logs rather than throws.
   */
  promptReview: (householdId: string, insertedIds: string[]) => Promise<void>
  /**
   * Warns of one household's low spending-account balances. Best effort: it logs
   * rather than throws.
   */
  warnOfLowBalances: (householdId: string) => Promise<void>
}

export interface SyncResult {
  members: number
  accounts: number
  transactions: number
}

/**
 * Narrows the connected members a run should touch to the caller's context. A
 * JWT-invoked call passes its resolved `householdId` and syncs only that
 * household's connected members; the cron path passes null and syncs all. The
 * household filter is defence in depth on top of RLS: the service-role sync
 * bypasses RLS, so scoping the row set is what keeps a member's manual refresh
 * from touching another household's balances.
 */
export function membersToSync(
  members: ConnectedMember[],
  householdId: string | null,
): ConnectedMember[] {
  return householdId === null
    ? members
    : members.filter((member) => member.householdId === householdId)
}

/**
 * The stored name for an account. An individual spending account is typically
 * just named "Spending", which collides between the household's two members, so
 * it is prefixed with the owner's name in possessive form (e.g. "Alex's
 * Spending"). Joint accounts (shared) and savers (already distinctly named) keep
 * Up's `displayName`. The name is recomputed from `displayName` on every sync,
 * so repeated syncs never double-prefix ("Alex's Alex's Spending").
 */
export function accountName(account: UpAccount, member: ConnectedMember, shared: boolean): string {
  const { displayName, accountType } = account.attributes
  return !shared && accountType === 'TRANSACTIONAL'
    ? `${member.name}'s ${displayName}`
    : displayName
}

/**
 * Builds the account upsert rows for one member. An Up account owned jointly is
 * shared across the household (`owner_member_id` null); an individual account is
 * attributed to the member. A joint account seen through both partners' tokens
 * carries the same Up id, so the upsert collapses it to a single row in a
 * household they share; partners in separate households each get a row.
 */
export function buildAccountRows(
  accounts: UpAccount[],
  member: ConnectedMember,
): AccountRow[] {
  return accounts.map((account) => {
    const shared = account.attributes.ownershipType === 'JOINT'
    return {
      ...mapAccount(account),
      name: accountName(account, member, shared),
      household_id: member.householdId,
      owner_member_id: shared ? null : member.memberId,
    }
  })
}

/**
 * The targets among `accounts`, and which of its savers' targets are unknown:
 * `unread` ones are a Maybuy that cannot be read, `missing` ones an account
 * `savers` does not list, which for a Maybuy means it is over. A joint saver read
 * through both partners' tokens yields one target.
 */
export function goalTargets(
  accounts: UpAccount[],
  savers: UpSaver[],
): Pick<GoalSync, 'targets' | 'missingExternalIds'> & { unreadExternalIds: string[] } {
  const accountIds = new Set(
    accounts.filter((account) => account.attributes.accountType === 'SAVER').map(({ id }) => id),
  )
  const read = new Set<string>()
  const unread = new Set<string>()
  const targets = new Map<string, GoalTarget>()
  let unplaced = false
  for (const saver of savers) {
    const accountId = saver.relationships?.account?.data?.id
    if (!accountId) {
      unplaced = true
      continue
    }
    if (!accountIds.has(accountId)) continue
    read.add(accountId)
    if (saver.attributes.saverType !== 'MAYBUY') {
      const target = mapSaverGoal(saver)
      if (target) targets.set(accountId, target)
      continue
    }
    const reading = readMaybuy(saver, accountId)
    if (reading.kind === 'goal') targets.set(accountId, reading.target)
    if (reading.kind === 'unreadable') {
      unread.add(accountId)
      log.warn(`Skipping Maybuy ${saver.id}: ${reading.reason}`)
    }
  }
  const missing = [...accountIds].filter((id) => !read.has(id))
  // A saver naming no account could be any of them.
  return {
    targets: [...targets.values()],
    unreadExternalIds: unplaced ? [...unread, ...missing] : [...unread],
    missingExternalIds: unplaced ? [] : missing,
  }
}

/**
 * Lands `rows` for one household in {@link SYNC_BATCH_SIZE} batches, one row per
 * Up id (the last wins), since a single upsert cannot touch one row twice.
 * Returns how many rows it landed, adding the ids of the ones it newly inserted
 * to `inserted`.
 */
async function landTransactions(
  deps: SyncDeps,
  householdId: string,
  rows: TransactionUpsert[],
  inserted: string[],
): Promise<number> {
  const unique = [...new Map(rows.map((row) => [row.external_id, row])).values()]
  for (let i = 0; i < unique.length; i += SYNC_BATCH_SIZE) {
    const synced = await deps.syncTransactions(householdId, unique.slice(i, i + SYNC_BATCH_SIZE))
    for (const row of synced) if (row.inserted) inserted.push(row.id)
  }
  return unique.length
}

/**
 * The later of `readThrough` and the newest `createdAt` among `transactions`,
 * kept verbatim so an unchanged mark compares equal.
 */
function newestCreatedAt(transactions: UpTransaction[], readThrough: string | null): string | null {
  let newest = readThrough
  for (const { attributes: { createdAt } } of transactions) {
    if (newest === null || Date.parse(createdAt) > Date.parse(newest)) newest = createdAt
  }
  return newest
}

/**
 * Maps Up transactions to ledger rows, skipping automatic transfers and those on
 * an unsynced account.
 */
function mapTransactions(
  transactions: UpTransaction[],
  accounts: ReadonlyMap<string, SyncedAccount>,
): TransactionUpsert[] {
  return transactions
    .map((transaction) => mapTransaction(transaction, accounts))
    .filter((row): row is TransactionUpsert => row !== null)
}

/**
 * Lands every transaction on one member's accounts since each account's own
 * high-water mark ({@link ledgerSince}), returning how many it carried. Each
 * account resumes from its own mark, so an account newly visible to the member
 * is backfilled even when their others are current, and an account with no
 * transactions costs one empty page. An account read for the first time, or with
 * `ledger_resync_pending`, reads from its history start (`startFor`), and never
 * from before Up opened it (`openedAt`, by Up account id).
 *
 * A span longer than {@link HISTORY_WINDOW_DAYS} is read oldest first in windows.
 * Each window's rows land, its covers are recorded and the account's covers
 * re-paired with its purchases, so a purchase that landed after its cover is
 * resolved, and only then does the mark move: to the window's end, or in the
 * last window to the newest transaction read, automatic transfers included. A run
 * that fails part-way re-reads that window next time. The resync flag clears with
 * the first window, whose mark carries the rest. An account counts as caught up
 * once its last window lands. Past `outOfTime`, an account
 * with more than one window left waits for the next run.
 *
 * An account already settled this run (`settled`, a joint account seen through a
 * partner's token) is skipped, and one joins `settled` only once it is read up to
 * the present.
 */
async function syncLedger(
  deps: SyncDeps,
  member: ConnectedMember,
  token: string,
  accounts: ReadonlyMap<string, LedgerAccount>,
  history: {
    startFor: (account: LedgerAccount) => Date
    openedAt: ReadonlyMap<string, string>
    outOfTime: () => boolean
  },
  settled: Set<string>,
  now: Date,
  inserted: string[],
): Promise<number> {
  let landed = 0
  for (const account of accounts.values()) {
    if (settled.has(account.id)) continue
    const opened = history.openedAt.get(account.external_id)
    const start = new Date(
      Math.max(history.startFor(account).getTime(), opened ? Date.parse(opened) : 0),
    )
    let resync = account.ledger_resync_pending
    let mark = account.ledger_read_through
    let caughtUp = account.ledger_caught_up
    let since = resync ? start : ledgerSince(mark, start)
    while (true) {
      const windowEnd = new Date(since.getTime() + HISTORY_WINDOW_DAYS * MILLISECONDS_PER_DAY)
      const until = windowEnd < now ? windowEnd : undefined
      if (until && history.outOfTime()) break

      const transactions = await deps.listAccountTransactions(
        token,
        account.external_id,
        since,
        until,
      )
      const rows = mapTransactions(transactions, accounts)
      landed += await landTransactions(deps, member.householdId, rows, inserted)
      const covers = transactions.map(mapCover).filter((cover): cover is CoverUpsert =>
        cover !== null
      )
      await deps.recordCovers(member.householdId, account.id, covers)

      const readThrough = until ? until.toISOString() : newestCreatedAt(transactions, mark)
      const isLast = until === undefined
      if (resync || readThrough !== mark || isLast !== caughtUp) {
        await deps.recordLedgerPass(account.id, readThrough, resync, isLast)
      }
      if (!until) {
        settled.add(account.id)
        break
      }
      resync = false
      mark = readThrough
      caughtUp = false
      since = until
    }
  }
  return landed
}

/**
 * Rescans one member's gift category over the trailing window and returns how
 * many rows it landed. The window's rows are upserted, which lands a
 * transaction recategorised into gifts after the ledger pass's mark passed it.
 *
 * A stored gift-category row in the window that Up no longer lists in the
 * category was recategorised away, or deleted. Each is re-read from Up: one
 * that still exists is refreshed in place with its new category, so the row and
 * whatever the household attached to it stay; one Up no longer has is deleted,
 * unless a gift purchase links it. The stored rows are confined to the member's
 * own accounts, so the rescan never reaches a co-member's rows.
 */
async function syncGiftWindow(
  deps: SyncDeps,
  member: ConnectedMember,
  token: string,
  accounts: ReadonlyMap<string, SyncedAccount>,
  since: Date,
  inserted: string[],
): Promise<number> {
  const listed = await deps.listGiftTransactions(token, since)
  const listedIds = new Set(listed.map((transaction) => transaction.id))
  const stored = await deps.listStoredGiftTransactionIds({
    accountIds: [...accounts.values()].map((account) => account.id),
    since: since.toISOString(),
  })

  const refreshed: UpTransaction[] = []
  const gone: string[] = []
  for (const id of stored) {
    if (listedIds.has(id)) continue
    const transaction = await deps.getTransaction(token, id)
    if (transaction) refreshed.push(transaction)
    else gone.push(id)
  }

  const landed = await landTransactions(
    deps,
    member.householdId,
    mapTransactions([...listed, ...refreshed], accounts),
    inserted,
  )
  if (gone.length > 0) await deps.deleteTransactions(member.householdId, gone)
  return landed
}

/**
 * Polls each connected member's Up accounts, upserts their balances into the
 * ledger, lands every transaction since each account's high-water mark, then
 * rescans their gift category over the trailing window. Idempotent: a re-run
 * updates existing rows in place (balance, name, type, currency; a
 * transaction's amount, status, category, and Up-side detail) and creates no
 * duplicates. A member without a readable token is skipped rather than failing
 * the whole run, as is one whose token Up itself rejects when listing accounts
 * (revoked, expired): a failure there costs only that member's accounts,
 * reconcile, and transactions, never another member's or household's. A
 * rejection distinguishing itself as the token's own fault (401/403) also
 * disconnects the member, so they are prompted to reconnect rather than
 * retried forever; a transient failure (a 5xx, a network error) leaves the
 * connection alone and is simply retried next run.
 *
 * A saver with a target keeps a savings goal, whose name, target and date follow
 * Up's. A failure to read savers, whatever its status, changes no goal and costs
 * nothing else: the token has already listed accounts, so it is no sign the
 * token was rejected. Joint savers' goals settle once per household, and one is
 * removed only when every connected member's savers were read this run.
 *
 * A joint account surfaces through both partners' tokens under the same Up id;
 * it is processed once per household, on its first sighting there, so its shared
 * ownership stays stable rather than being rewritten by whichever member syncs
 * last. Partners in separate households each sync their household's own copy.
 *
 * Between the two, the account reconcile runs against the ids the member's token
 * just returned: it deletes that member's individually-owned Up accounts the
 * token no longer reports and flags the ones something still references. It is
 * reached only past the token read, so an unreadable token reconciles nothing.
 * A failure in it costs only that member's reconcile.
 *
 * Joint accounts (owned by neither member) surface through every partner's
 * token, so one token dropping one is no proof it was deleted in Up. They are
 * reconciled once per household after the member loop, against the union of the
 * ids the household's members' tokens returned — and only for a household where
 * every connected member in scope synced with a readable token this run, since
 * an absent joint account could otherwise just be hidden by the missing read. A
 * failure in it costs only that household's joint reconcile.
 *
 * A member's ledger pass and gift rescan are settled independently of the
 * balances and of each other: they run after the account upsert, so every
 * account a transaction can name is already in the ledger, and a failure in one
 * costs only that pass for that member.
 *
 * The category taxonomy is refreshed once per run, through the first member
 * whose token lists their accounts; a failure there is logged and the next
 * member's token tries again.
 *
 * A member whose token lists their accounts and who has no webhook stored gets
 * one registered, so real-time ingestion reaches a member connected before
 * registration existed or whose registration at connect failed. It never fails
 * the run: a failure, or a failure to read who has one, is logged and retried
 * next run.
 *
 * Once a household's members are synced, the rows the run newly inserted for
 * it are handed to `promptReview`, which notifies their owner or purchaser,
 * and its spending accounts' balances are checked by `warnOfLowBalances`.
 *
 * Each member's history starts where they chose when connecting; a joint
 * account's at the earliest start among the household's connected members,
 * whichever of their tokens reads it. The gift rescan reaches no further back
 * than the member's start.
 *
 * `householdId` scopes the run to one household's connected members (a caller's
 * manual refresh); null syncs every connected member (the cron path). `clock`
 * reads the time, in milliseconds.
 */
export async function runSync(
  deps: SyncDeps,
  householdId: string | null = null,
  clock: () => number = Date.now,
): Promise<SyncResult> {
  const members = membersToSync(await deps.listConnectedMembers(), householdId)
  const now = new Date(clock())
  const outOfTime = () => clock() - now.getTime() > HISTORY_BUDGET_MS
  const settledAccounts = new Set<string>()
  let accounts = 0
  let transactions = 0
  let categoriesRefreshed = false
  let withWebhook: Set<string> | null = null
  try {
    withWebhook = new Set(await deps.listMembersWithWebhook())
  } catch (error) {
    log.error('Listing members with a webhook failed:', error)
  }

  // Per household in scope: how many connected members it has, how many of them
  // synced with a readable token this run, the Up account ids upserted for it,
  // and the union of the Up account ids their tokens returned — the inputs the
  // joint reconcile is gated on — and the joint accounts and savers behind its
  // joint goals.
  const households = new Map<
    string,
    {
      connected: number
      synced: number
      upserted: Set<string>
      presentExternalIds: Set<string>
      inserted: string[]
      saversRead: number
      jointAccounts: UpAccount[]
      savers: UpSaver[]
    }
  >()
  for (const member of members) {
    const household = households.get(member.householdId) ??
      {
        connected: 0,
        synced: 0,
        upserted: new Set<string>(),
        presentExternalIds: new Set<string>(),
        inserted: [],
        saversRead: 0,
        jointAccounts: [],
        savers: [],
      }
    household.connected += 1
    households.set(member.householdId, household)
  }

  for (const member of members) {
    const token = await deps.tokenFor(member.memberId)
    if (!token) continue

    // A token Up itself now rejects (revoked, expired) throws here. A failure
    // costs only this member's accounts, reconcile, and transactions — the rest
    // of the run, and every other member and household in it, are unaffected.
    let upAccounts: UpAccount[]
    try {
      upAccounts = await deps.listAccounts(token)
    } catch (error) {
      log.error(`Account listing failed for member ${member.memberId}:`, error)
      if (isUpAuthError(error)) {
        try {
          await deps.disconnectMember(member.memberId)
        } catch (disconnectError) {
          log.error(`Disconnecting member ${member.memberId} failed:`, disconnectError)
        }
      }
      continue
    }

    if (!categoriesRefreshed) {
      try {
        await deps.syncCategories((await deps.listCategories(token)).map(mapCategory))
        categoriesRefreshed = true
      } catch (error) {
        log.error(`Category refresh failed for member ${member.memberId}:`, error)
      }
    }

    if (withWebhook && !withWebhook.has(member.memberId)) {
      try {
        await deps.registerWebhook(member.memberId, token)
      } catch (error) {
        log.error(`Webhook registration failed for member ${member.memberId}:`, error)
      }
    }

    const household = households.get(member.householdId)!
    const rows = buildAccountRows(upAccounts, member)
      .filter((row) => !household.upserted.has(row.external_id))
    if (rows.length > 0) {
      for (const row of rows) household.upserted.add(row.external_id)
      await deps.upsertAccounts(rows)
      accounts += rows.length
    }

    const externalIds = upAccounts.map((account) => account.id)

    // The token read succeeded: this member counts towards their household's
    // joint-reconcile guard, and their ids join its union.
    household.synced += 1
    for (const externalId of externalIds) household.presentExternalIds.add(externalId)

    const isJoint = (account: UpAccount) => account.attributes.ownershipType === 'JOINT'
    try {
      const savers = await deps.listSavers(token)
      household.saversRead += 1
      household.savers.push(...savers)
      household.jointAccounts.push(...upAccounts.filter(isJoint))
      await deps.syncGoals({
        householdId: member.householdId,
        ownerMemberId: member.memberId,
        ...goalTargets(upAccounts.filter((account) => !isJoint(account)), savers),
      })
    } catch (error) {
      log.error(`Savers sync failed for member ${member.memberId}:`, error)
    }

    // The token read succeeded, so its ids are authoritative for this member's
    // own Up accounts: drop the ones it no longer reports, flag the referenced
    // ones. A failure here costs only this member's reconcile.
    try {
      await deps.reconcileAccounts({
        memberId: member.memberId,
        householdId: member.householdId,
        presentExternalIds: externalIds,
      })
    } catch (error) {
      log.error(`Account reconcile failed for member ${member.memberId}:`, error)
    }

    let synced: Map<string, LedgerAccount>
    try {
      const rows = await deps.listSyncedAccounts(member.householdId, externalIds)
      synced = new Map(rows.map((account) => [account.external_id, account]))
    } catch (error) {
      log.error(`Resolving synced accounts failed for member ${member.memberId}:`, error)
      continue
    }

    let memberStart = earliestHistoryStart([member.historyStart], now)
    try {
      // Read after the accounts, so a resync a member's reconnection just asked
      // for is always read from their new start.
      const connected = await deps.listConnectedMembers()
      const current = connected.find((m) => m.memberId === member.memberId) ?? member
      memberStart = earliestHistoryStart([current.historyStart], now)
      const jointStart = earliestHistoryStart(
        connected.filter((m) => m.householdId === member.householdId).map((m) => m.historyStart),
        now,
      )
      transactions += await syncLedger(
        deps,
        member,
        token,
        synced,
        {
          startFor: (account) => account.owner_member_id === null ? jointStart : memberStart,
          openedAt: new Map(
            upAccounts.map((account) => [account.id, account.attributes.createdAt]),
          ),
          outOfTime,
        },
        settledAccounts,
        now,
        household.inserted,
      )
    } catch (error) {
      log.error(`Transaction sync failed for member ${member.memberId}:`, error)
    }

    try {
      transactions += await syncGiftWindow(
        deps,
        member,
        token,
        synced,
        new Date(Math.max(giftWindowStart(now).getTime(), memberStart.getTime())),
        household.inserted,
      )
    } catch (error) {
      log.error(`Gift transaction rescan failed for member ${member.memberId}:`, error)
    }
  }

  for (const [householdId, household] of households) {
    if (household.saversRead === 0) continue
    const goals = goalTargets(household.jointAccounts, household.savers)
    try {
      await deps.syncGoals({
        householdId,
        ownerMemberId: null,
        ...goals,
        unreadExternalIds: household.saversRead === household.connected
          ? goals.unreadExternalIds
          : null,
      })
    } catch (error) {
      log.error(`Joint savers sync failed for household ${householdId}:`, error)
    }
  }

  // Every connected member of a household synced this run, so the union of their
  // tokens' ids is authoritative for that household's joint Up accounts: drop
  // the ones no member reports any more, flag the referenced ones. A household
  // with a gap is left until a run that covers all of it. A failure here costs
  // only that household's joint reconcile.
  for (const [householdId, household] of households) {
    if (household.synced !== household.connected) continue
    try {
      await deps.reconcileJointAccounts({
        householdId,
        presentExternalIds: [...household.presentExternalIds],
      })
    } catch (error) {
      log.error(`Joint account reconcile failed for household ${householdId}:`, error)
    }
  }

  for (const [householdId, household] of households) {
    await deps.promptReview(householdId, household.inserted)
    await deps.warnOfLowBalances(householdId)
  }

  return { members: members.length, accounts, transactions }
}
