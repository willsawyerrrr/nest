import { assert, assertEquals } from '@std/assert'
import {
  accountName,
  type AccountReconcile,
  type AccountRow,
  buildAccountRows,
  type ConnectedMember,
  GIFT_WINDOW_DAYS,
  giftWindowStart,
  type GoalSync,
  goalTargets,
  HISTORY_BUDGET_MS,
  HISTORY_WINDOW_DAYS,
  type JointAccountReconcile,
  ledgerSince,
  membersToSync,
  runSync,
  type StoredGiftQuery,
  SYNC_BATCH_SIZE,
  type SyncDeps,
  UP_GIFT_CATEGORY,
} from './sync.ts'
import type { TransactionUpsert } from './map.ts'
import { UpApiError } from '../_shared/up.ts'
import { defaultHistoryStart } from '../_shared/upHistory.ts'
import type { UpAccount, UpSaver, UpTransaction } from '../_shared/up.ts'

/** When a test's Up account was opened: recently, so its whole history is one window. */
const OPENED_AT = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()

function account(overrides: Partial<UpAccount['attributes']> = {}, id = 'acc-1'): UpAccount {
  return {
    id,
    attributes: {
      displayName: 'Spending',
      accountType: 'TRANSACTIONAL',
      ownershipType: 'INDIVIDUAL',
      balance: { currencyCode: 'AUD', value: '12.34', valueInBaseUnits: 1234 },
      createdAt: OPENED_AT,
      ...overrides,
    },
  }
}

const member: ConnectedMember = {
  memberId: 'm-1',
  householdId: 'h-1',
  name: 'Alex',
  historyStart: null,
}

Deno.test('buildAccountRows attributes an individual account to the member', () => {
  assertEquals(buildAccountRows([account()], member), [
    {
      external_id: 'acc-1',
      name: "Alex's Spending",
      type: 'transaction',
      balance_cents: 1234,
      currency: 'AUD',
      source: 'up',
      household_id: 'h-1',
      owner_member_id: 'm-1',
    },
  ])
})

Deno.test('buildAccountRows leaves a joint account unowned', () => {
  const [row] = buildAccountRows([account({ ownershipType: 'JOINT' })], member)
  assertEquals(row.owner_member_id, null)
  assertEquals(row.household_id, 'h-1')
})

Deno.test('accountName prefixes an individual spending account with the owner name', () => {
  assertEquals(accountName(account(), member, false), "Alex's Spending")
})

Deno.test('accountName is idempotent: recomputed from Up it never double-prefixes', () => {
  // Up always returns the raw "Spending"; recomputing each sync keeps the name
  // stable rather than compounding to "Alex's Alex's Spending".
  assertEquals(accountName(account(), member, false), "Alex's Spending")
  assertEquals(accountName(account(), member, false), "Alex's Spending")
})

Deno.test('accountName leaves a joint (shared) spending account unprefixed', () => {
  const joint = account({ ownershipType: 'JOINT', displayName: '2Up' })
  assertEquals(accountName(joint, member, true), '2Up')
})

Deno.test('accountName leaves a saver unprefixed', () => {
  const saver = account({ accountType: 'SAVER', displayName: '🏖 Holiday' })
  assertEquals(accountName(saver, member, false), '🏖 Holiday')
})

const otherMember: ConnectedMember = {
  memberId: 'm-2',
  householdId: 'h-2',
  name: 'Sam',
  historyStart: null,
}

Deno.test('membersToSync passes every member through for the cron path (null)', () => {
  assertEquals(membersToSync([member, otherMember], null), [member, otherMember])
})

Deno.test('membersToSync keeps only the caller household for a scoped call', () => {
  assertEquals(membersToSync([member, otherMember], 'h-1'), [member])
})

Deno.test('membersToSync is empty when the caller household has no connected members', () => {
  assertEquals(membersToSync([member, otherMember], 'h-3'), [])
})

/** An Up transaction on `accountId`, in the gift category unless told otherwise. */
function transaction(
  id = 'tx-1',
  accountId = 'acc-1',
  category: string | null = UP_GIFT_CATEGORY,
): UpTransaction {
  return {
    id,
    attributes: {
      status: 'SETTLED',
      description: 'Gift shop',
      message: null,
      isCategorizable: true,
      amount: { currencyCode: 'AUD', value: '-40.00', valueInBaseUnits: -40_00 },
      createdAt: '2026-06-01T08:00:00+10:00',
      settledAt: '2026-06-01T09:00:00+10:00',
      transactionType: 'Purchase',
      deepLinkURL: `up://transaction/${id}`,
      note: null,
      performingCustomer: null,
    },
    relationships: {
      account: { data: { id: accountId } },
      category: { data: category === null ? null : { id: category } },
      parentCategory: { data: null },
      transferAccount: { data: null },
    },
  }
}

/** Default happy-path deps, overridable per test. */
function deps(overrides: Partial<SyncDeps> = {}): SyncDeps {
  return {
    listConnectedMembers: () => Promise.resolve([member]),
    tokenFor: () => Promise.resolve('tok'),
    listAccounts: () => Promise.resolve([account()]),
    listSavers: () => Promise.resolve([]),
    syncGoals: () => Promise.resolve(),
    upsertAccounts: () => Promise.resolve(),
    reconcileAccounts: () => Promise.resolve(),
    reconcileJointAccounts: () => Promise.resolve(),
    // Every Up account resolves to a local row named after it.
    listSyncedAccounts: (householdId, externalIds) =>
      Promise.resolve(externalIds.map((externalId) => ({
        external_id: externalId,
        id: `local-${externalId}`,
        household_id: householdId,
        owner_member_id: 'm-1',
        ledger_resync_pending: false,
        ledger_read_through: null,
        ledger_caught_up: true,
      }))),
    recordLedgerPass: () => Promise.resolve(),
    listAccountTransactions: () => Promise.resolve([]),
    listGiftTransactions: () => Promise.resolve([]),
    listStoredGiftTransactionIds: () => Promise.resolve([]),
    getTransaction: () => Promise.resolve(null),
    syncTransactions: () => Promise.resolve([]),
    deleteTransactions: () => Promise.resolve(),
    recordCovers: () => Promise.resolve(),
    listCategories: () => Promise.resolve([]),
    syncCategories: () => Promise.resolve(),
    disconnectMember: () => Promise.resolve(),
    listMembersWithWebhook: () => Promise.resolve(['m-1', 'm-2']),
    registerWebhook: () => Promise.resolve(),
    promptReview: () => Promise.resolve(),
    warnOfLowBalances: () => Promise.resolve(),
    ...overrides,
  }
}

/** One `sync_up_transactions` call. */
interface SyncCall {
  householdId: string
  rows: TransactionUpsert[]
}

/** Records every `sync_up_transactions` call a run makes. */
function recordSyncs(calls: SyncCall[]): Partial<SyncDeps> {
  return {
    syncTransactions: (householdId, rows) => {
      calls.push({ householdId, rows })
      return Promise.resolve(rows.map((row) => ({ id: `id-${row.external_id}`, inserted: true })))
    },
  }
}

/** The Up ids a run landed, across every call, in order. */
function landedIds(calls: SyncCall[]): string[] {
  return calls.flatMap((call) => call.rows.map((row) => row.external_id))
}

/** Records every account reconcile a run runs. */
function recordReconciles(reconciles: AccountReconcile[]): Partial<SyncDeps> {
  return {
    reconcileAccounts: (reconcile) => {
      reconciles.push(reconcile)
      return Promise.resolve()
    },
  }
}

/** Records every joint-account reconcile a run runs. */
function recordJointReconciles(reconciles: JointAccountReconcile[]): Partial<SyncDeps> {
  return {
    reconcileJointAccounts: (reconcile) => {
      reconciles.push(reconcile)
      return Promise.resolve()
    },
  }
}

