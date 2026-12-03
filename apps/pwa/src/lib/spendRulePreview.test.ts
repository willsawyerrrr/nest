import { describe, expect, it } from 'vitest'
import { makeBudgetLine } from '../test/fixtures'
import {
  describeMove,
  matchesHeading,
  ruleMatches,
  rulesAhead,
  rulesAheadHeading,
  type SpendRulesWindow,
} from './spendRulePreview'
import {
  NO_CONDITIONS,
  type CurrentSpendRule,
  type RuleTransaction,
  type SpendResolutionRow,
} from './spendRules'

function rule(overrides: Partial<CurrentSpendRule> = {}): CurrentSpendRule {
  return {
    ...NO_CONDITIONS,
    id: 'r1',
    target_kind: 'budget_line',
    budget_line_id: 'groceries',
    allowance_member_id: null,
    sort_order: 0,
    created_at: '2026-11-01T00:00:00Z',
    first_valid_from: null,
    description_pattern: 'woolworths',
    description_match: 'contains',
    ...overrides,
  }
}

function transaction(overrides: Partial<RuleTransaction> = {}): RuleTransaction {
  return {
    id: 't1',
    description: 'Woolworths Metro',
    amount_cents: -45_10,
    posted_at: '2026-11-20T02:00:00Z',
    account_id: 'spending',
    covered_from_account_id: null,
    external_category: 'groceries',
    up_message: null,
    up_note: null,
    notes: null,
    ...overrides,
  }
}

function resolution(overrides: Partial<SpendResolutionRow> = {}): SpendResolutionRow {
  return {
    transaction_id: 't1',
    reason: 'default',
    rule_id: null,
    target_kind: 'not_budgeted',
    budget_line_id: null,
    allowance_member_id: null,
    ...overrides,
  }
}

const lines = [
  makeBudgetLine({ id: 'groceries', name: 'Groceries', starts_on: '2026-01-01' }),
  makeBudgetLine({ id: 'dining', name: 'Dining', starts_on: '2026-01-01' }),
]

function window(overrides: Partial<SpendRulesWindow> = {}): SpendRulesWindow {
  return {
    rules: [],
    lines,
    transactions: [transaction()],
    resolutions: [resolution()],
    names: { lines, members: [], currentMemberId: 'm1' },
    localDay: (postedAt) => postedAt.slice(0, 10),
    ...overrides,
  }
}

const dining = { kind: 'budget_line', id: 'dining' } as const
const woolworths = { ...NO_CONDITIONS, description_pattern: 'woolworths' }

describe('ruleMatches', () => {
  it('lists what a new rule would take, and where it counts now', () => {
    expect(ruleMatches(window(), dining, woolworths)).toEqual([
      {
        id: 't1',
        title: 'Woolworths Metro',
        detail: '20 Nov 2026 · now Not budgeted',
        amountCents: -45_10,
      },
    ])
  })

  it('leaves a member’s choice where it is', () => {
    const resolutions = [resolution({ reason: 'member_choice' })]
    expect(ruleMatches(window({ resolutions }), dining, woolworths)).toEqual([])
  })

  it('leaves spend a rule ahead takes, unless put ahead of it', () => {
    const ahead = rule({ id: 'ahead' })
    const data = window({ rules: [ahead] })
    expect(ruleMatches(data, dining, woolworths)).toEqual([])
    expect(rulesAhead(data, dining, woolworths)).toEqual({ rules: [ahead], count: 1 })
    expect(ruleMatches(data, dining, woolworths, null, new Set(['ahead']))).toHaveLength(1)
  })

  it('lets an edited rule keep its place ahead of later rules', () => {
    const edited = rule({ id: 'edited', budget_line_id: 'dining' })
    const later = rule({ id: 'later' })
    const data = window({ rules: [edited, later] })
    expect(ruleMatches(data, dining, woolworths, 'edited')).toHaveLength(1)
    expect(rulesAhead(data, dining, woolworths, 'edited').rules).toEqual([])
  })

  it('matches a budget item only within its lifespan', () => {
    const retired = [...lines.slice(0, 1), { ...lines[1]!, retired_on: '2026-11-01' }]
    expect(ruleMatches(window({ lines: retired }), dining, woolworths)).toEqual([])
  })

  it('leaves spend a co-member’s private rule takes', () => {
    const resolutions = [resolution({ reason: 'rule', target_kind: 'allowance' })]
    expect(ruleMatches(window({ resolutions }), dining, woolworths)).toEqual([])
  })
})

