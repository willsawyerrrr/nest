import { assertEquals } from '@std/assert'
import { OpenfeedError } from '../_shared/openfeed.ts'
import { failedOutcome, runSync, type SyncDeps } from './sync.ts'

const account = (accountId: string, extra: Record<string, unknown> = {}) => ({
  providerId: 'p',
  providerName: 'ANZ',
  accountId,
  displayName: accountId,
  productCategory: 'TERM_DEPOSITS',
  ...extra,
})

/** Happy-path deps for one member with accounts a, b and c, recording every write. */
function setup(overrides: Partial<SyncDeps> = {}) {
  const saved: { memberId: string; balances: Record<string, number | null>; banks: string[] }[] = []
  const ended: string[] = []
  const rotated: string[] = []
  const read: string[] = []
  const deps: SyncDeps = {
    listMembers: () => Promise.resolve(['m-1']),
    claim: (memberId) =>
      Promise.resolve({
        leaseId: `lease-${memberId}`,
        refreshToken: `rt-${memberId}`,
        grantId: 'grant-1',
        memberName: 'Alex',
      }),
    refresh: () => Promise.resolve({ accessToken: 'at', refreshToken: null, grantId: null }),
    rotateToken: (memberId, leaseId, token) => {
      rotated.push(`${memberId} ${leaseId} ${token}`)
      return Promise.resolve(true)
    },
    listAccounts: () => Promise.resolve([account('a'), account('b'), account('c')]),
    getBalance: (_token, accountId) => {
      read.push(accountId)
      return Promise.resolve({ accountId, currency: 'AUD', currentBalance: '1.00' })
    },
    save: (memberId, _lease, accounts, banks) => {
      saved.push({
        memberId,
        balances: Object.fromEntries(accounts.map((row) => [row.external_id, row.balance_cents])),
        banks,
      })
      return Promise.resolve(true)
    },
    end: (memberId, leaseId, outcome) => {
      ended.push(`${memberId} ${leaseId} ${outcome}`)
      return Promise.resolve()
    },
    ...overrides,
  }
  return { deps, saved, ended, rotated, read }
}

/** A `getBalance` failing for account b, recording what is read. */
const failingB = (read: string[], error: Error): SyncDeps['getBalance'] => (_token, accountId) => {
  read.push(accountId)
  return accountId === 'b'
    ? Promise.reject(error)
    : Promise.resolve({ accountId, currency: 'AUD', currentBalance: '1.00' })
}

Deno.test('runSync lands every open account with its balance and banks', async () => {
  const { deps, saved, ended } = setup({
    listAccounts: () =>
      Promise.resolve([
        account('a'),
        account('b', { providerName: 'ING' }),
        account('c', { status: 'CLOSED' }),
      ]),
  })
  assertEquals(await runSync(deps), { connections: 1, accounts: 2 })
  assertEquals(saved, [{ memberId: 'm-1', balances: { a: 100, b: 100 }, banks: ['ANZ', 'ING'] }])
  assertEquals(ended, [])
})

Deno.test('runSync leaves a connection another sync holds alone', async () => {
  let refreshed = false
  const { deps } = setup({
    claim: () => Promise.resolve(null),
    refresh: () => {
      refreshed = true
      return Promise.reject(new Error('refreshed'))
    },
  })
  assertEquals(await runSync(deps), { connections: 0, accounts: 0 })
  assertEquals(refreshed, false)
})

Deno.test('runSync stores a rotated token before reading, and stops when the lease is lost', async () => {
  const rotate = () =>
    Promise.resolve({ accessToken: 'at', refreshToken: 'rt-2', grantId: 'grant-1' })
  const first = setup({ refresh: rotate })
  await runSync(first.deps)
  assertEquals(first.rotated, ['m-1 lease-m-1 rt-2'])

  let listed = false
  const lost = setup({
    refresh: rotate,
    rotateToken: () => Promise.resolve(false),
    listAccounts: () => {
      listed = true
      return Promise.resolve([])
    },
  })
  assertEquals(await runSync(lost.deps), { connections: 0, accounts: 0 })
  assertEquals([listed, lost.saved.length, lost.ended.length], [false, 0, 0])
})