Deno.test("runSync upserts every connected member's accounts and counts them", async () => {
  const upserted: AccountRow[][] = []
  const result = await runSync(
    deps({
      listConnectedMembers: () => Promise.resolve([member, otherMember]),
      tokenFor: (id) => Promise.resolve(`tok-${id}`),
      listAccounts: (token) =>
        Promise.resolve([account({}, `${token}-a`), account({}, `${token}-b`)]),
      upsertAccounts: (rows) => {
        upserted.push(rows)
        return Promise.resolve()
      },
    }),
  )

  assertEquals(result, { members: 2, accounts: 4, transactions: 0 })
  assertEquals(upserted.length, 2)
  assertEquals(upserted[0].map((r) => r.external_id), ['tok-m-1-a', 'tok-m-1-b'])
})

Deno.test('runSync dedups a joint account seen through both partners', async () => {
  const sam: ConnectedMember = {
    memberId: 'm-2',
    householdId: 'h-1',
    name: 'Sam',
    historyStart: null,
  }
  const joint = account({ ownershipType: 'JOINT', displayName: '2Up' }, 'joint-1')
  const upserted: AccountRow[][] = []
  const result = await runSync(
    deps({
      listConnectedMembers: () => Promise.resolve([member, sam]),
      tokenFor: (id) => Promise.resolve(`tok-${id}`),
      // Both partners' tokens surface the same joint account plus their own.
      listAccounts: (token) => Promise.resolve([joint, account({}, `${token}-own`)]),
      upsertAccounts: (rows) => {
        upserted.push(rows)
        return Promise.resolve()
      },
    }),
  )

  const jointRows = upserted.flat().filter((r) => r.external_id === 'joint-1')
  assertEquals(jointRows.length, 1)
  assertEquals(jointRows[0].owner_member_id, null)
  // joint (once) + each partner's individual account.
  assertEquals(result, { members: 2, accounts: 3, transactions: 0 })
})

Deno.test("runSync gives each partner's household its own copy of a joint account", async () => {
  const joint = account({ ownershipType: 'JOINT', displayName: '2Up' }, 'joint-1')
  const upserted: AccountRow[][] = []
  const calls: SyncCall[] = []
  const passes: string[] = []
  const result = await runSync(deps({
    listConnectedMembers: () => Promise.resolve([member, otherMember]),
    listAccounts: () => Promise.resolve([joint]),
    upsertAccounts: (rows) => {
      upserted.push(rows)
      return Promise.resolve()
    },
    listSyncedAccounts: (householdId, externalIds) =>
      Promise.resolve(externalIds.map((externalId) => ({
        external_id: externalId,
        id: `${householdId}-${externalId}`,
        household_id: householdId,
        owner_member_id: null,
        ledger_resync_pending: false,
        ledger_read_through: null,
        ledger_caught_up: true,
      }))),
    listAccountTransactions: () => Promise.resolve([transaction('tx-1', 'joint-1', 'groceries')]),
    recordLedgerPass: (accountId) => {
      passes.push(accountId)
      return Promise.resolve()
    },
    ...recordSyncs(calls),
  }))

  assertEquals(
    upserted.flat().map((row) => [row.household_id, row.external_id, row.owner_member_id]),
    [['h-1', 'joint-1', null], ['h-2', 'joint-1', null]],
  )
  assertEquals(
    calls.map((call) => [call.householdId, call.rows.map((row) => row.account_id)]),
    [['h-1', ['h-1-joint-1']], ['h-2', ['h-2-joint-1']]],
  )
  assertEquals(passes, ['h-1-joint-1', 'h-2-joint-1'])
  assertEquals(result, { members: 2, accounts: 2, transactions: 2 })
})

Deno.test('runSync scoped to a household syncs only that household', async () => {
  const upserted: AccountRow[][] = []
  const result = await runSync(
    deps({
      listConnectedMembers: () => Promise.resolve([member, otherMember]),
      tokenFor: (id) => Promise.resolve(`tok-${id}`),
      listAccounts: (token) => Promise.resolve([account({}, `${token}-a`)]),
      upsertAccounts: (rows) => {
        upserted.push(rows)
        return Promise.resolve()
      },
    }),
    'h-1',
  )

  assertEquals(result, { members: 1, accounts: 1, transactions: 0 })
  assertEquals(upserted.length, 1)
  assertEquals(upserted[0].map((r) => r.external_id), ['tok-m-1-a'])
})

Deno.test('runSync skips a member whose token is unreadable', async () => {
  let upserts = 0
  const result = await runSync(
    deps({
      tokenFor: () => Promise.resolve(null),
      upsertAccounts: () => {
        upserts++
        return Promise.resolve()
      },
    }),
  )

  assertEquals(result, { members: 1, accounts: 0, transactions: 0 })
  assertEquals(upserts, 0)
})

Deno.test("runSync keeps going when one member's account listing fails", async () => {
  const sam: ConnectedMember = {
    memberId: 'm-2',
    householdId: 'h-1',
    name: 'Sam',
    historyStart: null,
  }
  const reconciles: AccountReconcile[] = []
  const result = await runSync(deps({
    listConnectedMembers: () => Promise.resolve([member, sam]),
    tokenFor: (id) => Promise.resolve(`tok-${id}`),
    listAccounts: (token) =>
      token === 'tok-m-1'
        ? Promise.reject(new Error('Up API 401'))
        : Promise.resolve([account({}, `${token}-own`)]),
    ...recordReconciles(reconciles),
  }))

  // Alex's accounts, reconcile, and gift window are all lost; Sam's stand.
  assertEquals(result, { members: 2, accounts: 1, transactions: 0 })
  assertEquals(reconciles, [
    { memberId: 'm-2', householdId: 'h-1', presentExternalIds: ['tok-m-2-own'] },
  ])
})

Deno.test('runSync disconnects a member whose token is rejected with 401', async () => {
  const disconnected: string[] = []
  await runSync(deps({
    listAccounts: () => Promise.reject(new UpApiError(401, '/accounts', 'unauthorized')),
    disconnectMember: (memberId) => {
      disconnected.push(memberId)
      return Promise.resolve()
    },
  }))

  assertEquals(disconnected, ['m-1'])
})

Deno.test('runSync disconnects a member whose token is rejected with 403', async () => {
  const disconnected: string[] = []
  await runSync(deps({
    listAccounts: () => Promise.reject(new UpApiError(403, '/accounts', 'forbidden')),
    disconnectMember: (memberId) => {
      disconnected.push(memberId)
      return Promise.resolve()
    },
  }))

  assertEquals(disconnected, ['m-1'])
})

Deno.test('runSync does not disconnect a member on a transient (5xx) failure', async () => {
  const disconnected: string[] = []
  await runSync(deps({
    listAccounts: () => Promise.reject(new UpApiError(503, '/accounts', 'unavailable')),
    disconnectMember: (memberId) => {
      disconnected.push(memberId)
      return Promise.resolve()
    },
  }))

  assertEquals(disconnected, [])
})

Deno.test('runSync does not disconnect a member on a plain (non-Up-API) error', async () => {
  const disconnected: string[] = []
  await runSync(deps({
    listAccounts: () => Promise.reject(new Error('network down')),
    disconnectMember: (memberId) => {
      disconnected.push(memberId)
      return Promise.resolve()
    },
  }))

  assertEquals(disconnected, [])
})

Deno.test("runSync keeps going when a member's disconnectMember call itself fails", async () => {
  const result = await runSync(deps({
    listAccounts: () => Promise.reject(new UpApiError(401, '/accounts', 'unauthorized')),
    disconnectMember: () => Promise.reject(new Error('rpc down')),
  }))

  assertEquals(result, { members: 1, accounts: 0, transactions: 0 })
})

