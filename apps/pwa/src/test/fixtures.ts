import { vi } from 'vitest'
import type { GiftSplitSupport } from '../components/GiftSplitForm'
import type { AccountDirectoryEntry } from '../hooks/useAccountDirectory'
import type { Account } from '../hooks/useAccounts'
import type { ActualSpend } from '../hooks/useActualSpend'
import type { BudgetLine } from '../hooks/useBudgetLines'
import type { GiftDiscretionaryBudget, GiftPurchase } from '../hooks/useGifts'
import type { Goal } from '../hooks/useGoals'
import type { Inflow } from '../hooks/useInflows'
import type { MemberAllowance } from '../hooks/useMemberAllowances'
import type { Member } from '../hooks/useMembers'
import type { UsePayCycleResult } from '../hooks/usePayCycle'
import type { PayslipLineRow } from '../hooks/usePayslipLines'
import type { PayslipRow } from '../hooks/usePayslips'
import type { Saver } from '../hooks/useSavers'
import type { TaxProfile } from '../hooks/useTaxProfiles'
import type { WishlistItem } from '../hooks/useWishlist'
import {
  spendChoices,
  type CountsToward,
  type CurrentSpendRule,
  type SpendTargets,
} from '../lib/countsToward'
import {
  GIFT_TRANSACTION_CATEGORY,
  type GiftTransaction,
  type GiftTransactionDismissal,
} from '../lib/giftCandidates'
import { allPeriods, budgetSpendPeriods, periodKey, targetSpend } from '../lib/spend'
import type { ReviewTransaction } from '../lib/transactionReview'

/** Builds a household member row, overriding any field a test cares about. */
export function makeMember(overrides: Partial<Member> = {}): Member {
  return {
    id: 'm1',
    household_id: 'h1',
    name: 'Will',
    email: null,
    date_of_birth: null,
    user_id: 'u1',
    up_connected_at: null,
    backfill_review_answered_at: null,
    up_history_start: null,
    up_sync_failed_at: null,
    created_at: '',
    updated_at: '',
    ...overrides,
  }
}

/** Builds an inflow row, defaulting to a fortnightly taxable salary. */
export function makeInflow(overrides: Partial<Inflow> = {}): Inflow {
  return {
    id: 'i1',
    household_id: 'h1',
    member_id: 'm1',
    name: 'Day job',
    taxable: true,
    attracts_super: true,
    type: 'salary',
    schedule: 'fortnightly',
    interval_count: null,
    pay_schedule: null,
    pay_interval_count: null,
    arrives_every_pay_period: true,
    amount_cents: 5_000_00,
    hourly_rate_cents: null,
    hours_per_period: null,
    starts_on: null,
    ends_on: null,
    pay_anchor_date: null,
    paid_on: null,
    one_off_tax_treatment: null,
    years_of_service: null,
    is_joint: false,
    member_split_percent: null,
    created_at: '',
    updated_at: '',
    ...overrides,
  }
}

/**
 * Builds a ONE-OFF inflow row: a taxable severance paid on a single date, with no
 * cadence and none of the machinery a cadence needs, exactly as the database's
 * one-off shape check requires.
 */
export function makeOneOffInflow(overrides: Partial<Inflow> = {}): Inflow {
  return makeInflow({
    id: 'i-oneoff',
    name: 'Severance',
    schedule: null,
    paid_on: '2026-09-12',
    one_off_tax_treatment: 'ordinary',
    amount_cents: 40_000_00,
    ...overrides,
  })
}

/** Builds a payslip row for one fortnight of the default inflow's pay. */
export function makePayslip(overrides: Partial<PayslipRow> = {}): PayslipRow {
  return {
    id: 'ps1',
    household_id: 'h1',
    member_id: 'm1',
    financial_year: 2027,
    period_start: '2026-07-01',
    period_end: '2026-07-14',
    paid_on: '2026-07-15',
    gross_cents: 5_000_00,
    tax_withheld_cents: 1_000_00,
    super_cents: 600_00,
    net_cents: 4_000_00,
    salary_sacrifice_cents: null,
    ytd_gross_cents: null,
    ytd_tax_withheld_cents: null,
    ytd_super_cents: null,
    file_path: null,
    note: null,
    created_at: '',
    updated_at: '',
    ...overrides,
  }
}