Deno.test('a balance that cannot be read is null and costs nothing else', async () => {
  for (
    const error of [
      new OpenfeedError(403, 'balance_unavailable', 'balance'),
      new OpenfeedError(502, 'balance_temporarily_unavailable', 'balance'),
      new OpenfeedError(403, null, 'balance'),
      new OpenfeedError(null, null, 'balance'),
    ]
  ) {
    const read: string[] = []
    const { deps, saved } = setup({ getBalance: failingB(read, error) })
    await runSync(deps)
    assertEquals(saved[0].balances, { a: 100, b: null, c: 100 })
  }
})

Deno.test('a lasting rate limit stops the remaining balance reads', async () => {
  const read: string[] = []
  const { deps, saved } = setup({
    getBalance: failingB(read, new OpenfeedError(429, null, 'balance')),
  })
  await runSync(deps)
  assertEquals(read, ['a', 'b'])
  assertEquals(saved[0].balances, { a: 100, b: null, c: null })
})

Deno.test('balances not read within the time budget wait for the next sync', async () => {
  let clock = 0
  const { deps, saved } = setup({
    now: () => clock,
    getBalance: (_token, accountId) => {
      clock += 50_000
      return Promise.resolve({ accountId, currency: 'AUD', currentBalance: '1.00' })
    },
  })
  await runSync(deps)
  assertEquals(saved[0].balances, { a: 100, b: 100, c: null })
})

Deno.test('a consent revoked part-way stops reading at once and saves nothing', async () => {
  const read: string[] = []
  const { deps, saved, ended } = setup({
    getBalance: failingB(read, new OpenfeedError(403, 'disclosure_grant_required', 'balance')),
  })
  assertEquals(await runSync(deps), { connections: 0, accounts: 0 })
  assertEquals(read, ['a', 'b'])
  assertEquals(saved, [])
  assertEquals(ended, ['m-1 lease-m-1 revoked'])
})

Deno.test('a failed account list saves nothing and ends the sync by its cause', async () => {
  const cases: [Error, string][] = [
    [new OpenfeedError(403, 'disclosure_grant_required', 'account list'), 'revoked'],
    [new OpenfeedError(402, 'credit_exhausted', 'account list'), 'paused'],
    [new OpenfeedError(403, null, 'account list'), 'failed'],
    [new OpenfeedError(429, null, 'account list'), 'failed'],
    [new Error('boom'), 'failed'],
  ]
  for (const [error, outcome] of cases) {
    const { deps, saved, ended } = setup({ listAccounts: () => Promise.reject(error) })
    await runSync(deps)
    assertEquals(saved, [])
    assertEquals(ended, [`m-1 lease-m-1 ${outcome}`])
  }
})

Deno.test('a refused, missing or mismatched token needs reconnecting', async () => {
  assertEquals(
    failedOutcome(new OpenfeedError(400, 'invalid_grant', 'token refresh')),
    'token_refused',
  )
  const missing = setup({
    claim: () =>
      Promise.resolve({ leaseId: 'l', refreshToken: null, grantId: 'grant-1', memberName: 'Alex' }),
  })
  await runSync(missing.deps)
  assertEquals(missing.ended, ['m-1 l token_refused'])

  const mismatched = setup({
    refresh: () => Promise.resolve({ accessToken: 'at', refreshToken: null, grantId: 'grant-2' }),
  })
  await runSync(mismatched.deps)
  assertEquals([mismatched.ended, mismatched.saved], [['m-1 lease-m-1 token_refused'], []])
})

Deno.test('one member failing leaves the others synced', async () => {
  const { deps, saved } = setup({
    listMembers: () => Promise.resolve(['m-1', 'm-2']),
    refresh: (token) =>
      token === 'rt-m-1'
        ? Promise.reject(new OpenfeedError(null, null, 'token refresh'))
        : Promise.resolve({ accessToken: 'at', refreshToken: null, grantId: null }),
    end: () => Promise.reject(new Error('db')),
  })
  assertEquals(await runSync(deps), { connections: 1, accounts: 3 })
  assertEquals(saved.map((entry) => entry.memberId), ['m-2'])
})