Deno.test('runSync does not upsert when a member has no accounts', async () => {
  let upserts = 0
  const result = await runSync(
    deps({
      listAccounts: () => Promise.resolve([]),
      upsertAccounts: () => {
        upserts++
        return Promise.resolve()
      },
    }),
  )

  assertEquals(result, { members: 1, accounts: 0, transactions: 0 })
  assertEquals(upserts, 0)
})

Deno.test('giftWindowStart is a fixed span back from now, not a moving cursor', () => {
  assertEquals(GIFT_WINDOW_DAYS, 365)
  assertEquals(UP_GIFT_CATEGORY, 'gifts-and-charity')
  assertEquals(
    giftWindowStart(new Date('2026-07-01T00:00:00Z')).toISOString(),
    '2025-07-01T00:00:00.000Z',
  )
})

Deno.test('ledgerSince starts an unread account at its start, else overlaps a day', () => {
  const start = new Date('2025-06-30T14:00:00Z')
  assertEquals(ledgerSince(null, start), start)
  assertEquals(
    ledgerSince('2026-11-19T12:00:00+00:00', start).toISOString(),
    '2026-11-18T12:00:00.000Z',
  )
})

Deno.test('ledgerSince never overlaps past the start, nor skips a gap behind it', () => {
  const start = new Date('2026-11-19T09:00:00Z')
  // Read an hour past the start: the overlap stops at the start.
  assertEquals(ledgerSince('2026-11-19T10:00:00Z', start), start)
  // Read up to before a later start: the gap between them is still read.
  assertEquals(ledgerSince('2026-10-01T00:00:00Z', start).toISOString(), '2026-10-01T00:00:00.000Z')
})

Deno.test('runSync lands each account from its own high-water mark', async () => {
  const calls: SyncCall[] = []
  const polled: { accountId: string; since: string }[] = []
  const result = await runSync(
    deps({
      listAccounts: () =>
        Promise.resolve([
          account({ createdAt: '2026-10-01T00:00:00Z' }, 'acc-1'),
          account({ createdAt: '2026-10-01T00:00:00Z' }, 'acc-2'),
        ]),
      listSyncedAccounts: (householdId, externalIds) =>
        Promise.resolve(externalIds.map((externalId) => ({
          external_id: externalId,
          id: `local-${externalId}`,
          household_id: householdId,
          owner_member_id: 'm-1',
          ledger_resync_pending: false,
          ledger_read_through: externalId === 'acc-1' ? '2026-11-19T12:00:00Z' : null,
          ledger_caught_up: true,
        }))),
      listAccountTransactions: (_token, accountId, since) => {
        polled.push({ accountId, since: since.toISOString() })
        return Promise.resolve([transaction(`tx-${accountId}`, accountId, 'groceries')])
      },
      ...recordSyncs(calls),
    }),
    null,
    () => NOW,
  )

  assertEquals(polled[0], { accountId: 'acc-1', since: '2026-11-18T12:00:00.000Z' })
  assertEquals(polled[1].accountId, 'acc-2')
  assertEquals(polled[1].since, '2026-10-01T00:00:00.000Z')
  assertEquals(landedIds(calls), ['tx-acc-1', 'tx-acc-2'])
  assertEquals(calls.map((call) => call.householdId), ['h-1', 'h-1'])
  assertEquals(result.transactions, 2)
})

Deno.test('runSync re-reads an account pending a resync from its history start', async () => {
  const polled: { accountId: string; since: string }[] = []
  const cleared: string[] = []
  await runSync(
    deps({
      listAccounts: () =>
        Promise.resolve([
          account({ createdAt: '2026-10-01T00:00:00Z' }, 'acc-1'),
          account({ createdAt: '2026-10-01T00:00:00Z' }, 'acc-2'),
        ]),
      listSyncedAccounts: (householdId, externalIds) =>
        Promise.resolve(externalIds.map((externalId) => ({
          external_id: externalId,
          id: `local-${externalId}`,
          household_id: householdId,
          owner_member_id: 'm-1',
          ledger_resync_pending: externalId === 'acc-1',
          ledger_read_through: '2026-11-19T12:00:00Z',
          ledger_caught_up: true,
        }))),
      listAccountTransactions: (_token, accountId, since) => {
        polled.push({ accountId, since: since.toISOString() })
        return Promise.resolve([])
      },
      recordLedgerPass: (accountId) => {
        cleared.push(accountId)
        return Promise.resolve()
      },
    }),
    null,
    () => NOW,
  )

  assertEquals(polled, [
    { accountId: 'acc-1', since: '2026-10-01T00:00:00.000Z' },
    { accountId: 'acc-2', since: '2026-11-18T12:00:00.000Z' },
  ])
  assertEquals(cleared, ['local-acc-1'])
})

Deno.test('runSync keeps a resync pending when its rows fail to land', async () => {
  const cleared: string[] = []
  await runSync(deps({
    listSyncedAccounts: (householdId, externalIds) =>
      Promise.resolve(externalIds.map((externalId) => ({
        external_id: externalId,
        id: `local-${externalId}`,
        household_id: householdId,
        owner_member_id: 'm-1',
        ledger_resync_pending: true,
        ledger_read_through: null,
        ledger_caught_up: true,
      }))),
    listAccountTransactions: () => Promise.resolve([transaction('tx-1', 'acc-1', 'groceries')]),
    syncTransactions: () => Promise.reject(new Error('db down')),
    recordLedgerPass: (accountId) => {
      cleared.push(accountId)
      return Promise.resolve()
    },
  }))

  assertEquals(cleared, [])
})

Deno.test('runSync advances the mark past automatic transfers it does not land', async () => {
  const calls: SyncCall[] = []
  const recorded: { accountId: string; readThrough: string | null }[] = []
  const base = transaction('tx-round-up', 'acc-1', null)
  const roundUp: UpTransaction = {
    ...base,
    attributes: {
      ...base.attributes,
      transactionType: 'Round Up',
      createdAt: '2026-06-02T08:00:00+10:00',
    },
  }
  await runSync(deps({
    listAccountTransactions: () =>
      Promise.resolve([transaction('tx-1', 'acc-1', 'groceries'), roundUp]),
    recordLedgerPass: (accountId, readThrough) => {
      recorded.push({ accountId, readThrough })
      return Promise.resolve()
    },
    ...recordSyncs(calls),
  }))

  assertEquals(landedIds(calls), ['tx-1'])
  assertEquals(recorded, [{ accountId: 'local-acc-1', readThrough: '2026-06-02T08:00:00+10:00' }])
})

Deno.test("runSync records each account's covers once its rows have landed", async () => {
  const order: string[] = []
  const covers: { householdId: string; accountId: string; ids: string[] }[] = []
  const base = transaction('tx-cover', 'acc-1', null)
  const cover: UpTransaction = {
    ...base,
    attributes: {
      ...base.attributes,
      description: 'Cover from Holidays',
      transactionType: 'Transfer',
      amount: { currencyCode: 'AUD', value: '40.00', valueInBaseUnits: 40_00 },
    },
    relationships: { ...base.relationships, transferAccount: { data: { id: 'saver-1' } } },
  }
  await runSync(deps({
    listAccounts: () => Promise.resolve([account(), account({}, 'acc-2')]),
    listAccountTransactions: (_token, accountId) =>
      Promise.resolve(accountId === 'acc-1' ? [transaction('tx-1', 'acc-1', 'travel'), cover] : []),
    syncTransactions: (_householdId, rows) => {
      order.push(`land ${rows.map((row) => row.external_id).join()}`)
      return Promise.resolve([])
    },
    recordCovers: (householdId, accountId, read) => {
      order.push(`covers ${accountId}`)
      covers.push({ householdId, accountId, ids: read.map((c) => c.external_id) })
      return Promise.resolve()
    },
  }))

  assertEquals(order, ['land tx-1', 'covers local-acc-1', 'covers local-acc-2'])
  assertEquals(covers, [
    { householdId: 'h-1', accountId: 'local-acc-1', ids: ['tx-cover'] },
    { householdId: 'h-1', accountId: 'local-acc-2', ids: [] },
  ])
})

