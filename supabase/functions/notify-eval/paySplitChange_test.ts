import { assertEquals } from '@std/assert'
import type { BudgetLineRow } from '../pay-split/run.ts'
import { paySplitChangeFirings, type PaySplitChangeRows } from './paySplitChange.ts'

/** Fortnightly, paid on 1, 15 and 29 January 2027. */
const CYCLES = [
  { valid_from: '1970-01-01', cadence: 'fortnightly' as const, payday_anchor: '2027-01-01' },
]

function line(overrides: Partial<BudgetLineRow> = {}): BudgetLineRow {
  return {
    id: 'l',
    name: 'Rent',
    line_group: 'needs',
    amount_cents: 350_00,
    frequency: 'fortnightly',
    interval_count: null,
    goal_id: null,
    destination_account_id: 'bills',
    allowance_member_id: null,
    starts_on: '2026-07-01',
    retired_on: null,
    ...overrides,
  }
}

function account(id: string, name: string, type = 'transaction', owner: string | null = null) {
  return { id, name, source: 'up', type, owner_member_id: owner }
}

/** Rent going from $350 to $400 on `date`. */
const rentRise = (date: string) => [
  line({ id: 'old', retired_on: date }),
  line({ id: 'new', amount_cents: 400_00, starts_on: date }),
]

function rows(overrides: Partial<PaySplitChangeRows> = {}): PaySplitChangeRows {
  return {
    budgetLines: rentRise('2027-01-10'),
    goals: [],
    allowances: [],
    members: [{ id: 'm1', name: 'Ada' }],
    accounts: [account('pay', 'Spending'), account('bills', '🏠 Bills')],
    payAccountId: 'pay',
    paySplits: [],
    ...overrides,
  }
}

const set = (cents: number, cadence = 'fortnightly') => [{
  account_id: 'bills',
  confirmed_fortnightly_cents: cents,
  confirmed_cadence: cadence,
  confirmed_cents: null,
}]

const fire = (today: string, overrides: Partial<PaySplitChangeRows> = {}, cycles = CYCLES) =>
  paySplitChangeFirings(rows(overrides), cycles, [], today)
const bodies = (...args: Parameters<typeof fire>) => fire(...args).map((f) => f.payload.body)

Deno.test('fires once the next pay is the first the change applies to', () => {
  assertEquals(fire('2027-01-01'), [])
  const [firing] = fire('2027-01-02')
  assertEquals(firing, {
    trigger: 'pay_split_change',
    dedupeKey: '2027-01-15:2',
    visibleToMemberId: 'm1',
    payload: {
      title: 'Your pay splits need updating',
      body: 'For your pay on 15 January: Bills $350 → $400.',
      url: '/splits',
    },
  })
  assertEquals(fire('2027-01-15'), [firing])
  assertEquals(fire('2027-01-16'), [])
})

Deno.test('a change on a payday applies to that pay', () => {
  assertEquals(fire('2027-01-02', { budgetLines: rentRise('2027-01-15') }).length, 1)
  assertEquals(fire('2027-01-02', { budgetLines: rentRise('2027-01-16') }), [])
})

Deno.test('with no payday confirmed, fires on the day of the change', () => {
  const cycles = [{ ...CYCLES[0], payday_anchor: null }] as unknown as typeof CYCLES
  assertEquals(fire('2027-01-09', {}, cycles), [])
  assertEquals(bodies('2027-01-10', {}, cycles), ['From your next pay: Bills $350 → $400.'])
  assertEquals(fire('2027-01-11', {}, cycles), [])
})

Deno.test('leaves out an account confirmed at its new amount, and names the amount confirmed', () => {
  assertEquals(fire('2027-01-02', { paySplits: set(400_00) }), [])
  assertEquals(bodies('2027-01-02', { paySplits: set(340_00) }), [
    'For your pay on 15 January: Bills $340 → $400.',
  ])
  assertEquals(fire('2027-01-02', { paySplits: set(400_00, 'monthly') }).length, 1)
})

Deno.test('names an account whose last item stops', () => {
  assertEquals(bodies('2027-01-02', { budgetLines: [line({ retired_on: '2027-01-10' })] }), [
    'For your pay on 15 January: Bills $350 → $0.',
  ])
})

Deno.test('is silent when no split changes', () => {
  const same = [line({ id: 'old', retired_on: '2027-01-10' }), line({ starts_on: '2027-01-10' })]
  assertEquals(fire('2027-01-02', { budgetLines: same }), [])
  const inPayAccount = rentRise('2027-01-10').map((row) => ({
    ...row,
    destination_account_id: 'pay',
  }))
  assertEquals(fire('2027-01-02', { budgetLines: inPayAccount }), [])
})

Deno.test('is silent for a household that does not use pay splits', () => {
  assertEquals(fire('2027-01-02', { payAccountId: null }), [])
})

Deno.test('names three accounts and counts the rest', () => {
  const ids = ['a', 'b', 'c', 'd', 'e']
  assertEquals(
    bodies('2027-01-02', {
      accounts: ids.map((id) => account(id, id.toUpperCase())),
      budgetLines: ids.map((id) =>
        line({ id, destination_account_id: id, starts_on: '2027-01-10', amount_cents: 50_00 })
      ),
    }),
    ['For your pay on 15 January: A $0 → $50, B $0 → $50, C $0 → $50 and 2 more.'],
  )
})

Deno.test("never names a co-member's own saver", () => {
  const firings = fire('2027-01-02', {
    members: [{ id: 'm1', name: 'Ada' }, { id: 'm2', name: 'Bo' }],
    accounts: [account('pay', 'Spending'), account('s', 'Ring', 'savings', 'm1')],
    goals: [{ id: 'g', linked_account_id: 's', owner_member_id: 'm1' }],
    budgetLines: [
      line({
        line_group: 'savings',
        goal_id: 'g',
        destination_account_id: null,
        starts_on: '2027-01-10',
      }),
    ],
  })
  assertEquals(firings.map((f) => f.visibleToMemberId), ['m1'])
})
