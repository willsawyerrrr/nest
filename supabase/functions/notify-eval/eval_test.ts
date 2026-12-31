import { assert, assertEquals } from '@std/assert'
import { localIsoDate, type PlanPeriod, retiredOnAfter } from '@nest/plan'
import type { ReviewTransactionRow } from '../_shared/transactionReview.ts'
import type { DeliveryOutcome, PushDevice, PushPayload } from '../_shared/webpush.ts'
import {
  type ApnsDeviceRow,
  daysUntil,
  evaluateHousehold,
  type HouseholdBundle,
  type LogRow,
  type NotifyEvalDeps,
  type PreferenceRow,
  runNotifyEval,
  type SubscriptionRow,
  type Trigger,
  upcomingJune30,
} from './eval.ts'

const NOW = new Date('2027-02-15T09:00:00Z')

/** A salary big enough to leave a comfortably positive buffer. */
const SALARY = {
  member_id: 'm-1',
  taxable: true,
  type: 'salary',
  schedule: 'fortnightly',
  amount_cents: 3_000_00,
  hourly_rate_cents: null,
  hours_per_period: null,
  interval_count: null,
  starts_on: null,
  ends_on: null,
  paid_on: null,
  attracts_super: true,
  one_off_tax_treatment: null,
  years_of_service: null,
  is_joint: false,
  member_split_percent: null,
} as const

/** An Up spending account; no owner is a joint one. */
function account(id: string, owner_member_id: string | null) {
  return { id, name: 'Spending', source: 'up', type: 'transaction', owner_member_id }
}

/**
 * A household in the black by default — a salary and its tax profile, no plan —
 * so a test of one trigger is not tripped by the buffer going negative on the
 * side.
 */
function bundle(overrides: Partial<HouseholdBundle> = {}): HouseholdBundle {
  return {
    inflows: [SALARY],
    taxProfiles: [{ member_id: 'm-1', residency: 'resident', has_private_hospital_cover: false }],
    contributions: [],
    helpDebts: [],
    deductions: [],
    members: [{ id: 'm-1', date_of_birth: null }],
    budgetLines: [],
    memberAllowances: [],
    savingsGoals: [],
    accountBalances: [],
    giftPurchases: [],
    transactions: [],
    accounts: [],
    giftTransactionDismissals: [],
    memberConnections: [],
    reviewTransactions: [],
    upHandles: [],
    upCategories: [],
    payeeCategories: [],
    payCycles: [],
    payAccountId: null,
    paySplits: [],
    savers: [],
    timeZone: 'Australia/Sydney',
    ...overrides,
  }
}

// ── evaluateHousehold: the four triggers ────────────────────────────────────

Deno.test('buffer_negative fires when the plan spends more than comes in', () => {
  const firings = evaluateHousehold(
    bundle({
      inflows: [],
      taxProfiles: [],
      budgetLines: [{
        id: 'line-1',
        name: 'Line',
        line_group: 'needs',
        amount_cents: 500_00,
        frequency: 'fortnightly',
        interval_count: null,
        goal_id: null,
      }],
    }),
    NOW,
  )
  assertEquals(firings.map((f) => f.trigger), ['buffer_negative'])
  assertEquals(firings[0].dedupeKey, '2027')
  assertEquals(firings[0].payload.url, '/summary')
  assert(firings[0].payload.body.includes('$500.00'))
})

Deno.test('buffer_negative states the shortfall for the pay cycle, on one dedupe key', () => {
  const payload = (cadence?: PlanPeriod, amountCents = 500_00) => {
    const [firing] = evaluateHousehold(
      bundle({
        inflows: [],
        taxProfiles: [],
        payCycles: cadence ? [{ valid_from: '1970-01-01', cadence, payday_anchor: null }] : [],
        budgetLines: [{
          id: 'line-1',
          name: 'Line',
          line_group: 'needs',
          amount_cents: amountCents,
          frequency: 'fortnightly',
          interval_count: null,
          goal_id: null,
        }],
      }),
      NOW,
    )
    assertEquals(firing.dedupeKey, '2027')
    return [firing.payload.title, firing.payload.body]
  }
  const fortnightly = [
    'Your fortnightly buffer has gone negative',
    "This fortnight's plan is $500.00 short of what comes in.",
  ]
  assertEquals(payload(), fortnightly)
  assertEquals(payload('fortnightly'), fortnightly)
  assertEquals(payload('weekly'), [
    'Your weekly buffer has gone negative',
    "This week's plan is $250.00 short of what comes in.",
  ])
  assertEquals(payload('monthly'), [
    'Your monthly buffer has gone negative',
    "This month's plan is $1,083.33 short of what comes in.",
  ])
})

Deno.test("buffer_negative keys on the year the household's day falls in, not UTC's", () => {
  const [firing] = evaluateHousehold(
    bundle({
      inflows: [],
      taxProfiles: [],
      budgetLines: [{
        id: 'line-1',
        name: 'Line',
        line_group: 'needs',
        amount_cents: 500_00,
        frequency: 'fortnightly',
        interval_count: null,
        goal_id: null,
      }],
    }),
    // 00:30 on 1 July in Sydney; still 30 June in UTC.
    new Date('2027-06-30T14:30:00Z'),
  )
  assertEquals(firing.dedupeKey, '2028')
})