Deno.test('runSync leaves an unchanged mark unwritten', async () => {
  const recorded: string[] = []
  await runSync(
    deps({
      listSyncedAccounts: (householdId, externalIds) =>
        Promise.resolve(externalIds.map((externalId) => ({
          external_id: externalId,
          id: `local-${externalId}`,
          household_id: householdId,
          owner_member_id: 'm-1',
          ledger_resync_pending: false,
          ledger_read_through: '2026-06-01T22:00:00+00:00',
          ledger_caught_up: true,
        }))),
      listAccountTransactions: () => Promise.resolve([transaction('tx-1', 'acc-1', 'groceries')]),
      recordLedgerPass: (accountId) => {
        recorded.push(accountId)
        return Promise.resolve()
      },
    }),
    null,
    () => Date.parse('2026-06-02T00:00:00Z'),
  )

  assertEquals(recorded, [])
})

Deno.test('runSync lands a joint account once, through the first token that sees it', async () => {
  const sam: ConnectedMember = {
    memberId: 'm-2',
    householdId: 'h-1',
    name: 'Sam',
    historyStart: null,
  }
  const joint = account({ ownershipType: 'JOINT', displayName: '2Up' }, 'joint-1')
  const polled: string[] = []
  await runSync(deps({
    listConnectedMembers: () => Promise.resolve([member, sam]),
    tokenFor: (id) => Promise.resolve(`tok-${id}`),
    listAccounts: (token) => Promise.resolve([joint, account({}, `${token}-own`)]),
    listAccountTransactions: (token, accountId) => {
      polled.push(`${token}:${accountId}`)
      return Promise.resolve([])
    },
  }))

  assertEquals(polled, ['tok-m-1:joint-1', 'tok-m-1:tok-m-1-own', 'tok-m-2:tok-m-2-own'])
})

Deno.test('runSync lands a backfill in batches', async () => {
  const calls: SyncCall[] = []
  const many = Array.from({ length: SYNC_BATCH_SIZE + 1 }, (_, i) => transaction(`tx-${i}`))
  await runSync(deps({
    listAccountTransactions: () => Promise.resolve(many),
    ...recordSyncs(calls),
  }))

  assertEquals(calls.map((call) => call.rows.length), [SYNC_BATCH_SIZE, 1])
})

Deno.test('runSync leaves the mark where it was when a batch fails to land', async () => {
  const recorded: string[] = []
  await runSync(deps({
    listAccountTransactions: () => Promise.resolve([transaction('tx-1', 'acc-1', 'groceries')]),
    syncTransactions: () => Promise.reject(new Error('db down')),
    recordLedgerPass: (accountId) => {
      recorded.push(accountId)
      return Promise.resolve()
    },
  }))

  assertEquals(recorded, [])
})

Deno.test('runSync skips a transaction on an account the pass did not sync', async () => {
  const calls: SyncCall[] = []
  const result = await runSync(deps({
    listSyncedAccounts: () =>
      Promise.resolve([{
        external_id: 'acc-1',
        id: 'local-acc-1',
        household_id: 'h-1',
        owner_member_id: 'm-1',
        ledger_resync_pending: false,
        ledger_read_through: null,
        ledger_caught_up: true,
      }]),
    listAccountTransactions: () =>
      Promise.resolve([transaction('tx-1'), transaction('tx-2', 'acc-unsynced')]),
    ...recordSyncs(calls),
  }))

  assertEquals(landedIds(calls), ['tx-1'])
  assertEquals(result.transactions, 1)
})

Deno.test('runSync still rescans gifts when the ledger pass fails', async () => {
  const calls: SyncCall[] = []
  await runSync(deps({
    listAccountTransactions: () => Promise.reject(new Error('Up API 500')),
    listGiftTransactions: () => Promise.resolve([transaction('tx-gift')]),
    ...recordSyncs(calls),
  }))

  assertEquals(landedIds(calls), ['tx-gift'])
})

Deno.test('runSync rescans the gift category from the trailing window start', async () => {
  let polledSince: Date | undefined
  let query: StoredGiftQuery | undefined
  await runSync(deps({
    listGiftTransactions: (_token, since) => {
      polledSince = since
      return Promise.resolve([])
    },
    listStoredGiftTransactionIds: (q) => {
      query = q
      return Promise.resolve([])
    },
  }))

  // Both the Up filter and the stored rows' floor are the one window start.
  assertEquals(polledSince?.toISOString(), query?.since)
  assertEquals(query?.accountIds, ['local-acc-1'])
  const drift = Math.abs(polledSince!.getTime() - giftWindowStart().getTime())
  assertEquals(drift < 1000, true)
})

Deno.test('runSync refreshes a stored gift row Up recategorised away, in place', async () => {
  const calls: SyncCall[] = []
  const fetched: string[] = []
  let deleted: string[] | undefined
  await runSync(deps({
    listGiftTransactions: () => Promise.resolve([transaction('tx-still-gift')]),
    listStoredGiftTransactionIds: () => Promise.resolve(['tx-still-gift', 'tx-moved']),
    getTransaction: (_token, id) => {
      fetched.push(id)
      return Promise.resolve(transaction(id, 'acc-1', 'clothing-and-accessories'))
    },
    deleteTransactions: (_householdId, ids) => {
      deleted = ids
      return Promise.resolve()
    },
    ...recordSyncs(calls),
  }))

  // Only the row Up stopped listing is re-read, and it lands with its new
  // category rather than being deleted.
  assertEquals(fetched, ['tx-moved'])
  const moved = calls.flatMap((call) => call.rows).find((row) => row.external_id === 'tx-moved')
  assertEquals(moved?.external_category, 'clothing-and-accessories')
  assertEquals(deleted, undefined)
})

Deno.test('runSync deletes a stored gift row Up no longer has', async () => {
  const deletions: { householdId: string; ids: string[] }[] = []
  await runSync(deps({
    listStoredGiftTransactionIds: () => Promise.resolve(['tx-dropped']),
    getTransaction: () => Promise.resolve(null),
    deleteTransactions: (householdId, ids) => {
      deletions.push({ householdId, ids })
      return Promise.resolve()
    },
  }))

  assertEquals(deletions, [{ householdId: 'h-1', ids: ['tx-dropped'] }])
})

Deno.test('runSync lands a transaction once when both passes return it', async () => {
  const calls: SyncCall[] = []
  await runSync(deps({
    listAccountTransactions: () => Promise.resolve([transaction('tx-1')]),
    listGiftTransactions: () => Promise.resolve([transaction('tx-1')]),
    ...recordSyncs(calls),
  }))

  // Once per pass; within a single call each Up id appears only once.
  for (const call of calls) {
    assertEquals(new Set(call.rows.map((row) => row.external_id)).size, call.rows.length)
  }
})

Deno.test('runSync syncs no transactions for a member whose token is unreadable', async () => {
  const calls: SyncCall[] = []
  await runSync(deps({ tokenFor: () => Promise.resolve(null), ...recordSyncs(calls) }))
  assertEquals(calls.length, 0)
})