/** Builds a payslip earnings line, defaulting to the default slip's salary line. */
export function makePayslipLine(overrides: Partial<PayslipLineRow> = {}): PayslipLineRow {
  return {
    id: 'pl1',
    household_id: 'h1',
    payslip_id: 'ps1',
    kind: 'earning',
    source_inflow_id: 'i1',
    tax_component: null,
    label: 'Ordinary Hours',
    amount_cents: 5_000_00,
    attracts_super: true,
    created_at: '',
    updated_at: '',
    ...overrides,
  }
}

/**
 * Builds a payslip tax line, defaulting to the PAYG component. A tax line names
 * no inflow and carries no super decision, exactly as the stored line's pairing
 * check constraint requires.
 */
export function makePayslipTaxLine(overrides: Partial<PayslipLineRow> = {}): PayslipLineRow {
  return makePayslipLine({
    id: 'pt1',
    kind: 'tax',
    source_inflow_id: null,
    tax_component: 'payg',
    label: 'PAYG',
    amount_cents: 1_000_00,
    attracts_super: null,
    ...overrides,
  })
}

/** Builds a `tax_profile` row: a resident with no private hospital cover. */
export function makeTaxProfile(overrides: Partial<TaxProfile> = {}): TaxProfile {
  return {
    id: 'tp1',
    household_id: 'h1',
    member_id: 'm1',
    financial_year: 2027,
    residency: 'resident',
    has_private_hospital_cover: false,
    created_at: '',
    updated_at: '',
    ...overrides,
  }
}

/** Builds a savings-goal row with a manual balance and no linked saver. */
export function makeGoal(overrides: Partial<Goal> = {}): Goal {
  return {
    id: 'g1',
    household_id: 'h1',
    name: 'Goal',
    target_amount_cents: 1_000_000,
    target_date: null,
    current_balance_cents: 0,
    linked_account_id: null,
    annual_interest_bps: null,
    queue_position: null,
    planned_contribution_cents: null,
    managed_by: null,
    maybuy_status: null,
    instalment_cents: null,
    instalment_frequency: null,
    owner_member_id: null,
    created_at: '',
    updated_at: '',
    ...overrides,
  }
}

/** Builds an active Up Maybuy: $539.01 at $134.75 a fortnight, the last on 12 Jan 2027. */
export function makeMaybuy(overrides: Partial<Goal> = {}): Goal {
  return makeGoal({
    id: 'maybuy',
    name: 'Nintendo Switch OLED',
    target_amount_cents: 539_01,
    target_date: '2027-01-12',
    managed_by: 'up',
    owner_member_id: 'm1',
    maybuy_status: 'active',
    instalment_cents: 134_75,
    instalment_frequency: 'fortnightly',
    ...overrides,
  })
}

/** Builds the Temporary line Up keeps for `makeMaybuy`'s instalments. */
export function makeInstalmentLine(overrides: Partial<BudgetLine> = {}): BudgetLine {
  return makeBudgetLine({
    id: 'instalments',
    line_group: 'temporary',
    name: 'Maybuy instalments',
    amount_cents: 134_75,
    goal_id: 'maybuy',
    retired_on: '2027-01-13',
    managed_by: 'up',
    ...overrides,
  })
}

/** Builds an accounts row for a synced Up saver. */
export const makeSaver = (overrides: Partial<Saver> = {}): Saver => makeAccount(overrides)

/** Builds an `accounts_with_balance` row, defaulting to a joint Up saver. */
export function makeAccount(overrides: Partial<Account> = {}): Account {
  return {
    id: 'a1',
    household_id: 'h1',
    owner_member_id: null,
    name: 'Up Saver',
    type: 'savings',
    source: 'up',
    external_id: 'up-a1',
    source_name: null,
    institution_name: null,
    balance_cents: 0,
    currency: 'AUD',
    exclude_from_net_worth: false,
    deleted_from_source_at: null,
    created_at: '',
    updated_at: '',
    ...overrides,
  }
}

/** Builds an `account_directory` identity row (no balance). */
export function makeAccountDirectoryEntry(
  overrides: Partial<AccountDirectoryEntry> = {},
): AccountDirectoryEntry {
  return {
    id: 'a1',
    owner_member_id: null,
    name: 'Up Saver',
    type: 'savings',
    source: 'up',
    deleted_from_source_at: null,
    ...overrides,
  }
}

/** Builds a member-allowance row, defaulting to a $200 fortnightly allowance for member `m1`. */
export function makeMemberAllowance(overrides: Partial<MemberAllowance> = {}): MemberAllowance {
  return {
    id: 'al1',
    household_id: 'h1',
    member_id: 'm1',
    amount_cents: 200_00,
    frequency: 'fortnightly',
    interval_count: null,
    destination_account_id: null,
    remainder_budget_line_id: null,
    created_at: '',
    updated_at: '',
    ...overrides,
  }
}

