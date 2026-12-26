import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  makeBudgetLine,
  makeInstalmentLine,
  makeReviewTransaction,
  makeSpendRule,
  makeSpendTargets,
} from '../test/fixtures'
import {
  countsToward,
  countsTowardById,
  countsTowardDetail,
  countsTowardFailure,
  countsTowardSummary,
  dismissalKey,
  dismissSuggestion,
  payeeKey,
  payeePrompt,
  payeeRuleFailure,
  payeeRuleParams,
  readDismissals,
  resolutionReason,
  ruleMatches,
  ruleSuggestion,
  sameTarget,
  spendChoices,
  spendTargetParams,
  suggestionText,
  targetName,
  type PayeeChoiceRow,
  type PayeeHistory,
  type SpendResolutionRow,
} from './countsToward'

const targets = makeSpendTargets()

function resolution(overrides: Partial<SpendResolutionRow> = {}): SpendResolutionRow {
  return {
    transaction_id: 't1',
    status: 'settled',
    target_kind: 'budget_line',
    budget_line_id: 'l1',
    allowance_member_id: null,
    reason: 'default',
    ...overrides,
  }
}

function choice(overrides: Partial<PayeeChoiceRow> = {}): PayeeChoiceRow {
  return {
    payee: 'cafe lune',
    target_kind: 'budget_line',
    budget_line_id: 'l1',
    allowance_member_id: null,
    choice_count: 3,
    ...overrides,
  }
}

function history(overrides: Partial<PayeeHistory> = {}): PayeeHistory {
  return { choices: [], rules: [], dismissed: new Set(), ...overrides }
}