Deno.test("runSync keeps going when one member's transaction passes fail", async () => {
  const sam: ConnectedMember = {
    memberId: 'm-2',
    householdId: 'h-1',
    name: 'Sam',
    historyStart: null,
  }
  const calls: SyncCall[] = []
  const result = await runSync(deps({
    listConnectedMembers: () => Promise.resolve([member, sam]),
    tokenFor: (id) => Promise.resolve(`tok-${id}`),
    listAccounts: (token) => Promise.resolve([account({}, `${token}-own`)]),
    listAccountTransactions: (token, accountId) =>
      token === 'tok-m-1'
        ? Promise.reject(new UpApiError(429, '/accounts', ''))
        : Promise.resolve([transaction('tx-1', accountId)]),
    listGiftTransactions: (token) =>
      token === 'tok-m-1' ? Promise.reject(new Error('Up API 429')) : Promise.resolve([]),
    ...recordSyncs(calls),
  }))

  // Alex's transactions are lost; Sam's land and both members' balances stand.
  assertEquals(result, { members: 2, accounts: 2, transactions: 1 })
  assertEquals(landedIds(calls), ['tx-1'])
})

Deno.test('runSync reconciles each synced member against the ids their token returned', async () => {
  const sam: ConnectedMember = {
    memberId: 'm-2',
    householdId: 'h-1',
    name: 'Sam',
    historyStart: null,
  }
  const joint = account({ ownershipType: 'JOINT', displayName: '2Up' }, 'joint-1')
  const reconciles: AccountReconcile[] = []
  await runSync(deps({
    listConnectedMembers: () => Promise.resolve([member, sam]),
    tokenFor: (id) => Promise.resolve(`tok-${id}`),
    listAccounts: (token) => Promise.resolve([joint, account({}, `${token}-own`)]),
    ...recordReconciles(reconciles),
  }))

  // One reconcile per member, each carrying that member's own household and the
  // full id set their token returned — the joint id included, though the RPC
  // scopes itself to individually-owned rows.
  assertEquals(reconciles, [
    { memberId: 'm-1', householdId: 'h-1', presentExternalIds: ['joint-1', 'tok-m-1-own'] },
    { memberId: 'm-2', householdId: 'h-1', presentExternalIds: ['joint-1', 'tok-m-2-own'] },
  ])
})

Deno.test('runSync reconciles a member with no Up accounts against an empty set', async () => {
  const reconciles: AccountReconcile[] = []
  await runSync(deps({
    listAccounts: () => Promise.resolve([]),
    ...recordReconciles(reconciles),
  }))

  assertEquals(reconciles, [
    { memberId: 'm-1', householdId: 'h-1', presentExternalIds: [] },
  ])
})

Deno.test('runSync does not reconcile a member whose token is unreadable', async () => {
  const reconciles: AccountReconcile[] = []
  await runSync(deps({ tokenFor: () => Promise.resolve(null), ...recordReconciles(reconciles) }))
  assertEquals(reconciles.length, 0)
})

Deno.test("runSync keeps going when one member's reconcile fails", async () => {
  const sam: ConnectedMember = {
    memberId: 'm-2',
    householdId: 'h-1',
    name: 'Sam',
    historyStart: null,
  }
  const calls: SyncCall[] = []
  const result = await runSync(deps({
    listConnectedMembers: () => Promise.resolve([member, sam]),
    tokenFor: (id) => Promise.resolve(`tok-${id}`),
    listAccounts: (token) => Promise.resolve([account({}, `${token}-own`)]),
    reconcileAccounts: (reconcile) =>
      reconcile.memberId === 'm-1'
        ? Promise.reject(new Error('reconcile RPC 500'))
        : Promise.resolve(),
    listAccountTransactions: (_token, accountId) =>
      Promise.resolve([transaction(`tx-${accountId}`, accountId)]),
    ...recordSyncs(calls),
  }))

  // Both members' balances and transactions still land.
  assertEquals(result, { members: 2, accounts: 2, transactions: 2 })
  assertEquals(landedIds(calls), ['tx-tok-m-1-own', 'tx-tok-m-2-own'])
})

Deno.test("runSync reconciles a household's joint accounts against the union of its members' ids", async () => {
  const sam: ConnectedMember = {
    memberId: 'm-2',
    householdId: 'h-1',
    name: 'Sam',
    historyStart: null,
  }
  const joint = account({ ownershipType: 'JOINT', displayName: '2Up' }, 'joint-1')
  const jointReconciles: JointAccountReconcile[] = []
  await runSync(deps({
    listConnectedMembers: () => Promise.resolve([member, sam]),
    tokenFor: (id) => Promise.resolve(`tok-${id}`),
    // Only Alex's token still reports the joint account; Sam's has dropped it.
    listAccounts: (token) =>
      token === 'tok-m-1'
        ? Promise.resolve([joint, account({}, 'tok-m-1-own')])
        : Promise.resolve([account({}, 'tok-m-2-own')]),
    ...recordJointReconciles(jointReconciles),
  }))

  // One call for the household, carrying the union of both tokens' ids: the
  // joint id survives because one member still reports it.
  assertEquals(jointReconciles, [
    { householdId: 'h-1', presentExternalIds: ['joint-1', 'tok-m-1-own', 'tok-m-2-own'] },
  ])
})

Deno.test('runSync passes a joint account absent from every member to the joint reconcile', async () => {
  const sam: ConnectedMember = {
    memberId: 'm-2',
    householdId: 'h-1',
    name: 'Sam',
    historyStart: null,
  }
  const jointReconciles: JointAccountReconcile[] = []
  await runSync(deps({
    listConnectedMembers: () => Promise.resolve([member, sam]),
    tokenFor: (id) => Promise.resolve(`tok-${id}`),
    listAccounts: (token) => Promise.resolve([account({}, `${token}-own`)]),
    ...recordJointReconciles(jointReconciles),
  }))

  // Neither token reports 'joint-1', so it is absent from the union the RPC
  // reconciles against, and the RPC deletes or flags it.
  assertEquals(jointReconciles, [
    { householdId: 'h-1', presentExternalIds: ['tok-m-1-own', 'tok-m-2-own'] },
  ])
})

Deno.test('runSync reconciles the joint accounts of a household with a single connected member', async () => {
  const jointReconciles: JointAccountReconcile[] = []
  await runSync(deps({ ...recordJointReconciles(jointReconciles) }))

  // Nothing but this member can see the joint account, so their set is the
  // whole union.
  assertEquals(jointReconciles, [
    { householdId: 'h-1', presentExternalIds: ['acc-1'] },
  ])
})

Deno.test('runSync skips the joint reconcile for a household with an unreadable-token member', async () => {
  const sam: ConnectedMember = {
    memberId: 'm-2',
    householdId: 'h-1',
    name: 'Sam',
    historyStart: null,
  }
  const jointReconciles: JointAccountReconcile[] = []
  await runSync(deps({
    listConnectedMembers: () => Promise.resolve([member, sam]),
    tokenFor: (id) => Promise.resolve(id === 'm-2' ? null : 'tok-m-1'),
    listAccounts: () => Promise.resolve([account({}, 'a-1')]),
    ...recordJointReconciles(jointReconciles),
  }))

  // Sam's token is unreadable, so an absent joint account could just be hidden
  // by the missing read — the household is left until a run that covers it.
  assertEquals(jointReconciles, [])
})