/** Builds a budget-line row, defaulting to a fortnightly savings line. */
export function makeBudgetLine(overrides: Partial<BudgetLine> = {}): BudgetLine {
  return {
    id: Math.random().toString(),
    starts_on: '2026-01-01',
    retired_on: null,
    household_id: 'h1',
    line_group: 'savings',
    name: 'Line',
    amount_cents: 50_000,
    frequency: 'fortnightly',
    interval_count: null,
    goal_id: null,
    destination_account_id: null,
    breakdown_id: null,
    gift_recipient_member_id: null,
    is_gift_line: false,
    managed_by: null,
    management_url: null,
    foreign_currency: null,
    foreign_amount_cents: null,
    allowance_member_id: null,
    created_at: '',
    updated_at: '',
    ...overrides,
  }
}

/** Builds a gift-purchase row, defaulting to a hand-entered, budget-linked (unlinked to Up) purchase. */
export function makeGiftPurchase(overrides: Partial<GiftPurchase> = {}): GiftPurchase {
  return {
    id: 'p1',
    household_id: 'h1',
    gift_budget_id: 'b1',
    gift_discretionary_budget_id: null,
    recipient_id: null,
    amount_cents: 30_00,
    description: 'Book',
    purchased_on: '2026-11-01',
    transaction_id: null,
    created_at: '',
    updated_at: '',
    ...overrides,
  }
}

/** Builds what a purchase row needs to split its purchase: nothing to split against by default. */
export function makeGiftSplitSupport(overrides: Partial<GiftSplitSupport> = {}): GiftSplitSupport {
  return {
    purchases: [],
    budgets: [],
    recipientChoices: [],
    recipients: [],
    discretionaryBudgetId: null,
    onSplit: async () => {},
    ...overrides,
  }
}

/** Builds the household's discretionary gift buffer row. */
export function makeGiftDiscretionaryBudget(
  overrides: Partial<GiftDiscretionaryBudget> = {},
): GiftDiscretionaryBudget {
  return {
    id: 'gdb1',
    household_id: 'h1',
    budgeted_amount_cents: 100_00,
    created_at: '',
    updated_at: '',
    ...overrides,
  }
}

/** Builds a synced Up gift-category transaction: settled, and signed negative as a debit. */
export function makeGiftTransaction(overrides: Partial<GiftTransaction> = {}): GiftTransaction {
  return {
    id: 't1',
    household_id: 'h1',
    account_id: 'a1',
    member_id: 'm1',
    category_id: null,
    posted_at: '2026-11-20T02:30:00+00:00',
    amount_cents: -45_00,
    description: 'Bookshop',
    notes: null,
    kind: 'expense',
    status: 'settled',
    source: 'up',
    external_id: 'up-t1',
    external_category: GIFT_TRANSACTION_CATEGORY,
    external_category_since: '',
    external_parent_category: 'good-life',
    is_categorizable: true,
    transaction_type: 'Purchase',
    deep_link_url: null,
    up_message: null,
    up_note: null,
    performing_customer_name: null,
    reviewed_at: null,
    reviewed_by_member_id: null,
    category_flagged_wrong_at: null,
    category_flagged_wrong_by_member_id: null,
    covered_from_account_id: null,
    created_at: '',
    updated_at: '',
    ...overrides,
  }
}

/** Builds a "not a gift" dismissal for a synced gift transaction. */
export function makeGiftTransactionDismissal(
  overrides: Partial<GiftTransactionDismissal> = {},
): GiftTransactionDismissal {
  return {
    id: 'd1',
    household_id: 'h1',
    transaction_id: 't1',
    created_at: '',
    updated_at: '',
    ...overrides,
  }
}

/** Builds a wishlist item, defaulting to an untagged aspirational purchase. */
export function makeWishlistItem(overrides: Partial<WishlistItem> = {}): WishlistItem {
  return {
    id: 'w1',
    household_id: 'h1',
    name: 'Espresso machine',
    amount_cents: 1_200_00,
    member_id: null,
    note: null,
    created_at: '',
    updated_at: '',
    ...overrides,
  }
}