Deno.test('buffer_negative does not fire when income covers the plan', () => {
  const firings = evaluateHousehold(
    bundle({
      inflows: [SALARY],
      taxProfiles: [{ member_id: 'm-1', residency: 'resident', has_private_hospital_cover: false }],
      budgetLines: [{
        id: 'line-1',
        name: 'Line',
        line_group: 'needs',
        amount_cents: 100_00,
        frequency: 'fortnightly',
        interval_count: null,
        goal_id: null,
      }],
    }),
    NOW,
  )
  assertEquals(firings, [])
})

Deno.test('a non-taxable inflow lifts available cash and clears the buffer', () => {
  const withReimbursement = evaluateHousehold(
    bundle({
      inflows: [{ ...SALARY, taxable: false, type: 'reimbursement', amount_cents: 800_00 }],
      budgetLines: [{
        id: 'line-1',
        name: 'Line',
        line_group: 'needs',
        amount_cents: 500_00,
        frequency: 'fortnightly',
        interval_count: null,
        goal_id: null,
      }],
    }),
    NOW,
  )
  assertEquals(withReimbursement, [])
})

Deno.test('goal_eta_slipped fires for a dated goal the contribution cannot reach in time', () => {
  const firings = evaluateHousehold(
    bundle({
      savingsGoals: [{
        id: 'g-1',
        name: 'House deposit',
        target_amount_cents: 100_000_00,
        current_balance_cents: 0,
        target_date: '2027-06-01',
        annual_interest_bps: null,
        linked_account_id: null,
        owner_member_id: null,
        managed_by: null,
      }],
      budgetLines: [{
        id: 'line-1',
        name: 'Line',
        line_group: 'savings',
        amount_cents: 100_00,
        frequency: 'fortnightly',
        interval_count: null,
        goal_id: 'g-1',
      }],
    }),
    NOW,
  )
  assertEquals(firings.map((f) => f.trigger), ['goal_eta_slipped'])
  assertEquals(firings[0].dedupeKey, 'g-1:2027-06-01')
  assert(firings[0].payload.body.includes('House deposit'))
})

Deno.test('goal_eta_slipped does not fire when the contribution reaches the target in time', () => {
  const firings = evaluateHousehold(
    bundle({
      savingsGoals: [{
        id: 'g-1',
        name: 'Holiday',
        target_amount_cents: 2_000_00,
        current_balance_cents: 1_000_00,
        target_date: '2028-01-01',
        annual_interest_bps: null,
        linked_account_id: null,
        owner_member_id: null,
        managed_by: null,
      }],
      budgetLines: [{
        id: 'line-1',
        name: 'Line',
        line_group: 'savings',
        amount_cents: 200_00,
        frequency: 'fortnightly',
        interval_count: null,
        goal_id: 'g-1',
      }],
    }),
    NOW,
  )
  assertEquals(firings, [])
})

Deno.test('goal_eta_slipped ignores an undated or already-met goal', () => {
  const firings = evaluateHousehold(
    bundle({
      savingsGoals: [
        {
          id: 'g-undated',
          name: 'Rainy day',
          target_amount_cents: 10_000_00,
          current_balance_cents: 0,
          target_date: null,
          annual_interest_bps: null,
          linked_account_id: null,
          owner_member_id: null,
          managed_by: null,
        },
        {
          id: 'g-met',
          name: 'Done',
          target_amount_cents: 1_000_00,
          current_balance_cents: 1_500_00,
          target_date: '2020-01-01',
          annual_interest_bps: null,
          linked_account_id: null,
          owner_member_id: null,
          managed_by: null,
        },
      ],
    }),
    NOW,
  )
  assertEquals(firings, [])
})

Deno.test('goal_eta_slipped reads a linked saver balance over the entered one', () => {
  const goal = {
    id: 'g-1',
    name: 'Car',
    target_amount_cents: 20_000_00,
    current_balance_cents: 0,
    target_date: '2027-08-01',
    annual_interest_bps: null,
    linked_account_id: 'acct-1',
    owner_member_id: null,
    managed_by: null,
  }
  const contributing = [{
    id: 'line-1',
    name: 'Line',
    line_group: 'savings',
    amount_cents: 100_00,
    frequency: 'fortnightly',
    interval_count: null,
    goal_id: 'g-1',
  }]
  const slipped = evaluateHousehold(
    bundle({ savingsGoals: [goal], budgetLines: contributing }),
    NOW,
  )
  assertEquals(slipped.map((f) => f.trigger), ['goal_eta_slipped'])
  const met = evaluateHousehold(
    bundle({
      savingsGoals: [goal],
      budgetLines: contributing,
      accountBalances: [{ account_id: 'acct-1', balance_cents: 20_000_00 }],
    }),
    NOW,
  )
  assertEquals(met, [])
})