Deno.test('runSync reconciles a fully-synced household and skips one with a gap in the same run', async () => {
  const sam: ConnectedMember = {
    memberId: 'm-2',
    householdId: 'h-1',
    name: 'Sam',
    historyStart: null,
  }
  const jo: ConnectedMember = {
    memberId: 'm-3',
    householdId: 'h-2',
    name: 'Jo',
    historyStart: null,
  }
  const kit: ConnectedMember = {
    memberId: 'm-4',
    householdId: 'h-2',
    name: 'Kit',
    historyStart: null,
  }
  const jointReconciles: JointAccountReconcile[] = []
  await runSync(deps({
    listConnectedMembers: () => Promise.resolve([member, sam, jo, kit]),
    // h-1 syncs fully; h-2's second member (Kit) has an unreadable token.
    tokenFor: (id) => Promise.resolve(id === 'm-4' ? null : `tok-${id}`),
    listAccounts: (token) => Promise.resolve([account({}, `${token}-own`)]),
    ...recordJointReconciles(jointReconciles),
  }))

  assertEquals(jointReconciles, [
    { householdId: 'h-1', presentExternalIds: ['tok-m-1-own', 'tok-m-2-own'] },
  ])
})

Deno.test('runSync keeps going when a joint reconcile fails', async () => {
  const jo: ConnectedMember = {
    memberId: 'm-3',
    householdId: 'h-2',
    name: 'Jo',
    historyStart: null,
  }
  const jointReconciles: JointAccountReconcile[] = []
  const result = await runSync(deps({
    listConnectedMembers: () => Promise.resolve([member, jo]),
    tokenFor: (id) => Promise.resolve(`tok-${id}`),
    listAccounts: (token) => Promise.resolve([account({}, `${token}-own`)]),
    reconcileJointAccounts: (reconcile) => {
      if (reconcile.householdId === 'h-1') {
        return Promise.reject(new Error('joint reconcile RPC 500'))
      }
      jointReconciles.push(reconcile)
      return Promise.resolve()
    },
  }))

  // h-1's joint reconcile is lost; h-2's still runs and the run still returns.
  assertEquals(result, { members: 2, accounts: 2, transactions: 0 })
  assertEquals(jointReconciles, [
    { householdId: 'h-2', presentExternalIds: ['tok-m-3-own'] },
  ])
})

Deno.test('runSync refreshes the category taxonomy once per run', async () => {
  const synced: unknown[] = []
  let listed = 0
  await runSync(deps({
    listConnectedMembers: () => Promise.resolve([member, { ...member, memberId: 'm-2' }]),
    listCategories: () => {
      listed++
      return Promise.resolve([
        {
          id: 'personal',
          attributes: { name: 'Personal' },
          relationships: { parent: { data: null } },
        },
        {
          id: 'gifts-and-charity',
          attributes: { name: 'Gifts & Charity' },
          relationships: { parent: { data: { id: 'personal' } } },
        },
      ])
    },
    syncCategories: (rows) => {
      synced.push(rows)
      return Promise.resolve()
    },
  }))
  assertEquals(listed, 1)
  assertEquals(synced, [[
    { id: 'personal', name: 'Personal', parent_id: null },
    { id: 'gifts-and-charity', name: 'Gifts & Charity', parent_id: 'personal' },
  ]])
})

Deno.test('runSync retries a failed category refresh with the next member and still syncs', async () => {
  const original = console.error
  console.error = () => {}
  let attempts = 0
  let refreshed = 0
  try {
    const result = await runSync(deps({
      listConnectedMembers: () => Promise.resolve([member, { ...member, memberId: 'm-2' }]),
      listCategories: () => {
        attempts++
        return attempts === 1 ? Promise.reject(new Error('Up down')) : Promise.resolve([])
      },
      syncCategories: () => {
        refreshed++
        return Promise.resolve()
      },
    }))
    assertEquals(result.members, 2)
  } finally {
    console.error = original
  }
  assertEquals(attempts, 2)
  assertEquals(refreshed, 1)
})

Deno.test('runSync registers a webhook only for a member lacking one', async () => {
  const registered: [string, string][] = []
  await runSync(deps({
    listConnectedMembers: () => Promise.resolve([member, otherMember]),
    tokenFor: (memberId) => Promise.resolve(`tok-${memberId}`),
    listMembersWithWebhook: () => Promise.resolve([member.memberId]),
    registerWebhook: (memberId, token) => {
      registered.push([memberId, token])
      return Promise.resolve()
    },
  }))

  assertEquals(registered, [[otherMember.memberId, `tok-${otherMember.memberId}`]])
})

Deno.test('runSync never registers a webhook through a token Up rejects', async () => {
  let registered = false
  await runSync(deps({
    listAccounts: () => Promise.reject(new UpApiError(401, '/accounts', 'unauthorized')),
    listMembersWithWebhook: () => Promise.resolve([]),
    registerWebhook: () => {
      registered = true
      return Promise.resolve()
    },
  }))
  assertEquals(registered, false)
})

Deno.test('runSync carries on when webhook registration fails', async () => {
  const calls: SyncCall[] = []
  const result = await runSync(deps({
    ...recordSyncs(calls),
    listMembersWithWebhook: () => Promise.resolve([]),
    registerWebhook: () => Promise.reject(new Error('Up down')),
    listAccountTransactions: () => Promise.resolve([transaction('tx-1', 'acc-1', null)]),
  }))
  assertEquals(result.transactions, 1)
})

Deno.test('runSync registers nothing when it cannot tell who has a webhook', async () => {
  let registered = false
  const result = await runSync(deps({
    listMembersWithWebhook: () => Promise.reject(new Error('db down')),
    registerWebhook: () => {
      registered = true
      return Promise.resolve()
    },
  }))
  assertEquals(registered, false)
  assertEquals(result.members, 1)
})

Deno.test('runSync prompts review of only the rows it newly inserted, per household', async () => {
  const prompted: Array<{ householdId: string; ids: string[] }> = []
  await runSync(deps({
    listAccountTransactions: () =>
      Promise.resolve([transaction('tx-new', 'acc-1', null), transaction('tx-old', 'acc-1', null)]),
    syncTransactions: (_householdId, rows) =>
      Promise.resolve(
        rows.map((row) => ({
          id: `id-${row.external_id}`,
          inserted: row.external_id === 'tx-new',
        })),
      ),
    promptReview: (householdId, ids) => {
      prompted.push({ householdId, ids })
      return Promise.resolve()
    },
  }))
  assertEquals(prompted, [{ householdId: 'h-1', ids: ['id-tx-new'] }])
})

Deno.test('runSync checks each household for low balances once its accounts are stored', async () => {
  const calls: string[] = []
  await runSync(deps({
    upsertAccounts: () => {
      calls.push('upsert')
      return Promise.resolve()
    },
    warnOfLowBalances: (householdId) => {
      calls.push(householdId)
      return Promise.resolve()
    },
  }))
  assertEquals(calls.filter((call) => call === 'h-1').length, 1)
  assertEquals(calls.indexOf('h-1') > calls.lastIndexOf('upsert'), true)
})

/** An Up saver on `accountId` with a target, or none when `cents` is null. */
function saver(accountId: string, cents: number | null = 12_000_00): UpSaver {
  return {
    id: `saver-${accountId}`,
    attributes: {
      saverType: 'SAVER',
      saverInfo: {
        name: 'Car',
        goalAmount: cents === null
          ? null
          : { currencyCode: 'AUD', value: String(cents / 100), valueInBaseUnits: cents },
        goalDate: '2027-04-30',
      },
    },
    relationships: { account: { data: { id: accountId } } },
  }
}

const saverAccount = (id: string, ownershipType: 'INDIVIDUAL' | 'JOINT' = 'INDIVIDUAL') =>
  account({ accountType: 'SAVER', ownershipType }, id)

const carTarget = (externalId: string) => ({
  external_id: externalId,
  name: 'Car',
  target_amount_cents: 12_000_00,
  target_date: '2027-04-30',
})

/** Records every goal sync a run runs. */
function recordGoals(goals: GoalSync[]): Partial<SyncDeps> {
  return {
    syncGoals: (sync) => {
      goals.push(sync)
      return Promise.resolve()
    },
  }
}