afterEach(() => {
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('targetName', () => {
  it('names an item, the member’s own allowance, a co-member’s, and Not budgeted', () => {
    expect(targetName(targets, { kind: 'budget_line', id: 'l1' })).toBe('Groceries')
    expect(targetName(targets, { kind: 'budget_line', id: 'gone' })).toBe('A budget item')
    expect(targetName(targets, { kind: 'allowance', id: 'm1' })).toBe('Your allowance')
    expect(targetName(targets, { kind: 'allowance', id: 'm2' })).toBe('Ada’s allowance')
    expect(targetName(targets, { kind: 'allowance', id: 'm9' })).toBe('A member’s allowance')
    expect(targetName(targets, { kind: 'not_budgeted' })).toBe('Not budgeted')
  })
})

describe('spendChoices', () => {
  it('lists each group’s items live that day, then the own allowance and Not budgeted', () => {
    const lines = [
      ...targets.lines,
      makeBudgetLine({ id: 'l3', name: 'Gym', line_group: 'wants' }),
      makeBudgetLine({ id: 'l4', name: 'Bills', line_group: 'needs' }),
      makeInstalmentLine(),
    ]
    expect(spendChoices({ ...targets, lines }, '2026-10-20')).toEqual([
      {
        title: 'Needs',
        choices: [
          { target: { kind: 'budget_line', id: 'l4' }, name: 'Bills' },
          { target: { kind: 'budget_line', id: 'l1' }, name: 'Groceries' },
          { target: { kind: 'budget_line', id: 'l2' }, name: 'Rent' },
        ],
      },
      { title: 'Wants', choices: [{ target: { kind: 'budget_line', id: 'l3' }, name: 'Gym' }] },
      {
        title: 'Other',
        choices: [
          { target: { kind: 'allowance', id: 'm1' }, name: 'Your allowance' },
          { target: { kind: 'not_budgeted' }, name: 'Not budgeted' },
        ],
      },
    ])
    expect(spendChoices(targets, '2026-11-20')[0]?.choices).toHaveLength(1)
  })

  it('offers no allowance to a member without one, nor to no member', () => {
    const other = (sections: ReturnType<typeof spendChoices>) => sections.at(-1)?.choices
    expect(other(spendChoices({ ...targets, allowances: [] }, '2026-11-20'))).toHaveLength(1)
    expect(other(spendChoices({ ...targets, currentMemberId: null }, '2026-11-20'))).toHaveLength(1)
  })
})

describe('sameTarget', () => {
  it('compares targets, null matching only null', () => {
    expect(sameTarget({ kind: 'not_budgeted' }, { kind: 'not_budgeted' })).toBe(true)
    expect(sameTarget({ kind: 'allowance', id: 'm1' }, { kind: 'budget_line', id: 'm1' })).toBe(
      false,
    )
    expect(sameTarget(null, { kind: 'not_budgeted' })).toBe(false)
    expect(sameTarget(null, null)).toBe(true)
  })
})

describe('resolutionReason', () => {
  it('words every reason', () => {
    expect(
      (
        [
          'member_choice',
          'confirmed_suggestion',
          'rule',
          'item_details',
          'suggestion',
          'default',
        ] as const
      ).map(resolutionReason),
    ).toEqual([
      'Chosen by hand',
      'Confirmed suggestion',
      'By a rule',
      'Matches the item’s details',
      'Suggested',
      'By default',
    ])
  })
})

describe('countsToward', () => {
  const transaction = makeReviewTransaction()

  it('is null with no resolution', () => {
    expect(countsToward(transaction, [], targets, 'Australia/Sydney')).toBeNull()
  })

  it('names the one target, the reason and the local posting day', () => {
    const counts = countsToward(transaction, [resolution()], targets, 'Australia/Sydney')
    expect(counts).toMatchObject({
      name: 'Groceries',
      reason: 'By default',
      pending: false,
      isChosen: false,
      current: { kind: 'budget_line', id: 'l1' },
      postedOn: '2026-11-20',
      prompt: null,
    })
    expect(countsTowardSummary(counts!)).toBe('Counts toward Groceries')
    expect(countsTowardDetail(counts!)).toBe('By default')
  })

  it('reads a split, a pending choice, and a row with no target', () => {
    const split = countsToward(
      transaction,
      [resolution({ reason: 'member_choice', status: 'pending' }), resolution()],
      targets,
      'UTC',
    )
    expect(split).toMatchObject({ name: 'Split', isChosen: true, current: null })
    expect(countsTowardDetail(split!)).toBe('Chosen by hand · Counts while pending')
    const confirmed = countsToward(
      transaction,
      [resolution({ reason: 'confirmed_suggestion', budget_line_id: null })],
      targets,
      'UTC',
    )
    expect(confirmed).toMatchObject({ name: 'Not budgeted', isChosen: true, current: null })
  })
})

describe('failure copy', () => {
  it('names each refusal of a choice', () => {
    expect(countsTowardFailure({ message: 'spend_target_inactive' })).toMatch(/isn’t live/)
    expect(countsTowardFailure({ message: 'spend_target_invalid' })).toMatch(/can’t be sent/)
    expect(countsTowardFailure({ message: 'transaction_not_spend' })).toMatch(/isn’t spend/)
    expect(countsTowardFailure({ message: 'allowance_sole_member' })).toBe(
      'A household with one member budgets with plain items, not an allowance.',
    )
    expect(countsTowardFailure({ message: 'Some upstream detail' })).toBe(
      'Could not save where this counts. Please try again.',
    )
    expect(countsTowardFailure(null)).toMatch(/Could not save/)
    expect(countsTowardFailure({ message: 42 })).toMatch(/Could not save/)
  })

  it('names each refusal of a payee rule', () => {
    expect(payeeRuleFailure({ message: 'spend_rule_apply_from_future' })).toBe(
      'Pick today or an earlier day.',
    )
    expect(payeeRuleFailure({ message: 'spend_target_invalid' })).toBe(
      'Spend cannot be sent there.',
    )
    expect(payeeRuleFailure({ message: 'spend_target_inactive' })).toBe(
      'This item has stopped by that day.',
    )
    expect(payeeRuleFailure({ message: 'allowance_sole_member' })).toBe(
      'A household with one member budgets with plain items, not an allowance.',
    )
    expect(payeeRuleFailure(new Error('down'))).toBe('Could not save this rule. Please try again.')
  })
})

describe('payeeKey', () => {
  it('trims and lower-cases, and is null for an unnamed transaction', () => {
    expect(payeeKey('  Cafe Lune ')).toBe('cafe lune')
    expect(payeeKey('   ')).toBeNull()
  })
})

describe('ruleMatches', () => {
  const transaction = makeReviewTransaction({
    description: 'Cafe Lune ',
    amount_cents: -42_50,
    up_note: 'Coffee with Sam',
  })

  it('matches a rule with no conditions', () => {
    expect(ruleMatches(makeSpendRule(), transaction)).toBe(true)
  })

  it('tests payee contains and is, ignoring case', () => {
    expect(ruleMatches(makeSpendRule({ description_pattern: 'LUNE' }), transaction)).toBe(true)
    expect(ruleMatches(makeSpendRule({ description_pattern: 'Woolies' }), transaction)).toBe(false)
    const is = { description_match: 'equals' as const }
    expect(
      ruleMatches(makeSpendRule({ ...is, description_pattern: 'cafe lune' }), transaction),
    ).toBe(true)
    expect(ruleMatches(makeSpendRule({ ...is, description_pattern: 'cafe' }), transaction)).toBe(
      false,
    )
  })

  it('tests the category and the covering saver, else the account', () => {
    expect(
      ruleMatches(makeSpendRule({ up_category_ids: ['restaurants-and-cafes'] }), transaction),
    ).toBe(true)
    expect(ruleMatches(makeSpendRule({ up_category_ids: ['groceries'] }), transaction)).toBe(false)
    expect(
      ruleMatches(
        makeSpendRule({ up_category_ids: ['groceries'] }),
        makeReviewTransaction({ external_category: null }),
      ),
    ).toBe(false)
    expect(ruleMatches(makeSpendRule({ account_ids: ['a1'] }), transaction)).toBe(true)
    const covered = makeReviewTransaction({ covered_from_account_id: 'saver' })
    expect(ruleMatches(makeSpendRule({ account_ids: ['a1'] }), covered)).toBe(false)
    expect(ruleMatches(makeSpendRule({ account_ids: ['saver'] }), covered)).toBe(true)
  })

  it('tests the absolute amount exactly and against a range', () => {
    expect(ruleMatches(makeSpendRule({ amount_cents: 42_50 }), transaction)).toBe(true)
    expect(ruleMatches(makeSpendRule({ amount_cents: 42_00 }), transaction)).toBe(false)
    expect(ruleMatches(makeSpendRule({ amount_min_cents: 50_00 }), transaction)).toBe(false)
    expect(ruleMatches(makeSpendRule({ amount_max_cents: 40_00 }), transaction)).toBe(false)
    expect(
      ruleMatches(makeSpendRule({ amount_min_cents: 40_00, amount_max_cents: 50_00 }), transaction),
    ).toBe(true)
  })

  it('tests Up’s message and note and the Nest note', () => {
    expect(ruleMatches(makeSpendRule({ text_pattern: 'coffee' }), transaction)).toBe(true)
    expect(ruleMatches(makeSpendRule({ text_pattern: 'rent' }), transaction)).toBe(false)
  })
})

describe('ruleSuggestion', () => {
  it('suggests a target every choice went to at least three times', () => {
    expect(
      ruleSuggestion(
        history({ choices: [choice({ choice_count: 2 }), choice({ choice_count: 1 })] }),
        'cafe lune',
        targets,
        '2026-11-20',
      ),
    ).toEqual({ target: { kind: 'budget_line', id: 'l1' }, name: 'Groceries', count: 3 })
  })

  it('suggests nothing for too few, mixed, set-aside or stopped targets', () => {
    const today = '2026-11-20'
    expect(ruleSuggestion(history(), 'cafe lune', targets, today)).toBeNull()
    expect(
      ruleSuggestion(
        history({ choices: [choice({ choice_count: 2 })] }),
        'cafe lune',
        targets,
        today,
      ),
    ).toBeNull()
    expect(
      ruleSuggestion(
        history({
          choices: [choice(), choice({ target_kind: 'not_budgeted', budget_line_id: null })],
        }),
        'cafe lune',
        targets,
        today,
      ),
    ).toBeNull()
    expect(
      ruleSuggestion(
        history({
          choices: [choice()],
          dismissed: new Set([dismissalKey('cafe lune', { kind: 'budget_line', id: 'l1' })]),
        }),
        'cafe lune',
        targets,
        today,
      ),
    ).toBeNull()
    expect(
      ruleSuggestion(
        history({ choices: [choice({ budget_line_id: 'l2' })] }),
        'cafe lune',
        targets,
        today,
      ),
    ).toBeNull()
    expect(
      ruleSuggestion(
        history({ choices: [choice({ budget_line_id: 'gone' })] }),
        'cafe lune',
        targets,
        today,
      ),
    ).toBeNull()
  })

  it('suggests an allowance or Not budgeted', () => {
    expect(
      ruleSuggestion(
        history({
          choices: [
            choice({ target_kind: 'allowance', budget_line_id: null, allowance_member_id: 'm1' }),
          ],
        }),
        'cafe lune',
        targets,
        '2026-11-20',
      ),
    ).toMatchObject({ name: 'Your allowance' })
    expect(dismissalKey('x', { kind: 'not_budgeted' })).toBe('x|not_budgeted:')
  })
})

describe('payeePrompt', () => {
  const transaction = makeReviewTransaction()
  const today = '2026-11-20'

  it('asks about a new payee only while it counts automatically', () => {
    expect(payeePrompt(history(), transaction, 'default', targets, today)).toEqual({
      kind: 'new_payee',
      payee: 'Cafe Lune',
    })
    expect(payeePrompt(history(), transaction, 'suggestion', targets, today)?.kind).toBe(
      'new_payee',
    )
    expect(payeePrompt(history(), transaction, 'rule', targets, today)).toBeNull()
  })

  it('raises nothing for an unnamed payee or one a rule catches', () => {
    expect(
      payeePrompt(
        history(),
        makeReviewTransaction({ description: ' ' }),
        'default',
        targets,
        today,
      ),
    ).toBeNull()
    expect(
      payeePrompt(history({ rules: [makeSpendRule()] }), transaction, 'default', targets, today),
    ).toBeNull()
  })

  it('suggests a rule from consistent choices, or nothing', () => {
    expect(
      payeePrompt(history({ choices: [choice()] }), transaction, 'member_choice', targets, today),
    ).toEqual({
      kind: 'suggest_rule',
      payee: 'Cafe Lune',
      target: { kind: 'budget_line', id: 'l1' },
      name: 'Groceries',
      count: 3,
    })
    expect(
      payeePrompt(
        history({ choices: [choice({ choice_count: 1 })] }),
        transaction,
        'default',
        targets,
        today,
      ),
    ).toBeNull()
    expect(suggestionText('Cafe Lune', 'Groceries', 3)).toBe(
      'You’ve sent Cafe Lune to Groceries 3 times. Always send it there?',
    )
  })
})

describe('countsTowardById', () => {
  it('keys spend transactions, adding prompts only with a history', () => {
    const transactions = [makeReviewTransaction(), makeReviewTransaction({ id: 't2' })]
    const rows = [resolution()]
    const plain = countsTowardById(transactions, rows, targets, 'UTC', null, '2026-11-20')
    expect([...plain.keys()]).toEqual(['t1'])
    expect(plain.get('t1')?.prompt).toBeNull()
    const prompted = countsTowardById(transactions, rows, targets, 'UTC', history(), '2026-11-20')
    expect(prompted.get('t1')?.prompt?.kind).toBe('new_payee')
  })
})

describe('dismissals', () => {
  it('remembers a set-aside suggestion in this browser', () => {
    expect(readDismissals().size).toBe(0)
    dismissSuggestion(' Cafe Lune', { kind: 'budget_line', id: 'l1' })
    dismissSuggestion('   ', { kind: 'budget_line', id: 'l1' })
    expect([...readDismissals()]).toEqual(['cafe lune|budget_line:l1'])
  })

  it('reads nothing from unreadable or malformed storage, and survives a blocked write', () => {
    localStorage.setItem('dismissedRuleSuggestions', '{')
    expect(readDismissals().size).toBe(0)
    localStorage.setItem('dismissedRuleSuggestions', '{"a":1}')
    expect(readDismissals().size).toBe(0)
    localStorage.setItem('dismissedRuleSuggestions', '["a",1]')
    expect([...readDismissals()]).toEqual(['a'])
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(() => dismissSuggestion('Cafe', { kind: 'not_budgeted' })).not.toThrow()
  })
})

describe('request parameters', () => {
  it('names the target’s id by kind', () => {
    expect(payeeRuleParams('Cafe Lune', { kind: 'budget_line', id: 'l1' }, '2026-11-20')).toEqual({
      p_target_kind: 'budget_line',
      p_budget_line_id: 'l1',
      p_description_pattern: 'Cafe Lune',
      p_description_match: 'equals',
      p_apply_from: '2026-11-20',
    })
    expect(payeeRuleParams('Cafe', { kind: 'allowance', id: 'm1' }, null)).toEqual({
      p_target_kind: 'allowance',
      p_allowance_member_id: 'm1',
      p_description_pattern: 'Cafe',
      p_description_match: 'equals',
    })
    expect(spendTargetParams('t1', { kind: 'not_budgeted' })).toEqual({
      p_transaction_id: 't1',
      p_target_kind: 'not_budgeted',
    })
    expect(spendTargetParams('t1', { kind: 'allowance', id: 'm1' })).toMatchObject({
      p_allowance_member_id: 'm1',
    })
    expect(spendTargetParams('t1', { kind: 'budget_line', id: 'l1' })).toMatchObject({
      p_budget_line_id: 'l1',
    })
  })
})