Deno.test('goal_eta_slipped never fires for a Maybuy', () => {
  const goal = {
    id: 'g-1',
    name: 'Nintendo Switch OLED',
    target_amount_cents: 539_01,
    current_balance_cents: 0,
    target_date: '2027-01-12',
    annual_interest_bps: null,
    linked_account_id: 'acct-1',
    owner_member_id: 'm-1',
    managed_by: 'up',
    maybuy_status: 'active',
  }
  const budgetLines = [{
    id: 'line-1',
    name: 'Maybuy instalments',
    line_group: 'temporary',
    amount_cents: 1_00,
    frequency: 'fortnightly',
    interval_count: null,
    goal_id: 'g-1',
  }]
  assertEquals(evaluateHousehold(bundle({ savingsGoals: [goal], budgetLines }), NOW), [])
})

Deno.test('goal_eta_slipped for an owned Up goal waits for funding and reaches only its owner', () => {
  const goal = {
    id: 'g-1',
    name: 'Car',
    target_amount_cents: 20_000_00,
    current_balance_cents: 0,
    target_date: '2027-08-01',
    annual_interest_bps: null,
    linked_account_id: 'acct-1',
    owner_member_id: 'm-1',
    managed_by: 'up',
  }
  assertEquals(evaluateHousehold(bundle({ savingsGoals: [goal] }), NOW), [])

  const funded = evaluateHousehold(
    bundle({
      savingsGoals: [goal],
      budgetLines: [{
        id: 'line-1',
        name: 'Line',
        line_group: 'savings',
        amount_cents: 100_00,
        frequency: 'fortnightly',
        interval_count: null,
        goal_id: 'g-1',
      }],
    }),
    NOW,
  )
  assertEquals(funded.map((f) => f.visibleToMemberId), ['m-1'])
})

Deno.test('temporary_item_expiring fires inside the 14-day window only', () => {
  const soon = evaluateHousehold(
    bundle({
      budgetLines: [{
        id: 't-1',
        name: 'Car rego',
        line_group: 'temporary',
        amount_cents: 50_00,
        frequency: 'fortnightly',
        interval_count: null,
        goal_id: null,
        starts_on: '2027-01-01',
        retired_on: '2027-02-26',
      }],
    }),
    NOW,
  )
  assertEquals(soon.map((f) => f.trigger), ['temporary_item_expiring'])
  assertEquals(soon[0].dedupeKey, 't-1')

  const later = evaluateHousehold(
    bundle({
      budgetLines: [{
        id: 't-1',
        name: 'Car rego',
        line_group: 'temporary',
        amount_cents: 50_00,
        frequency: 'fortnightly',
        interval_count: null,
        goal_id: null,
        starts_on: '2027-01-01',
        retired_on: '2027-04-02',
      }],
    }),
    NOW,
  )
  assertEquals(later, [])
})

Deno.test('temporary_item_expiring holds until the line starts and stops after its last day', () => {
  const expiring = (startsOn: string, retiredOn: string) =>
    evaluateHousehold(
      bundle({
        budgetLines: [{
          id: 't-1',
          name: 'Car rego',
          line_group: 'temporary',
          amount_cents: 50_00,
          frequency: 'fortnightly',
          interval_count: null,
          goal_id: null,
          starts_on: startsOn,
          retired_on: retiredOn,
        }],
      }),
      NOW,
    ).map((firing) => firing.payload.body)
  const today = localIsoDate(NOW, 'Australia/Sydney')

  assertEquals(expiring(today, retiredOnAfter(today)), [
    `"Car rego" is set to end on ${today}.`,
  ])
  assertEquals(expiring('2027-01-01', today), [])
  assertEquals(expiring(retiredOnAfter(today), '2027-02-25'), [])
})

Deno.test('fy_boundary fires within 14 days of 30 June', () => {
  assertEquals(
    evaluateHousehold(bundle(), new Date('2027-06-20T00:00:00Z')).map((f) => f.trigger),
    [
      'fy_boundary',
    ],
  )
  assertEquals(evaluateHousehold(bundle(), new Date('2027-06-10T00:00:00Z')), [])
})

Deno.test('fy_boundary stops at midnight on 1 July in the household timezone, not UTC', () => {
  // 00:30 on 1 July in Sydney is still 30 June in UTC.
  const sydneyNewYear = new Date('2027-06-30T14:30:00Z')
  assertEquals(evaluateHousehold(bundle(), sydneyNewYear), [])
  assertEquals(
    evaluateHousehold(bundle({ timeZone: 'UTC' }), sydneyNewYear).map((f) => f.trigger),
    ['fy_boundary'],
  )
})

Deno.test('gift_purchase_unassigned fires for a recent purchase with no budget', () => {
  const purchase = {
    id: 'gp-1',
    amount_cents: 12_50,
    description: 'Wrapping paper',
    gift_budget_id: null,
    gift_discretionary_budget_id: null,
    transaction_id: null,
    created_at: '2027-02-14T00:00:00Z',
  }
  const firings = evaluateHousehold(bundle({ giftPurchases: [purchase] }), NOW)
  assertEquals(firings.map((f) => f.trigger), ['gift_purchase_unassigned'])
  assertEquals(firings[0].dedupeKey, 'gp-1')
  assertEquals(firings[0].payload.url, '/gifts')
  assert(firings[0].payload.body.includes('"Wrapping paper" ($12.50)'))
})