/** Builds a transaction as the review and transaction list screens read it. */
export function makeReviewTransaction(
  overrides: Partial<ReviewTransaction> = {},
): ReviewTransaction {
  return {
    id: 't1',
    account_id: 'a1',
    member_id: 'm1',
    amount_cents: -42_50,
    description: 'Cafe Lune',
    posted_at: '2026-11-20T02:30:00+00:00',
    kind: 'expense',
    status: 'settled',
    external_category: 'restaurants-and-cafes',
    external_parent_category: 'good-life',
    deep_link_url: 'up://transaction/up-t1',
    is_categorizable: true,
    performing_customer_name: null,
    up_message: null,
    up_note: null,
    notes: null,
    reviewed_at: null,
    category_flagged_wrong_at: null,
    covered_from_account_id: null,
    ...overrides,
  }
}

/** Builds the Budget screen's actual spend over the fortnight of 12 Nov 2026, $120 on `l1` and $45.10 pending Not budgeted. */
export function makeActualSpend(overrides: Partial<ActualSpend> = {}): ActualSpend {
  const periods = budgetSpendPeriods(
    'pay-cycle',
    { periodStart: '2026-11-12', periodEnd: '2026-11-25' },
    '2026-11-20',
  )
  const spend = targetSpend([
    {
      target_kind: 'budget_line',
      budget_line_id: 'l1',
      allowance_member_id: null,
      status: 'settled',
      spent_cents: 120_00,
    },
    {
      target_kind: 'not_budgeted',
      budget_line_id: null,
      allowance_member_id: null,
      status: 'pending',
      spent_cents: 45_10,
    },
  ])
  return {
    today: '2026-11-20',
    range: 'pay-cycle',
    cadence: 'fortnightly',
    periods,
    byPeriod: new Map(allPeriods(periods).map((period) => [periodKey(period), spend])),
    failed: false,
    isCurrent: true,
    previous: vi.fn(),
    next: vi.fn(),
    reload: vi.fn(),
    ...overrides,
  }
}

/** Builds the spend targets member `m1` sees: Groceries (Needs) and Rent (Needs, retired 1 Nov 2026), and their allowance. */
export function makeSpendTargets(overrides: Partial<SpendTargets> = {}): SpendTargets {
  return {
    lines: [
      makeBudgetLine({ id: 'l1', name: 'Groceries', line_group: 'needs' }),
      makeBudgetLine({ id: 'l2', name: 'Rent', line_group: 'needs', retired_on: '2026-11-01' }),
    ],
    allowances: [makeMemberAllowance()],
    members: [makeMember(), makeMember({ id: 'm2', name: 'Ada', user_id: 'u2' })],
    currentMemberId: 'm1',
    ...overrides,
  }
}

/** Builds a live spend rule with no conditions set, sending spend to `l1`. */
export function makeSpendRule(overrides: Partial<CurrentSpendRule> = {}): CurrentSpendRule {
  return {
    id: 'r1',
    household_id: 'h1',
    target_kind: 'budget_line',
    budget_line_id: 'l1',
    allowance_member_id: null,
    description_pattern: null,
    description_match: null,
    up_category_ids: null,
    account_ids: null,
    amount_cents: null,
    amount_min_cents: null,
    amount_max_cents: null,
    text_pattern: null,
    sort_order: 0,
    version: 1,
    valid_from: null,
    first_valid_from: null,
    created_at: null,
    ...overrides,
  }
}

/** Builds where a transaction counts: Groceries by default, posted 20 Nov 2026. */
export function makeCountsToward(overrides: Partial<CountsToward> = {}): CountsToward {
  return {
    name: 'Groceries',
    reason: 'By default',
    pending: false,
    isChosen: false,
    current: { kind: 'budget_line', id: 'l1' },
    choices: spendChoices(makeSpendTargets(), '2026-11-20'),
    postedOn: '2026-11-20',
    prompt: null,
    ...overrides,
  }
}

/** Builds the pay cycle hook's result: a loaded fortnightly cycle with no payday, on 20 Nov 2026. */
export function makePayCycle(overrides: Partial<UsePayCycleResult> = {}): UsePayCycleResult {
  return {
    loaded: true,
    today: '2026-11-20',
    cadence: 'fortnightly',
    nextPayday: null,
    nextPay: { day: '2026-11-20', cadence: 'fortnightly', payday: null },
    pending: null,
    change: vi.fn(() => Promise.resolve()),
    cancelPending: vi.fn(() => Promise.resolve()),
    offer: null,
    offerFor: vi.fn(),
    dismissOffer: vi.fn(),
    ...overrides,
  }
}