Deno.test('goalTargets keeps one target per account, and names the savers left missing', () => {
  assertEquals(
    goalTargets(
      [saverAccount('a'), saverAccount('b'), saverAccount('c'), account({}, 'spending')],
      [saver('a'), saver('a'), saver('b', null), saver('elsewhere')],
    ),
    { targets: [carTarget('a')], unreadExternalIds: [], missingExternalIds: ['c'] },
  )
})

/** A Maybuy on `accountId` whose plan is in `status`. */
function maybuy(accountId: string, status: string): UpSaver {
  const base = saver(accountId)
  return {
    ...base,
    attributes: {
      ...base.attributes,
      saverType: 'MAYBUY',
      maybuyInfo: {
        price: { currencyCode: 'AUD', value: '539.01', valueInBaseUnits: 539_01 },
        installmentFrequency: 'WEEKLY',
        installmentAmount: { currencyCode: 'AUD', value: '50.00', valueInBaseUnits: 50_00 },
        status,
        remainingInstallments: 3,
        nextScheduledAt: '2026-12-15T10:39:52+11:00',
      },
    },
  }
}

Deno.test('goalTargets carries a Maybuy, drops one that is over, and leaves an unreadable one', () => {
  const accounts = ['a', 'b', 'c', 'd'].map((id) => saverAccount(id))
  const { targets, ...rest } = goalTargets(accounts, [
    maybuy('a', 'ACTIVE'),
    maybuy('b', 'BOUGHT'),
    maybuy('c', 'SNOOZED'),
  ])
  assertEquals(targets.map((target) => [target.external_id, target.maybuy?.status]), [
    ['a', 'active'],
  ])
  assertEquals(rest, { unreadExternalIds: ['c'], missingExternalIds: ['d'] })
})

Deno.test('goalTargets calls no saver missing while one names no account', () => {
  const stray = { ...maybuy('a', 'ACTIVE'), relationships: { account: { data: null } } }
  assertEquals(goalTargets([saverAccount('a')], [stray]), {
    targets: [],
    unreadExternalIds: ['a'],
    missingExternalIds: [],
  })
})

Deno.test('runSync syncs individual goals before the reconcile, then joint ones once', async () => {
  const sam: ConnectedMember = {
    memberId: 'm-2',
    householdId: 'h-1',
    name: 'Sam',
    historyStart: null,
  }
  const goals: GoalSync[] = []
  const order: string[] = []
  await runSync(deps({
    listConnectedMembers: () => Promise.resolve([member, sam]),
    tokenFor: (id) => Promise.resolve(id),
    listAccounts: (token) =>
      Promise.resolve([saverAccount(`${token}-own`), saverAccount('joint', 'JOINT')]),
    listSavers: (token) => Promise.resolve([saver(`${token}-own`), saver('joint')]),
    syncGoals: (sync) => {
      goals.push(sync)
      order.push(`goals ${sync.ownerMemberId}`)
      return Promise.resolve()
    },
    reconcileAccounts: ({ memberId }) => {
      order.push(`reconcile ${memberId}`)
      return Promise.resolve()
    },
    reconcileJointAccounts: () => {
      order.push('reconcile joint')
      return Promise.resolve()
    },
  }))

  assertEquals(goals, [
    {
      householdId: 'h-1',
      ownerMemberId: 'm-1',
      targets: [carTarget('m-1-own')],
      unreadExternalIds: [],
      missingExternalIds: [],
    },
    {
      householdId: 'h-1',
      ownerMemberId: 'm-2',
      targets: [carTarget('m-2-own')],
      unreadExternalIds: [],
      missingExternalIds: [],
    },
    {
      householdId: 'h-1',
      ownerMemberId: null,
      targets: [carTarget('joint')],
      unreadExternalIds: [],
      missingExternalIds: [],
    },
  ])
  assertEquals(order, [
    'goals m-1',
    'reconcile m-1',
    'goals m-2',
    'reconcile m-2',
    'goals null',
    'reconcile joint',
  ])
})

Deno.test("runSync removes no joint goal when one member's savers went unread", async () => {
  const sam: ConnectedMember = {
    memberId: 'm-2',
    householdId: 'h-1',
    name: 'Sam',
    historyStart: null,
  }
  const goals: GoalSync[] = []
  await runSync(deps({
    listConnectedMembers: () => Promise.resolve([member, sam]),
    tokenFor: (id) => Promise.resolve(id),
    listAccounts: () => Promise.resolve([saverAccount('joint', 'JOINT')]),
    listSavers: (token) =>
      token === 'm-1' ? Promise.resolve([saver('joint')]) : Promise.reject(new Error('down')),
    ...recordGoals(goals),
  }))

  assertEquals(goals.map((sync) => sync.ownerMemberId), ['m-1', null])
  assertEquals(goals[1].targets, [carTarget('joint')])
  assertEquals(goals[1].unreadExternalIds, null)
})

for (const status of [401, 403, 404, 500]) {
  Deno.test(`runSync carries on past a ${status} from the savers read`, async () => {
    const goals: GoalSync[] = []
    const reconciles: AccountReconcile[] = []
    const jointReconciles: JointAccountReconcile[] = []
    const calls: SyncCall[] = []
    const disconnected: string[] = []
    const result = await runSync(deps({
      listSavers: () => Promise.reject(new UpApiError(status, '/savers', 'no')),
      listAccountTransactions: () => Promise.resolve([transaction('tx-1')]),
      listGiftTransactions: () => Promise.resolve([transaction('tx-2')]),
      disconnectMember: (memberId) => {
        disconnected.push(memberId)
        return Promise.resolve()
      },
      ...recordGoals(goals),
      ...recordReconciles(reconciles),
      ...recordJointReconciles(jointReconciles),
      ...recordSyncs(calls),
    }))

    assertEquals(goals, [])
    assertEquals(disconnected, [])
    assertEquals(reconciles.length, 1)
    assertEquals(jointReconciles.length, 1)
    assertEquals(landedIds(calls), ['tx-1', 'tx-2'])
    assertEquals(result, { members: 1, accounts: 1, transactions: 2 })
  })
}

Deno.test('runSync carries on when the goals fail to sync', async () => {
  const reconciles: AccountReconcile[] = []
  const jointReconciles: JointAccountReconcile[] = []
  await runSync(deps({
    syncGoals: () => Promise.reject(new Error('db down')),
    ...recordReconciles(reconciles),
    ...recordJointReconciles(jointReconciles),
  }))

  assertEquals(reconciles.length, 1)
  assertEquals(jointReconciles.length, 1)
})

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-11-20T00:00:00Z')

/** One read of an account's transactions. */
interface Poll {
  token: string
  accountId: string
  since: string
  until: string | null
}

/**
 * Deps over accounts Up opened in 2020, each at `mark` (`resync` pending when
 * asked), recording every read and every recorded pass.
 */
function historyDeps(
  { mark = null, resync = false, joint = false, ...overrides }:
    & { mark?: string | null; resync?: boolean; joint?: boolean }
    & Partial<SyncDeps> = {},
) {
  const polls: Poll[] = []
  const passes: { readThrough: string | null; resynced: boolean }[] = []
  const base = deps({
    listAccounts: () =>
      Promise.resolve([account({
        createdAt: '2020-01-01T00:00:00Z',
        ownershipType: joint ? 'JOINT' : 'INDIVIDUAL',
      })]),
    listSyncedAccounts: (householdId, externalIds) =>
      Promise.resolve(externalIds.map((externalId) => ({
        external_id: externalId,
        id: `local-${externalId}`,
        household_id: householdId,
        owner_member_id: joint ? null : 'm-1',
        ledger_resync_pending: resync,
        ledger_read_through: mark,
        ledger_caught_up: true,
      }))),
    listAccountTransactions: (token, accountId, since, until) => {
      polls.push({
        token,
        accountId,
        since: since.toISOString(),
        until: until?.toISOString() ?? null,
      })
      return Promise.resolve([])
    },
    recordLedgerPass: (_accountId, readThrough, resynced) => {
      passes.push({ readThrough, resynced })
      return Promise.resolve()
    },
    ...overrides,
  })
  return { base, polls, passes }
}