Deno.test('gift_purchase_unassigned skips assigned, stale, and ad hoc purchases', () => {
  const base = {
    amount_cents: 10_00,
    description: '',
    gift_budget_id: null,
    gift_discretionary_budget_id: null,
    transaction_id: null,
    created_at: '2027-02-14T00:00:00Z',
  }
  const firings = evaluateHousehold(
    bundle({
      giftPurchases: [
        { ...base, id: 'budgeted', gift_budget_id: 'gb-1' },
        { ...base, id: 'ad-hoc', gift_discretionary_budget_id: 'gd-1' },
        { ...base, id: 'stale', created_at: '2027-01-01T00:00:00Z' },
      ],
    }),
    NOW,
  )
  assertEquals(firings, [])
})

Deno.test('gift_purchase_unassigned names a purchase with no description generically', () => {
  const [firing] = evaluateHousehold(
    bundle({
      giftPurchases: [{
        id: 'gp-2',
        amount_cents: 5_00,
        description: '  ',
        gift_budget_id: null,
        gift_discretionary_budget_id: null,
        transaction_id: null,
        created_at: '2027-02-15T00:00:00Z',
      }],
    }),
    NOW,
  )
  assert(firing.payload.body.startsWith('A gift purchase ($5.00)'))
})

Deno.test('a split card payment notifies its unassigned portion and is no longer a candidate', () => {
  const portion = {
    gift_discretionary_budget_id: null,
    transaction_id: 'tx-split',
    created_at: '2027-02-14T00:00:00Z',
  }
  const firings = evaluateHousehold(
    bundle({
      giftPurchases: [
        {
          ...portion,
          id: 'gp-mum',
          amount_cents: 30_00,
          description: 'Scarf',
          gift_budget_id: 'gb-1',
        },
        {
          ...portion,
          id: 'gp-left',
          amount_cents: 15_00,
          description: 'Wrapping',
          gift_budget_id: null,
        },
      ],
      transactions: [{
        id: 'tx-split',
        account_id: 'a-1',
        description: 'Department store',
        amount_cents: -45_00,
        external_category: 'gifts-and-charity',
        external_category_since: '2027-02-14T00:00:00Z',
        posted_at: '2027-02-13T00:00:00Z',
      }],
      accounts: [account('a-1', null)],
    }),
    NOW,
  )
  assertEquals(firings.map((f) => [f.trigger, f.dedupeKey]), [[
    'gift_purchase_unassigned',
    'gp-left',
  ]])
  assert(firings[0].payload.body.includes('"Wrapping" ($15.00)'))
})

Deno.test('gift_candidate_new fires for a recent, unclaimed, undismissed transaction', () => {
  const firings = evaluateHousehold(
    bundle({
      transactions: [{
        id: 'tx-1',
        account_id: 'a-1',
        description: 'Flowers',
        amount_cents: -45_00,
        external_category: 'gifts-and-charity',
        external_category_since: '2027-02-14T00:00:00Z',
        posted_at: '2027-02-13T00:00:00Z',
      }],
      accounts: [account('a-1', null)],
    }),
    NOW,
  )
  assertEquals(firings.map((f) => f.trigger), ['gift_candidate_new'])
  assertEquals(firings[0].dedupeKey, 'tx-1')
  assertEquals(firings[0].visibleToMemberId, undefined)
  assertEquals(firings[0].payload.url, '/gifts')
  assertEquals(firings[0].payload.native, { category: 'gift_candidate', transactionId: 'tx-1' })
  assert(firings[0].payload.body.includes('"Flowers" ($45.00)'))
})

Deno.test('gift_candidate_new restricts an individually-owned account to its owner', () => {
  const [firing] = evaluateHousehold(
    bundle({
      transactions: [{
        id: 'tx-1',
        account_id: 'a-1',
        description: 'Flowers',
        amount_cents: -45_00,
        external_category: 'gifts-and-charity',
        external_category_since: '2027-02-14T00:00:00Z',
        posted_at: '2027-02-13T00:00:00Z',
      }],
      accounts: [account('a-1', 'm-1')],
    }),
    NOW,
  )
  assertEquals(firing.visibleToMemberId, 'm-1')
})

Deno.test('gift_candidate_new skips a non-gift category, a claimed transaction, a dismissal, a stale one, and a year-old purchase', () => {
  const base = {
    account_id: 'a-1',
    description: '',
    amount_cents: -10_00,
    external_category: 'gifts-and-charity',
    external_category_since: '2027-02-14T00:00:00Z',
    posted_at: '2027-02-13T00:00:00Z',
  }
  const firings = evaluateHousehold(
    bundle({
      transactions: [
        { ...base, id: 'other-category', external_category: 'clothing-and-accessories' },
        { ...base, id: 'claimed' },
        { ...base, id: 'dismissed' },
        { ...base, id: 'stale', external_category_since: '2027-01-01T00:00:00Z' },
        { ...base, id: 'old-purchase', posted_at: '2026-01-01T00:00:00Z' },
      ],
      giftPurchases: [{
        id: 'gp-1',
        amount_cents: 10_00,
        description: '',
        gift_budget_id: 'gb-1',
        gift_discretionary_budget_id: null,
        transaction_id: 'claimed',
        created_at: '2027-02-14T00:00:00Z',
      }],
      giftTransactionDismissals: [{ transaction_id: 'dismissed' }],
    }),
    NOW,
  )
  assertEquals(firings, [])
})

