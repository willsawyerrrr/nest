import { describe, expect, it } from 'vitest'
import {
  accountOptions,
  appliesFrom,
  applyFromArgs,
  conditionArgs,
  conditionsMatch,
  describeConditions,
  itemRuleConditions,
  itemRuleLifespan,
  NO_CONDITIONS,
  orderPuttingAhead,
  reordered,
  reorderedWithin,
  ruleConditions,
  rulesFor,
  sameConditions,
  sameTarget,
  spendRuleFailure,
  targetArgs,
  targetName,
  type CurrentSpendRule,
  type ItemSpendRule,
  type RuleTransaction,
  type RuleWords,
  type TargetNames,
} from './spendRules'
import type { UpCategory } from './transactionReview'

export function rule(overrides: Partial<CurrentSpendRule> = {}): CurrentSpendRule {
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

export function transaction(overrides: Partial<RuleTransaction> = {}): RuleTransaction {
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

const names: TargetNames = {
  lines: [{ id: 'groceries', name: 'Groceries' }],
  members: [
    { id: 'm1', name: 'Will' },
    { id: 'm2', name: 'Ada' },
  ],
  currentMemberId: 'm1',
}

const words: RuleWords = {
  categories: [{ id: 'groceries', name: 'Groceries', parent_id: 'home' } as UpCategory],
  accounts: [
    { id: 'spending', name: '💳 Spending' },
    { id: null, name: 'Hidden' },
  ],
}

describe('spendRuleFailure', () => {
  it('names a refusal by its fixed copy', () => {
    expect(spendRuleFailure({ message: 'spend_rule_retired' })).toBe(
      'This rule has stopped. Add a new one instead.',
    )
    expect(spendRuleFailure({ message: 'allowance_sole_member' })).toBe(
      'A household with one member budgets with plain items, not an allowance.',
    )
  })

  it('says a missing rule no longer exists', () => {
    expect(spendRuleFailure({ message: 'gone', code: 'P0002' })).toBe('This rule no longer exists.')
  })

  it('falls back otherwise', () => {
    expect(spendRuleFailure(null)).toBe('Could not save this rule. Please try again.')
    expect(spendRuleFailure({ message: 42 }, 'fallback')).toBe('fallback')
  })
})

describe('conditions', () => {
  it('reads a rule and an item rule as conditions', () => {
    expect(ruleConditions(rule())).toEqual({
      ...NO_CONDITIONS,
      description_pattern: 'woolworths',
      description_match: 'contains',
    })
    const item: ItemSpendRule = {
      budget_line_id: 'spotify',
      description_pattern: 'Spotify',
      amount_min_cents: 20_70,
      amount_max_cents: 25_28,
      account_id: null,
      starts_on: null,
      retired_on: null,
    }
    expect(itemRuleConditions(item).account_ids).toBeNull()
    expect(itemRuleConditions({ ...item, account_id: 'essentials' }).account_ids).toEqual([
      'essentials',
    ])
  })

  it('compares conditions', () => {
    expect(sameConditions(rule(), rule({ id: 'other' }))).toBe(true)
    expect(sameConditions(rule(), NO_CONDITIONS)).toBe(false)
  })

  it('matches each condition as spend_resolution does', () => {
    const t = transaction()
    expect(conditionsMatch(NO_CONDITIONS, t)).toBe(true)
    expect(conditionsMatch(rule(), t)).toBe(true)
    expect(conditionsMatch(rule({ description_pattern: 'coles' }), t)).toBe(false)
    expect(conditionsMatch(rule({ description_match: 'equals' }), t)).toBe(false)
    expect(
      conditionsMatch(
        rule({ description_pattern: 'woolworths metro', description_match: 'equals' }),
        transaction({ description: ' Woolworths Metro ' }),
      ),
    ).toBe(true)
    const category = { ...NO_CONDITIONS, up_category_ids: ['groceries'] }
    expect(conditionsMatch(category, t)).toBe(true)
    expect(conditionsMatch(category, transaction({ external_category: null }))).toBe(false)
    const account = { ...NO_CONDITIONS, account_ids: ['holidays'] }
    expect(conditionsMatch(account, t)).toBe(false)
    expect(conditionsMatch(account, transaction({ covered_from_account_id: 'holidays' }))).toBe(
      true,
    )
    expect(conditionsMatch({ ...NO_CONDITIONS, amount_cents: 45_10 }, t)).toBe(true)
    expect(conditionsMatch({ ...NO_CONDITIONS, amount_cents: 45_00 }, t)).toBe(false)
    expect(conditionsMatch({ ...NO_CONDITIONS, amount_min_cents: 50_00 }, t)).toBe(false)
    expect(conditionsMatch({ ...NO_CONDITIONS, amount_max_cents: 40_00 }, t)).toBe(false)
    expect(
      conditionsMatch({ ...NO_CONDITIONS, amount_min_cents: 40_00, amount_max_cents: 50_00 }, t),
    ).toBe(true)
    const text = { ...NO_CONDITIONS, text_pattern: 'WATER' }
    expect(conditionsMatch(text, t)).toBe(false)
    expect(conditionsMatch(text, transaction({ up_note: 'water bill' }))).toBe(true)
  })
})

describe('arguments', () => {
  it('leaves unset conditions out', () => {
    expect(conditionArgs(rule({ amount_cents: 10_00 }))).toEqual({
      p_description_pattern: 'woolworths',
      p_description_match: 'contains',
      p_amount_cents: 10_00,
    })
  })

  it('names each target kind', () => {
    expect(targetArgs({ kind: 'budget_line', id: 'b' })).toEqual({
      p_target_kind: 'budget_line',
      p_budget_line_id: 'b',
    })
    expect(targetArgs({ kind: 'allowance', id: 'm' })).toEqual({
      p_target_kind: 'allowance',
      p_allowance_member_id: 'm',
    })
    expect(targetArgs({ kind: 'not_budgeted' })).toEqual({ p_target_kind: 'not_budgeted' })
  })

  it('backdates only when given a day', () => {
    expect(applyFromArgs(null)).toEqual({})
    expect(applyFromArgs('2026-07-01')).toEqual({ p_apply_from: '2026-07-01' })
  })
})

describe('targetName', () => {
  it('names every target', () => {
    expect(targetName(names, { kind: 'budget_line', id: 'groceries' })).toBe('Groceries')
    expect(targetName(names, { kind: 'budget_line', id: 'gone' })).toBe('A budget item')
    expect(targetName(names, { kind: 'allowance', id: 'm1' })).toBe('Your allowance')
    expect(targetName(names, { kind: 'allowance', id: 'm2' })).toBe('Ada’s allowance')
    expect(targetName(names, { kind: 'allowance', id: 'gone' })).toBe('A member’s allowance')
    expect(targetName(names, { kind: 'not_budgeted' })).toBe('Not budgeted')
    expect(targetName(names, null)).toBe('Not budgeted')
  })
})

describe('describeConditions', () => {
  it('lists accounts by label', () => {
    expect(accountOptions(words)).toEqual([{ value: 'spending', label: 'Spending' }])
  })

  it('puts each condition in words', () => {
    expect(
      describeConditions(words, {
        description_pattern: 'Landlord',
        description_match: 'equals',
        up_category_ids: ['groceries', 'mystery'],
        account_ids: ['spending', 'hidden'],
        amount_cents: 500_00,
        amount_min_cents: null,
        amount_max_cents: null,
        text_pattern: 'water',
      }),
    ).toEqual([
      'Payee is “Landlord”',
      'Category is Groceries, mystery',
      'Account is Spending, an account',
      'Amount is $500.00',
      'A note or message contains “water”',
    ])
    expect(describeConditions(words, rule())).toEqual(['Payee contains “woolworths”'])
  })

  it('words each amount bound', () => {
    const amount = (min: number | null, max: number | null) =>
      describeConditions(words, { ...NO_CONDITIONS, amount_min_cents: min, amount_max_cents: max })
    expect(amount(10_00, 20_00)).toEqual(['Amount is $10.00 to $20.00'])
    expect(amount(10_00, null)).toEqual(['Amount is at least $10.00'])
    expect(amount(null, 20_00)).toEqual(['Amount is at most $20.00'])
    expect(amount(null, null)).toEqual([])
  })
})

describe('order', () => {
  const rules = [
    rule({ id: 'a' }),
    rule({ id: 'x', target_kind: 'not_budgeted', budget_line_id: null }),
    rule({ id: 'b' }),
  ]
  const groceries = { kind: 'budget_line', id: 'groceries' } as const

  it('filters a target’s rules', () => {
    expect(rulesFor(rules, groceries).map((r) => r.id)).toEqual(['a', 'b'])
    expect(sameTarget(null, groceries)).toBe(false)
  })

  it('moves a rule among its target’s own, others keeping their places', () => {
    expect(reorderedWithin(rules, 'b', -1, groceries)).toEqual(['b', 'x', 'a'])
    expect(reorderedWithin(rules, 'a', -1, groceries)).toBeNull()
    expect(reorderedWithin(rules, 'b', 1, groceries)).toBeNull()
    expect(reorderedWithin(rules, 'x', 1, groceries)).toBeNull()
  })

  it('moves a rule among them all', () => {
    expect(reordered(rules, 'x', 1)).toEqual(['a', 'b', 'x'])
    expect(reordered(rules, 'a', -1)).toBeNull()
    expect(reordered(rules, 'x', 2)).toBeNull()
    expect(reordered(rules, 'gone', 1)).toBeNull()
  })

  it('puts a rule just ahead of the earliest of others', () => {
    expect(orderPuttingAhead(['a', 'x', 'b'], 'b', new Set(['x']))).toEqual(['a', 'b', 'x'])
    expect(orderPuttingAhead(['a', 'x', 'b'], 'a', new Set(['x']))).toBeNull()
    expect(orderPuttingAhead(['a', 'x', 'b'], 'b', new Set())).toBeNull()
    expect(orderPuttingAhead(['a', 'x'], 'gone', new Set(['a']))).toBeNull()
  })
})

describe('dates', () => {
  const item: ItemSpendRule = {
    budget_line_id: 'b',
    description_pattern: 'B',
    amount_min_cents: 1,
    amount_max_cents: 2,
    account_id: null,
    starts_on: '2026-12-01',
    retired_on: null,
  }

  it('names an item rule’s lifespan outside its open run', () => {
    expect(itemRuleLifespan(item, '2026-11-20')).toBe('Starts 1 Dec 2026')
    expect(itemRuleLifespan({ ...item, retired_on: '2027-07-01' }, '2026-12-20')).toBe(
      'Until 1 July 2027',
    )
    expect(itemRuleLifespan({ ...item, starts_on: null }, '2026-12-20')).toBeNull()
  })

  it('says when a rule applies from', () => {
    const day = (posted: string) => posted.slice(0, 10)
    expect(appliesFrom(rule({ first_valid_from: '2026-07-01T00:00:00Z' }), day)).toBe(
      'Applies from 1 July 2026',
    )
    expect(appliesFrom(rule(), day)).toBeNull()
  })
})