/** `historyStart` on the default member. */
function memberFrom(historyStart: string | null): Partial<SyncDeps> {
  return { listConnectedMembers: () => Promise.resolve([{ ...member, historyStart }]) }
}

Deno.test("runSync reads a new account from the member's history start", async () => {
  const start = '2026-11-01T00:00:00.000Z'
  const { base, polls } = historyDeps(memberFrom(start))
  await runSync(base, null, () => NOW)
  assertEquals(polls.map(({ since, until }) => [since, until]), [[start, null]])
})

Deno.test('runSync reads a member with no stored start from the default', async () => {
  const { base, polls } = historyDeps()
  await runSync(base, null, () => NOW)
  assertEquals(polls[0].since, defaultHistoryStart(new Date(NOW)).toISOString())
})

Deno.test('runSync reads all time oldest first in windows, from when Up opened the account', async () => {
  const { base, polls, passes } = historyDeps(memberFrom('1970-01-01T00:00:00+00:00'))
  await runSync(base, null, () => NOW)

  assertEquals(polls[0].since, '2020-01-01T00:00:00.000Z')
  for (const [i, poll] of polls.slice(1).entries()) assertEquals(poll.since, polls[i].until)
  assertEquals(polls.at(-1)!.until, null)
  const span = NOW - Date.parse(polls[0].since)
  assertEquals(polls.length, Math.ceil(span / (HISTORY_WINDOW_DAYS * DAY)))
  // Every window but the last, which read nothing, moves the mark to its end.
  const ends = polls.slice(0, -1).map((poll) => poll.until)
  assertEquals(passes.map((pass) => pass.readThrough), [...ends, ends.at(-1)!])
})

Deno.test('runSync stops a long history when out of time and resumes from its mark', async () => {
  let clock = NOW
  const { base, polls, passes } = historyDeps({
    ...memberFrom('1970-01-01T00:00:00Z'),
    listCategories: () => {
      clock = NOW + HISTORY_BUDGET_MS - 1
      return Promise.resolve([])
    },
    recordCovers: () => {
      clock += 2
      return Promise.resolve()
    },
  })
  await runSync(base, null, () => clock)
  assertEquals(polls.length, 1)
  assertEquals(passes, [{ readThrough: polls[0].until, resynced: false }])

  const mark = passes[0].readThrough!
  const next = historyDeps({ mark, ...memberFrom('1970-01-01T00:00:00Z') })
  await runSync(next.base, null, () => NOW)
  assertEquals(Date.parse(next.polls[0].since), Date.parse(mark) - DAY)
  assertEquals(next.polls.at(-1)!.until, null)
})

Deno.test('runSync still reads an up-to-date account when out of time', async () => {
  let clock = NOW
  const { base, polls } = historyDeps({
    mark: '2026-11-19T12:00:00Z',
    listCategories: () => {
      clock = NOW + HISTORY_BUDGET_MS + 1
      return Promise.resolve([])
    },
  })
  await runSync(base, null, () => clock)
  assertEquals(polls.map((poll) => poll.since), ['2026-11-18T12:00:00.000Z'])
})

Deno.test('runSync resyncs in windows, clearing the flag with the first', async () => {
  const { base, polls, passes } = historyDeps({
    mark: '2026-11-19T12:00:00Z',
    resync: true,
    ...memberFrom('2026-05-01T00:00:00Z'),
  })
  await runSync(base, null, () => NOW)
  assertEquals(polls[0].since, '2026-05-01T00:00:00.000Z')
  assertEquals(passes[0], { readThrough: polls[0].until, resynced: true })
  assertEquals(passes.slice(1).every((pass) => !pass.resynced), true)
})

Deno.test('runSync leaves a pending resync alone when recording an ordinary pass', async () => {
  const { base, passes } = historyDeps({
    mark: '2026-05-31T00:00:00Z',
    listAccountTransactions: () => Promise.resolve([transaction('tx-1', 'acc-1', 'groceries')]),
  })
  await runSync(base, null, () => Date.parse('2026-06-02T00:00:00Z'))
  assertEquals(passes, [{ readThrough: '2026-06-01T08:00:00+10:00', resynced: false }])
})

Deno.test("runSync reads a joint account from the earlier partner's start, whoever syncs it", async () => {
  const early = '2026-10-01T00:00:00.000Z'
  const alex = { ...member, historyStart: '2026-11-15T00:00:00Z' }
  const sam = { ...member, memberId: 'm-2', name: 'Sam', historyStart: early }
  for (const order of [[alex, sam], [sam, alex]]) {
    const { base, polls } = historyDeps({
      joint: true,
      listConnectedMembers: () => Promise.resolve(order),
    })
    await runSync(base, null, () => NOW)
    assertEquals(polls.map((poll) => poll.since), [early])
  }
})

Deno.test('runSync reads a member who reconnects mid-run from their new start', async () => {
  const chosen = '2026-10-01T00:00:00.000Z'
  let reads = 0
  const { base, polls } = historyDeps({
    mark: '2026-11-19T12:00:00Z',
    resync: true,
    listConnectedMembers: () =>
      Promise.resolve([{ ...member, historyStart: reads++ ? chosen : '2026-11-15T00:00:00Z' }]),
  })
  await runSync(base, null, () => NOW)
  assertEquals(polls.map((poll) => poll.since), [chosen])
})

Deno.test("runSync rescans gifts no further back than the member's history start", async () => {
  const start = '2026-11-01T00:00:00.000Z'
  const since: string[] = []
  const { base } = historyDeps({
    ...memberFrom(start),
    listGiftTransactions: (_token, from) => {
      since.push(from.toISOString())
      return Promise.resolve([])
    },
    listStoredGiftTransactionIds: (query) => {
      since.push(query.since)
      return Promise.resolve([])
    },
  })
  await runSync(base, null, () => NOW)
  assertEquals(since, [start, start])
})

Deno.test('runSync marks an account caught up only once its last window lands', async () => {
  const caught: boolean[] = []
  const { base } = historyDeps({
    ...memberFrom('1970-01-01T00:00:00+00:00'),
    recordLedgerPass: (_accountId, _readThrough, _resynced, caughtUp) => {
      caught.push(caughtUp)
      return Promise.resolve()
    },
  })
  await runSync(base, null, () => NOW)
  assert(caught.length > 1)
  assertEquals(caught, [...caught.slice(1).map(() => false), true])
})

Deno.test('runSync marks an account with nothing to read caught up', async () => {
  const caught: boolean[] = []
  const recordLedgerPass: SyncDeps['recordLedgerPass'] = (_id, _through, _resynced, caughtUp) => {
    caught.push(caughtUp)
    return Promise.resolve()
  }
  const { base } = historyDeps({ ...memberFrom('2026-11-01T00:00:00.000Z'), recordLedgerPass })
  const stored = (caughtUp: boolean): SyncDeps => ({
    ...base,
    listSyncedAccounts: async (householdId, externalIds) =>
      (await base.listSyncedAccounts(householdId, externalIds))
        .map((synced) => ({ ...synced, ledger_caught_up: caughtUp })),
  })
  await runSync(stored(false), null, () => NOW)
  assertEquals(caught, [true])
  await runSync(stored(true), null, () => NOW)
  assertEquals(caught, [true])
})