Deno.test('gift_candidate_new fires for an older row recategorised into gifts recently', () => {
  // The ledger landed it under another category weeks ago; the household moved it
  // to gifts in the Up app yesterday, which is when it became a candidate.
  const firings = evaluateHousehold(
    bundle({
      transactions: [{
        id: 'tx-3',
        account_id: 'a-1',
        description: 'Scarf',
        amount_cents: -30_00,
        external_category: 'gifts-and-charity',
        external_category_since: '2027-02-14T00:00:00Z',
        posted_at: '2026-12-20T00:00:00Z',
      }],
      accounts: [],
    }),
    NOW,
  )
  assertEquals(firings.map((f) => f.dedupeKey), ['tx-3'])
})

Deno.test('gift_candidate_new names a transaction with no description generically', () => {
  const [firing] = evaluateHousehold(
    bundle({
      transactions: [{
        id: 'tx-2',
        account_id: 'a-1',
        description: ' ',
        amount_cents: -5_00,
        external_category: 'gifts-and-charity',
        external_category_since: '2027-02-15T00:00:00Z',
        posted_at: '2027-02-13T00:00:00Z',
      }],
      accounts: [],
    }),
    NOW,
  )
  assert(firing.payload.body.startsWith('A transaction ($5.00)'))
})

Deno.test('up_disconnected fires once for a member whose Up token was rejected', () => {
  const firings = evaluateHousehold(
    bundle({
      memberConnections: [{ id: 'm-1', name: 'Alex', up_sync_failed_at: '2027-02-10T00:00:00Z' }],
    }),
    NOW,
  )
  assertEquals(firings.map((f) => f.trigger), ['up_disconnected'])
  assertEquals(firings[0].dedupeKey, 'm-1:2027-02-10T00:00:00Z')
  assertEquals(firings[0].payload.url, '/settings/connections')
  assert(firings[0].payload.body.includes("Alex's Up personal access token was rejected"))
})

Deno.test('up_disconnected does not fire for a member with no failure', () => {
  const firings = evaluateHousehold(
    bundle({
      memberConnections: [{ id: 'm-1', name: 'Alex', up_sync_failed_at: null }],
    }),
    NOW,
  )
  assertEquals(firings, [])
})

Deno.test('up_disconnected fires again as a fresh occurrence after a later, distinct failure', () => {
  const firstFiring = evaluateHousehold(
    bundle({
      memberConnections: [{ id: 'm-1', name: 'Alex', up_sync_failed_at: '2027-01-01T00:00:00Z' }],
    }),
    NOW,
  )[0]
  const secondFiring = evaluateHousehold(
    bundle({
      memberConnections: [{ id: 'm-1', name: 'Alex', up_sync_failed_at: '2027-02-10T00:00:00Z' }],
    }),
    NOW,
  )[0]
  assertEquals(firstFiring.dedupeKey === secondFiring.dedupeKey, false)
})

// ── transaction_review: the backstop ──────────────────────────────────────

/** A categorisable Up purchase first seen an hour before `NOW`. */
function reviewTransaction(overrides: Partial<ReviewTransactionRow> = {}): ReviewTransactionRow {
  return {
    id: 'tx-r',
    account_id: 'a-1',
    description: 'Myer',
    amount_cents: -42_10,
    posted_at: '2027-02-15T07:30:00Z',
    created_at: '2027-02-15T08:00:00Z',
    is_categorizable: true,
    reviewed_at: null,
    external_category: 'clothing-and-accessories',
    performing_customer_name: '$alex',
    ...overrides,
  }
}

Deno.test('transaction_review fires for the owner of an individual account', () => {
  const firings = evaluateHousehold(
    bundle({
      accounts: [account('a-1', 'm-1')],
      reviewTransactions: [reviewTransaction()],
      upCategories: [{ id: 'clothing-and-accessories', name: 'Clothing & Accessories' }],
    }),
    NOW,
  ).filter((firing) => firing.trigger === 'transaction_review')
  assertEquals(firings, [{
    trigger: 'transaction_review',
    dedupeKey: 'tx-r',
    visibleToMemberId: 'm-1',
    payload: {
      title: 'Myer · $42.10',
      body: 'Clothing & Accessories — right category?',
      url: '/transactions/review?id=tx-r',
      native: { category: 'transaction_review', transactionId: 'tx-r' },
    },
  }])
})

