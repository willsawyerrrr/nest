import { assertEquals } from '@std/assert'
import {
  evaluateLowBalances,
  type LowBalanceDeps,
  type MemberThreshold,
  notifyLowBalances,
  type SpendingAccount,
} from './lowBalance.ts'
import type { DeliveryDeps, LogRow } from './notify.ts'

const NOW = new Date('2027-01-04T09:00:00Z')

const MEMBERS: MemberThreshold[] = [
  { member_id: 'm-1', threshold_cents: null },
  { member_id: 'm-2', threshold_cents: 250_00 },
]

function account(
  balance_cents: number,
  owner_member_id: string | null = 'm-1',
): SpendingAccount {
  return { id: 'acc-1', name: 'Alex’s Spending', owner_member_id, balance_cents }
}

/** A household whose balance, thresholds and log persist across checks. */
function household(owner: string | null = 'm-1') {
  const state = { balance: 0, log: [] as LogRow[], sent: [] as string[], delivers: true }
  const delivery = {
    loadSubscriptions: () => Promise.resolve([]),
    loadApnsDevices: () =>
      Promise.resolve(
        ['m-1', 'm-2'].map((id) => ({
          id: `i-${id}`,
          member_id: id,
          token: 't',
          environment: 'production',
        })),
      ),
    loadPreferences: () => Promise.resolve([]),
    loadRecentLog: () => Promise.resolve(state.log),
    sendPush: () => Promise.resolve({ delivered: true }),
    sendApns: (device) => {
      if (state.delivers) state.sent.push(device.id)
      return Promise.resolve(
        state.delivers ? { delivered: true } : { delivered: false, gone: false },
      )
    },
    prune: () => Promise.resolve(),
    pruneApns: () => Promise.resolve(),
    recordLog: ({ memberId, trigger, dedupeKey }) => {
      state.log.push({
        member_id: memberId,
        trigger,
        dedupe_key: dedupeKey,
        sent_at: '2026-01-01T00:00:00Z',
      })
      return Promise.resolve()
    },
  } as DeliveryDeps
  const deps: LowBalanceDeps = {
    loadAccounts: () => Promise.resolve([account(state.balance, owner)]),
    loadMembers: () => Promise.resolve(MEMBERS),
    clearLog: (recovered) => {
      state.log = state.log.filter((row) =>
        !recovered.some((pair) =>
          pair.memberId === row.member_id && pair.accountId === row.dedupe_key
        )
      )
      return Promise.resolve()
    },
    delivery: () => Promise.resolve(delivery),
  }
  const check = (balance: number) => {
    state.balance = balance
    return notifyLowBalances(deps, 'h-1', NOW)
  }
  return { state, check }
}

Deno.test('a balance under the default $100 warns the account’s owner', () => {
  assertEquals(evaluateLowBalances([account(85_20)], MEMBERS), {
    firings: [{
      trigger: 'account_balance_low',
      dedupeKey: 'acc-1',
      visibleToMemberId: 'm-1',
      payload: {
        title: 'Alex’s Spending is running low',
        body: '$85.20 left, below your $100.00 alert.',
        url: '/accounts',
      },
    }],
    recovered: [],
  })
})

Deno.test('a balance at the threshold is not low', () => {
  assertEquals(evaluateLowBalances([account(100_00)], MEMBERS), {
    firings: [],
    recovered: [{ memberId: 'm-1', accountId: 'acc-1' }],
  })
})

Deno.test('a joint account is held to each member’s own threshold', () => {
  const { firings, recovered } = evaluateLowBalances([account(150_00, null)], MEMBERS)
  assertEquals(firings.map((firing) => firing.visibleToMemberId), ['m-2'])
  assertEquals(firings[0].payload.body, '$150.00 left, below your $250.00 alert.')
  assertEquals(recovered, [{ memberId: 'm-1', accountId: 'acc-1' }])
})

Deno.test('a low balance notifies once until it recovers and falls again', async () => {
  const { state, check } = household()
  await check(90_00)
  await check(40_00)
  assertEquals(state.sent, ['i-m-1'])
  await check(500_00)
  assertEquals(state.log, [])
  await check(60_00)
  assertEquals(state.sent, ['i-m-1', 'i-m-1'])
})

Deno.test('a warning no device took is retried by the next check', async () => {
  const { state, check } = household()
  state.delivers = false
  assertEquals((await check(90_00))?.failed, 1)
  state.delivers = true
  await check(90_00)
  assertEquals(state.sent, ['i-m-1'])
})