describe('ruleMatches edge cases', () => {
  const allowance = { kind: 'allowance', id: 'm1' } as const

  it('skips a transaction with no resolution, and names a card purchase with no payee', () => {
    const transactions = [
      transaction({ id: 'unresolved' }),
      transaction({ description: '', up_message: 'woolworths' }),
    ]
    expect(
      ruleMatches(window({ transactions }), allowance, { ...NO_CONDITIONS, text_pattern: 'wool' }),
    ).toMatchObject([{ id: 't1', title: 'Card purchase' }])
  })

  it('leaves a confirmed suggestion and any part of a split a member placed', () => {
    const confirmed = [resolution({ reason: 'confirmed_suggestion' })]
    expect(ruleMatches(window({ resolutions: confirmed }), allowance, woolworths)).toEqual([])
    const split = [resolution(), resolution({ reason: 'member_choice' })]
    expect(ruleMatches(window({ resolutions: split }), allowance, woolworths)).toEqual([])
  })

  it('passes over a rule ahead whose item is outside its lifespan', () => {
    const retired = makeBudgetLine({ id: 'old', starts_on: '2026-01-01', retired_on: '2026-02-01' })
    const data = window({
      rules: [rule({ id: 'old-rule', budget_line_id: 'old' })],
      lines: [...lines, retired],
    })
    expect(ruleMatches(data, dining, woolworths)).toHaveLength(1)
  })

  it('passes over a rule ahead that does not match', () => {
    const data = window({ rules: [rule({ description_pattern: 'coles' })] })
    expect(ruleMatches(data, dining, woolworths)).toHaveLength(1)
  })

  it('counts a rule ahead with no item, such as an allowance rule', () => {
    const ahead = rule({
      target_kind: 'allowance',
      budget_line_id: null,
      allowance_member_id: 'm1',
    })
    expect(rulesAhead(window({ rules: [ahead] }), dining, woolworths).count).toBe(1)
  })

  it('leaves a co-member’s private rule ahead of an edited rule only where it beat it', () => {
    const resolutions = [resolution({ reason: 'rule', target_kind: 'allowance' })]
    const edited = rule({ id: 'edited', budget_line_id: 'dining' })
    const data = window({ rules: [edited], resolutions })
    expect(ruleMatches(data, dining, woolworths, 'edited')).toEqual([])
    const unmatched = window({
      rules: [{ ...edited, description_pattern: 'coles' }],
      resolutions,
    })
    expect(ruleMatches(unmatched, dining, woolworths, 'edited')).toHaveLength(1)
  })
})

describe('headings', () => {
  it('counts matches and rules ahead', () => {
    expect(matchesHeading(1)).toBe('Would count 1 transaction from the last 90 days here')
    expect(matchesHeading(3)).toBe('Would count 3 transactions from the last 90 days here')
    expect(rulesAheadHeading({ rules: [rule()], count: 1 })).toBe(
      'A rule ahead takes 1 transaction it matches:',
    )
    expect(rulesAheadHeading({ rules: [rule(), rule({ id: 'r2' })], count: 2 })).toBe(
      'Rules ahead take 2 transactions it matches:',
    )
  })
})

describe('describeMove', () => {
  it('names where a backdated change moves spend from and to', () => {
    expect(
      describeMove(
        window().names,
        {
          transaction_id: 't1',
          posted_at: '2026-11-20T02:00:00Z',
          amount_cents: 45_10,
          from_target_kind: 'not_budgeted',
          from_budget_line_id: null,
          from_allowance_member_id: null,
          to_target_kind: 'budget_line',
          to_budget_line_id: 'dining',
          to_allowance_member_id: null,
        },
        (postedAt) => postedAt.slice(0, 10),
      ),
    ).toBe('20 Nov 2026 · Not budgeted → Dining')
  })
})