Deno.test('transaction_review suggests the other categories its payee has had', () => {
  const [firing] = evaluateHousehold(
    bundle({
      accounts: [account('a-1', 'm-1')],
      reviewTransactions: [reviewTransaction()],
      upCategories: [
        { id: 'clothing-and-accessories', name: 'Clothing & Accessories' },
        { id: 'hobbies', name: 'Hobbies' },
        { id: 'pets', name: 'Pets' },
      ],
      payeeCategories: ['hobbies', 'pets'].map((external_category) => ({
        payee: 'myer',
        account_id: 'a-1',
        external_category,
        uses: 1,
        last_used_at: '2027-02-01T00:00:00Z',
      })),
    }),
    NOW,
  ).filter((firing) => firing.trigger === 'transaction_review')
  assertEquals(firing.payload.body, 'Clothing & Accessories — or Hobbies or Pets?')
})

Deno.test('transaction_review skips a transaction a gift purchase already links', () => {
  const firings = evaluateHousehold(
    bundle({
      accounts: [account('a-1', 'm-1')],
      reviewTransactions: [reviewTransaction()],
      giftPurchases: [{
        id: 'gp-1',
        amount_cents: 42_10,
        description: 'Myer',
        gift_budget_id: 'gb-1',
        gift_discretionary_budget_id: null,
        transaction_id: 'tx-r',
        created_at: '2027-02-15T08:30:00Z',
      }],
    }),
    NOW,
  )
  assert(!firings.some((firing) => firing.trigger === 'transaction_review'))
})

Deno.test('transaction_review on a joint account goes only to the matched purchaser', () => {
  const firings = evaluateHousehold(
    bundle({
      accounts: [account('a-1', null)],
      memberConnections: [
        { id: 'm-1', name: 'Alex', up_sync_failed_at: null },
        { id: 'm-2', name: 'Sam', up_sync_failed_at: null },
      ],
      upHandles: [{ member_id: 'm-1', handle: '$alex' }, { member_id: 'm-2', handle: '$sam' }],
      reviewTransactions: [reviewTransaction()],
    }),
    NOW,
  ).filter((firing) => firing.trigger === 'transaction_review')
  assertEquals(firings.map((firing) => firing.visibleToMemberId), ['m-1'])
})

// ── helpers ────────────────────────────────────────────────────────────────

Deno.test('daysUntil and upcomingJune30 count whole days between ISO dates', () => {
  assertEquals(daysUntil('2027-02-15', '2027-02-20'), 5)
  assertEquals(daysUntil('2027-07-01', '2027-06-30'), -1)
  assertEquals(upcomingJune30('2027-03-01'), '2027-06-30')
  assertEquals(upcomingJune30('2027-08-01'), '2028-06-30')
  assertEquals(upcomingJune30('2027-06-30'), '2027-06-30')
})

// ── runNotifyEval: orchestration ───────────────────────────────────────────

function device(id: string): PushDevice {
  return { id, endpoint: `https://push.example/${id}`, p256dh: `p-${id}`, auth: `a-${id}` }
}

function subscription(id: string, memberId: string): SubscriptionRow {
  return { ...device(id), member_id: memberId }
}

function apnsDevice(id: string, memberId: string): ApnsDeviceRow {
  return { id, member_id: memberId, token: `tok-${id}`, environment: 'production' }
}

/** A household whose only firing is the expiring temporary item `t-1`. */
function tempItemBundle(): HouseholdBundle {
  return bundle({
    budgetLines: [{
      id: 't-1',
      name: 'Rego',
      line_group: 'temporary',
      amount_cents: 50_00,
      frequency: 'fortnightly',
      interval_count: null,
      goal_id: null,
      starts_on: '2027-01-01',
      retired_on: '2027-02-21',
    }],
  })
}

interface Recorded {
  sent: Array<{ endpoint: string; payload: PushPayload }>
  sentApns: Array<{ token: string; payload: PushPayload }>
  logged: Array<{ memberId: string; trigger: Trigger; dedupeKey: string }>
  pruned: string[]
  prunedApns: string[]
}

function deps(
  overrides: Partial<NotifyEvalDeps> = {},
  recorded: Recorded = { sent: [], sentApns: [], logged: [], pruned: [], prunedApns: [] },
): { deps: NotifyEvalDeps; recorded: Recorded } {
  const base: NotifyEvalDeps = {
    now: () => NOW,
    loadHouseholdIds: () => Promise.resolve(['h-1']),
    loadBundle: () => Promise.resolve(tempItemBundle()),
    loadSubscriptions: () => Promise.resolve([subscription('d-1', 'm-1')]),
    loadApnsDevices: () => Promise.resolve([]),
    loadPreferences: () => Promise.resolve([]),
    loadRecentLog: () => Promise.resolve([]),
    sendPush: (dev, payload): Promise<DeliveryOutcome> => {
      recorded.sent.push({ endpoint: dev.endpoint, payload })
      return Promise.resolve({ delivered: true })
    },
    sendApns: (dev, payload): Promise<DeliveryOutcome> => {
      recorded.sentApns.push({ token: dev.token, payload })
      return Promise.resolve({ delivered: true })
    },
    prune: (ids) => {
      recorded.pruned.push(...ids)
      return Promise.resolve()
    },
    pruneApns: (ids) => {
      recorded.prunedApns.push(...ids)
      return Promise.resolve()
    },
    recordLog: ({ memberId, trigger, dedupeKey }) => {
      recorded.logged.push({ memberId, trigger, dedupeKey })
      return Promise.resolve()
    },
    ...overrides,
  }
  return { deps: base, recorded }
}

Deno.test('runNotifyEval sends a firing to every device and logs it once', async () => {
  const { deps: d, recorded } = deps({
    loadSubscriptions: () =>
      Promise.resolve([subscription('d-1', 'm-1'), subscription('d-2', 'm-1')]),
  })
  const summary = await runNotifyEval(d)

  assertEquals(recorded.sent.map((s) => s.endpoint), [
    'https://push.example/d-1',
    'https://push.example/d-2',
  ])
  assertEquals(recorded.logged, [{
    memberId: 'm-1',
    trigger: 'temporary_item_expiring',
    dedupeKey: 't-1',
  }])
  assertEquals(summary.notified, 1)
  assertEquals(summary.sent, 2)
  assertEquals(summary.firings, 1)
})

Deno.test('runNotifyEval restricts a visibleToMemberId firing to its owner', async () => {
  const { deps: d, recorded } = deps({
    loadBundle: () =>
      Promise.resolve(bundle({
        transactions: [{
          id: 'tx-1',
          account_id: 'a-1',
          description: 'Flowers',
          amount_cents: -45_00,
          external_category: 'gifts-and-charity',
          external_category_since: '2027-02-14T00:00:00Z',
          posted_at: '2027-02-13T00:00:00Z',
        }],
        accounts: [account('a-1', 'm-1')],
      })),
    loadSubscriptions: () =>
      Promise.resolve([subscription('d-1', 'm-1'), subscription('d-2', 'm-2')]),
  })
  const summary = await runNotifyEval(d)

  assertEquals(recorded.sent.map((s) => s.endpoint), ['https://push.example/d-1'])
  assertEquals(recorded.logged, [{
    memberId: 'm-1',
    trigger: 'gift_candidate_new',
    dedupeKey: 'tx-1',
  }])
  assertEquals(summary.notified, 1)
})

Deno.test('runNotifyEval skips a member who turned the trigger off', async () => {
  const prefs: PreferenceRow[] = [
    { member_id: 'm-1', trigger: 'temporary_item_expiring', enabled: false },
  ]
  const { deps: d, recorded } = deps({ loadPreferences: () => Promise.resolve(prefs) })
  const summary = await runNotifyEval(d)

  assertEquals(recorded.sent, [])
  assertEquals(recorded.logged, [])
  assertEquals(summary.skipped, 1)
})

Deno.test('runNotifyEval skips a firing already in the dedupe log', async () => {
  const log: LogRow[] = [
    {
      member_id: 'm-1',
      trigger: 'temporary_item_expiring',
      dedupe_key: 't-1',
      sent_at: '2020-01-01T00:00:00Z',
    },
  ]
  const { deps: d, recorded } = deps({ loadRecentLog: () => Promise.resolve(log) })
  const summary = await runNotifyEval(d)

  assertEquals(recorded.sent, [])
  assertEquals(summary.skipped, 1)
})

Deno.test('runNotifyEval re-notifies a stale buffer warning but not a fresh one', async () => {
  const bufferBundle = bundle({
    inflows: [],
    taxProfiles: [],
    budgetLines: [{
      id: 'line-1',
      name: 'Line',
      line_group: 'needs',
      amount_cents: 500_00,
      frequency: 'fortnightly',
      interval_count: null,
      goal_id: null,
    }],
  })
  const fresh: LogRow[] = [
    {
      member_id: 'm-1',
      trigger: 'buffer_negative',
      dedupe_key: '2027',
      sent_at: '2027-02-10T00:00:00Z',
    },
  ]
  const stale: LogRow[] = [
    {
      member_id: 'm-1',
      trigger: 'buffer_negative',
      dedupe_key: '2027',
      sent_at: '2027-01-01T00:00:00Z',
    },
  ]

  const freshRun = deps({
    loadBundle: () => Promise.resolve(bufferBundle),
    loadRecentLog: () => Promise.resolve(fresh),
  })
  await runNotifyEval(freshRun.deps)
  assertEquals(freshRun.recorded.sent, [])

  const staleRun = deps({
    loadBundle: () => Promise.resolve(bufferBundle),
    loadRecentLog: () => Promise.resolve(stale),
  })
  await runNotifyEval(staleRun.deps)
  assertEquals(staleRun.recorded.logged, [{
    memberId: 'm-1',
    trigger: 'buffer_negative',
    dedupeKey: '2027',
  }])
})

Deno.test('runNotifyEval prunes a device the push service reports gone', async () => {
  const { deps: d, recorded } = deps({
    loadSubscriptions: () =>
      Promise.resolve([subscription('d-1', 'm-1'), subscription('d-2', 'm-1')]),
    sendPush: (dev) =>
      Promise.resolve(
        dev.id === 'd-2' ? { delivered: false, gone: true } : { delivered: true },
      ),
  })
  const summary = await runNotifyEval(d)

  assertEquals(recorded.pruned, ['d-2'])
  assertEquals(summary.pruned, 1)
  assertEquals(summary.sent, 1)
  // One device still took it, so the notification is logged.
  assertEquals(recorded.logged.length, 1)
})

Deno.test('runNotifyEval does not log when every device fails transiently', async () => {
  const { deps: d, recorded } = deps({
    sendPush: () => Promise.resolve({ delivered: false, gone: false }),
  })
  const summary = await runNotifyEval(d)

  assertEquals(recorded.logged, [])
  assertEquals(summary.failed, 1)
  assertEquals(summary.notified, 0)
})

Deno.test('runNotifyEval does nothing for a household with no devices', async () => {
  const { deps: d, recorded } = deps({ loadSubscriptions: () => Promise.resolve([]) })
  const summary = await runNotifyEval(d)

  assertEquals(recorded.sent, [])
  assertEquals(summary.firings, 1)
  assertEquals(summary.notified, 0)
})

Deno.test('runNotifyEval reports a household with no firing and moves on', async () => {
  const { deps: d, recorded } = deps({ loadBundle: () => Promise.resolve(bundle()) })
  const summary = await runNotifyEval(d)

  assertEquals(summary, {
    households: 1,
    firings: 0,
    notified: 0,
    sent: 0,
    pruned: 0,
    skipped: 0,
    failed: 0,
  })
  assertEquals(recorded.sent, [])
})

Deno.test('runNotifyEval notifies a member who has only an APNs device', async () => {
  const { deps: d, recorded } = deps({
    loadSubscriptions: () => Promise.resolve([]),
    loadApnsDevices: () => Promise.resolve([apnsDevice('a-1', 'm-1')]),
  })
  const summary = await runNotifyEval(d)

  assertEquals(recorded.sent, [])
  assertEquals(recorded.sentApns.map((s) => s.token), ['tok-a-1'])
  assertEquals(recorded.sentApns[0].payload.url, '/budget')
  assertEquals(recorded.logged.length, 1)
  assertEquals(summary.notified, 1)
  assertEquals(summary.sent, 1)
})

Deno.test("runNotifyEval delivers to a member's web and APNs devices but logs once", async () => {
  const { deps: d, recorded } = deps({
    loadApnsDevices: () => Promise.resolve([apnsDevice('a-1', 'm-1')]),
  })
  const summary = await runNotifyEval(d)

  assertEquals(recorded.sent.length, 1)
  assertEquals(recorded.sentApns.length, 1)
  assertEquals(recorded.logged.length, 1)
  assertEquals(summary.sent, 2)
  assertEquals(summary.notified, 1)
})

Deno.test('runNotifyEval skips APNs devices for a member who turned the trigger off', async () => {
  const { deps: d, recorded } = deps({
    loadSubscriptions: () => Promise.resolve([]),
    loadApnsDevices: () => Promise.resolve([apnsDevice('a-1', 'm-1')]),
    loadPreferences: () =>
      Promise.resolve([{ member_id: 'm-1', trigger: 'temporary_item_expiring', enabled: false }]),
  })
  const summary = await runNotifyEval(d)

  assertEquals(recorded.sentApns, [])
  assertEquals(summary.skipped, 1)
})

Deno.test('runNotifyEval skips an APNs-only member already in the dedupe log', async () => {
  const { deps: d, recorded } = deps({
    loadSubscriptions: () => Promise.resolve([]),
    loadApnsDevices: () => Promise.resolve([apnsDevice('a-1', 'm-1')]),
    loadRecentLog: () =>
      Promise.resolve([{
        member_id: 'm-1',
        trigger: 'temporary_item_expiring',
        dedupe_key: 't-1',
        sent_at: '2020-01-01T00:00:00Z',
      }]),
  })
  await runNotifyEval(d)

  assertEquals(recorded.sentApns, [])
})

Deno.test('runNotifyEval prunes an APNs device APNs reports dead, from the APNs table', async () => {
  const { deps: d, recorded } = deps({
    loadApnsDevices: () => Promise.resolve([apnsDevice('a-1', 'm-1'), apnsDevice('a-2', 'm-1')]),
    sendApns: (dev) =>
      Promise.resolve(
        dev.id === 'a-2' ? { delivered: false, gone: true } : { delivered: true },
      ),
  })
  const summary = await runNotifyEval(d)

  assertEquals(recorded.prunedApns, ['a-2'])
  assertEquals(recorded.pruned, [])
  assertEquals(summary.pruned, 1)
})

Deno.test('runNotifyEval does not log when the only APNs device fails transiently', async () => {
  const { deps: d, recorded } = deps({
    loadSubscriptions: () => Promise.resolve([]),
    loadApnsDevices: () => Promise.resolve([apnsDevice('a-1', 'm-1')]),
    sendApns: () => Promise.resolve({ delivered: false, gone: false }),
  })
  const summary = await runNotifyEval(d)

  assertEquals(recorded.logged, [])
  assertEquals(summary.failed, 1)
  assertEquals(summary.notified, 0)
})
