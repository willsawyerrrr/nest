import { describe, expect, it } from 'vitest'
import { failure } from '../test/failure.ts'
import { fakeContext, members } from '../test/fakeContext.ts'
import {
  addSpendRule,
  deleteSpendRule,
  listSpendRules,
  previewSpendRule,
  reorderSpendRules,
  updateSpendRule,
} from './spendRules.ts'
import {
  clearTransactionSpendTarget,
  getActualSpend,
  setDefaultBudgetLine,
  setTransactionSpendTarget,
} from './spendTargets.ts'

const RULE = '8f14e45f-ceea-4d7a-8f4e-6c1f3f6b2a10'
const OTHER_RULE = '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed'
const LINE = '2c9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bee'
const TX = '3c9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bef'
const OTHER_LINE = '4c9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bf0'
const ACCOUNT = '5c9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bf1'

const rule = {
  id: RULE,
  household_id: 'h-1',
  target_kind: 'budget_line',
  budget_line_id: LINE,
  allowance_member_id: null,
  created_at: '2026-09-01T00:00:00Z',
  version: 2,
  valid_from: '2026-09-10T00:00:00Z',
  first_valid_from: '2026-09-01T00:00:00Z',
  sort_order: 1,
  description_pattern: 'Woolworths',
  description_match: 'contains',
  up_category_ids: null,
  account_ids: null,
  amount_cents: null,
  amount_min_cents: null,
  amount_max_cents: null,
  text_pattern: null,
}
const tables = {
  members,
  budget_line: [
    { id: LINE, name: 'Groceries' },
    { id: OTHER_LINE, name: 'Spotify' },
  ],
  current_spend_rules: [
    rule,
    {
      ...rule,
      id: OTHER_RULE,
      target_kind: 'allowance',
      budget_line_id: null,
      allowance_member_id: 'm-self',
      sort_order: 0,
      description_pattern: null,
      description_match: null,
      up_category_ids: ['games-and-software'],
    },
  ],
  spend_rule: [{ id: RULE }, { id: OTHER_RULE }],
  item_spend_rules: [
    {
      budget_line_id: OTHER_LINE,
      household_id: 'h-1',
      description_pattern: 'Spotify',
      amount_cents: 22_99,
      amount_min_cents: 20_70,
      amount_max_cents: 25_28,
      account_id: ACCOUNT,
      allowance_member_id: null,
      starts_on: '2026-01-01',
      retired_on: null,
    },
    {
      budget_line_id: LINE,
      household_id: 'h-1',
      description_pattern: 'Groceries',
      amount_cents: 200_00,
      amount_min_cents: 180_00,
      amount_max_cents: 220_00,
      account_id: null,
      allowance_member_id: null,
      starts_on: '2026-01-01',
      retired_on: '2027-01-01',
    },
  ],
}

describe('listSpendRules', () => {
  it('lists the live rules first match first, naming each target', async () => {
    const { ctx } = fakeContext({ tables })
    const { rules } = await listSpendRules(ctx)
    expect(rules.map((r) => [r.id, r.position])).toEqual([
      [OTHER_RULE, 1],
      [RULE, 2],
    ])
    expect(rules[0]?.target).toEqual({
      kind: 'allowance',
      budget_line: null,
      allowance_member: { id: 'm-self', name: 'Alex' },
    })
    expect(rules[1]).toMatchObject({
      target: { kind: 'budget_line', budget_line: { id: LINE, name: 'Groceries' } },
      conditions: { payee: 'Woolworths', payee_match: 'contains', up_category_ids: null },
      version: 2,
      first_valid_from: '2026-09-01T00:00:00Z',
    })
    expect(rules[0]?.conditions.payee_match).toBeNull()
  })
})

describe('listSpendRules item rules', () => {
  it("lists each item's implicit rule first, by item name, read from its details", async () => {
    const { ctx } = fakeContext({ tables })
    const result = await listSpendRules(ctx)
    expect(Object.keys(result)).toEqual(['item_rules', 'rules'])
    expect(result.item_rules.map((r) => r.target.budget_line?.name)).toEqual([
      'Groceries',
      'Spotify',
    ])
    expect(result.item_rules[1]).toEqual({
      target: {
        kind: 'budget_line',
        budget_line: { id: OTHER_LINE, name: 'Spotify' },
        allowance_member: null,
      },
      conditions: {
        payee: 'Spotify',
        payee_match: 'contains',
        up_category_ids: null,
        account_ids: [ACCOUNT],
        amount_cents: null,
        amount_min_cents: 20_70,
        amount_max_cents: 25_28,
        note_contains: null,
      },
      item_amount_cents: 22_99,
      starts_on: '2026-01-01',
      retired_on: null,
    })
    expect(result.item_rules[0]).toMatchObject({
      conditions: { account_ids: null },
      retired_on: '2027-01-01',
    })
  })
})

describe('addSpendRule', () => {
  it('adds a budget line rule backdated to a day', async () => {
    const { ctx, state } = fakeContext({ tables, rpcResults: { create_spend_rule: RULE } })
    const result = await addSpendRule(ctx, {
      target: 'budget_line',
      budget_line_id: LINE,
      payee: 'Coles',
      amount_min_cents: 10_00,
      apply_from: '2026-09-01',
    })
    expect(state.rpcCalls).toEqual([
      {
        fn: 'create_spend_rule',
        args: {
          p_target_kind: 'budget_line',
          p_budget_line_id: LINE,
          p_allowance_member_id: null,
          p_description_pattern: 'Coles',
          p_description_match: 'contains',
          p_up_category_ids: null,
          p_account_ids: null,
          p_amount_cents: null,
          p_amount_min_cents: 10_00,
          p_amount_max_cents: null,
          p_text_pattern: null,
          p_apply_from: '2026-09-01',
        },
      },
    ])
    expect(result.id).toBe(RULE)
  })

  it("targets only the member's own allowance", async () => {
    const { ctx, state } = fakeContext({ tables, rpcResults: { create_spend_rule: RULE } })
    await addSpendRule(ctx, { target: 'allowance', note_contains: 'steam' })
    expect(state.rpcCalls[0]?.args).toMatchObject({
      p_target_kind: 'allowance',
      p_budget_line_id: null,
      p_allowance_member_id: 'm-self',
      p_description_match: null,
      p_text_pattern: 'steam',
    })
  })

  it('takes budget_line_id with target budget_line, and only then', async () => {
    const { ctx, state } = fakeContext({ tables })
    expect((await failure(addSpendRule(ctx, { target: 'budget_line', payee: 'X' }))).code).toBe(
      'invalid_details',
    )
    expect(
      (
        await failure(
          addSpendRule(ctx, { target: 'not_budgeted', budget_line_id: LINE, payee: 'X' }),
        )
      ).code,
    ).toBe('invalid_details')
    expect(state.rpcCalls).toEqual([])
  })

  it('reports the database refusals by code with fixed copy', async () => {
    const cases = [
      ['spend_target_invalid', 'invalid_target'],
      ['spend_target_inactive', 'inactive_target'],
      ['spend_rule_condition_required', 'invalid_details'],
      ['spend_rule_account_invalid', 'invalid_account'],
      ['spend_rule_apply_from_future', 'invalid_details'],
    ] as const
    for (const [message, code] of cases) {
      const { ctx } = fakeContext({ tables, rpcError: true, failureMessage: message })
      const error = await failure(addSpendRule(ctx, { target: 'not_budgeted', payee: 'X' }))
      expect(error.code).toBe(code)
      expect(error.message).not.toContain(message)
    }
  })
})

describe('updateSpendRule', () => {
  it('keeps conditions not given, and null clears one', async () => {
    const { ctx, state } = fakeContext({ tables, rpcResults: { update_spend_rule: 3 } })
    const result = await updateSpendRule(ctx, {
      id: RULE,
      payee: null,
      up_category_ids: ['groceries'],
    })
    expect(state.rpcCalls[0]).toEqual({
      fn: 'update_spend_rule',
      args: {
        p_rule_id: RULE,
        p_description_pattern: null,
        p_description_match: null,
        p_up_category_ids: ['groceries'],
        p_account_ids: null,
        p_amount_cents: null,
        p_amount_min_cents: null,
        p_amount_max_cents: null,
        p_text_pattern: null,
        p_apply_from: null,
      },
    })
    expect(result.version).toBe(3)
  })

  it('refuses an unknown or retired rule', async () => {
    const unknown = fakeContext({ tables: { ...tables, spend_rule: [] } })
    const id = '9c9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bef'
    expect((await failure(updateSpendRule(unknown.ctx, { id, payee: 'X' }))).code).toBe('not_found')
    const retired = fakeContext({ tables: { ...tables, spend_rule: [{ id }] } })
    expect((await failure(updateSpendRule(retired.ctx, { id, payee: 'X' }))).code).toBe(
      'retired_rule',
    )
    expect(retired.state.rpcCalls).toEqual([])
  })
})

describe('deleteSpendRule and reorderSpendRules', () => {
  it('retires a rule from a day', async () => {
    const { ctx, state } = fakeContext({ tables })
    await deleteSpendRule(ctx, { id: RULE, apply_from: '2026-09-20' })
    expect(state.rpcCalls).toEqual([
      { fn: 'delete_spend_rule', args: { p_rule_id: RULE, p_apply_from: '2026-09-20' } },
    ])
  })

  it('reorders the rules, reporting a mismatch', async () => {
    const { ctx, state } = fakeContext({ tables })
    await reorderSpendRules(ctx, { rule_ids: [RULE, OTHER_RULE] })
    expect(state.rpcCalls[0]).toEqual({
      fn: 'reorder_spend_rules',
      args: { p_rule_ids: [RULE, OTHER_RULE] },
    })
    const failing = fakeContext({
      tables,
      rpcError: true,
      failureMessage: 'spend_rule_order_mismatch',
    })
    expect((await failure(reorderSpendRules(failing.ctx, { rule_ids: [RULE] }))).code).toBe(
      'invalid_details',
    )
  })
})

describe('previewSpendRule', () => {
  it('previews retiring a rule, naming each move', async () => {
    const { ctx, state } = fakeContext({
      tables: { ...tables, transactions: [{ id: TX, description: 'Woolworths Metro' }] },
      rpcResults: {
        preview_spend_rule: [
          {
            transaction_id: TX,
            posted_at: '2026-09-15T01:00:00Z',
            status: 'settled',
            amount_cents: 42_00,
            from_target_kind: 'budget_line',
            from_budget_line_id: LINE,
            from_allowance_member_id: null,
            from_reason: 'rule',
            to_target_kind: 'not_budgeted',
            to_budget_line_id: null,
            to_allowance_member_id: null,
            to_reason: 'default',
            to_rule_id: null,
          },
        ],
      },
    })
    const result = await previewSpendRule(ctx, {
      rule_id: RULE,
      retire: true,
      apply_from: '2026-09-01',
    })
    expect(state.rpcCalls[0]).toEqual({
      fn: 'preview_spend_rule',
      args: { p_rule_id: RULE, p_retire: true, p_apply_from: '2026-09-01' },
    })
    expect(result.moves).toEqual([
      expect.objectContaining({
        description: 'Woolworths Metro',
        from: expect.objectContaining({ budget_line: { id: LINE, name: 'Groceries' } }),
        to: expect.objectContaining({ kind: 'not_budgeted', reason: 'default' }),
      }),
    ])
  })

  it('needs a target for a new rule and refuses one for an existing rule', async () => {
    const { ctx } = fakeContext({ tables })
    expect((await failure(previewSpendRule(ctx, { apply_from: '2026-09-01' }))).code).toBe(
      'invalid_details',
    )
    expect(
      (
        await failure(
          previewSpendRule(ctx, {
            rule_id: RULE,
            target: 'not_budgeted',
            apply_from: '2026-09-01',
          }),
        )
      ).code,
    ).toBe('invalid_details')
  })
})

describe('transaction spend targets', () => {
  const resolution = {
    spend_resolution: [
      {
        transaction_id: TX,
        target_kind: 'allowance',
        budget_line_id: null,
        allowance_member_id: 'm-self',
        amount_cents: 12_00,
        reason: 'member_choice',
        rule_id: null,
      },
    ],
  }

  it("sends a transaction to the member's own allowance and reads where it counts", async () => {
    const { ctx, state } = fakeContext({ tables, rpcResults: resolution })
    const result = await setTransactionSpendTarget(ctx, { transaction_id: TX, target: 'allowance' })
    expect(state.rpcCalls[0]).toEqual({
      fn: 'set_transaction_spend_target',
      args: {
        p_transaction_id: TX,
        p_target_kind: 'allowance',
        p_budget_line_id: null,
        p_allowance_member_id: 'm-self',
      },
    })
    expect(result.counts_toward).toEqual([
      {
        kind: 'allowance',
        budget_line: null,
        allowance_member: { id: 'm-self', name: 'Alex' },
        amount_cents: 12_00,
        reason: 'member_choice',
        rule_id: null,
      },
    ])
  })

  it('refuses the allowance in a household with one member', async () => {
    const { ctx, state } = fakeContext({
      tables: { ...tables, members: [members[0]!] },
      rpcResults: resolution,
    })
    expect(
      (await failure(setTransactionSpendTarget(ctx, { transaction_id: TX, target: 'allowance' })))
        .code,
    ).toBe('allowance_sole_member')
    expect(state.rpcCalls).toEqual([])
  })

  it('reports a transfer as not spend', async () => {
    const { ctx } = fakeContext({ tables, rpcError: true, failureMessage: 'transaction_not_spend' })
    expect(
      (
        await failure(
          setTransactionSpendTarget(ctx, { transaction_id: TX, target: 'not_budgeted' }),
        )
      ).code,
    ).toBe('not_spend')
  })

  it("clears the member's choice", async () => {
    const { ctx, state } = fakeContext({ tables, rpcResults: resolution })
    await clearTransactionSpendTarget(ctx, { transaction_id: TX })
    expect(state.rpcCalls.map((call) => call.fn)).toEqual([
      'clear_transaction_spend_target',
      'spend_resolution',
    ])
  })
})

describe('getActualSpend', () => {
  it('sums each target, settled and pending apart, largest first', async () => {
    const row = { budget_line_id: null, allowance_member_id: null, transaction_count: 1 }
    const { ctx, state } = fakeContext({
      tables,
      rpcResults: {
        actual_spend_by_target: [
          { ...row, target_kind: 'not_budgeted', status: 'settled', spent_cents: 5_00 },
          {
            ...row,
            target_kind: 'budget_line',
            budget_line_id: LINE,
            status: 'settled',
            spent_cents: 80_00,
          },
          {
            ...row,
            target_kind: 'budget_line',
            budget_line_id: LINE,
            status: 'pending',
            spent_cents: 20_00,
          },
          {
            ...row,
            target_kind: 'allowance',
            allowance_member_id: 'm-other',
            status: 'settled',
            spent_cents: 30_00,
          },
        ],
      },
    })
    const result = await getActualSpend(ctx, { from: '2026-09-01', to: '2026-09-14' })
    expect(state.rpcCalls[0]).toEqual({
      fn: 'actual_spend_by_target',
      args: { p_start: '2026-09-01', p_end: '2026-09-14' },
    })
    expect(result).toMatchObject({
      settled_cents: 115_00,
      pending_cents: 20_00,
      total_cents: 135_00,
    })
    expect(result.targets.map((t) => [t.kind, t.total_cents, t.transaction_count])).toEqual([
      ['budget_line', 100_00, 2],
      ['allowance', 30_00, 1],
      ['not_budgeted', 5_00, 1],
    ])
    expect(result.targets[1]?.allowance_member).toEqual({ id: 'm-other', name: 'Sam' })
  })

  it('refuses a range that ends before it starts', async () => {
    const { ctx } = fakeContext({ tables })
    expect(
      (await failure(getActualSpend(ctx, { from: '2026-09-14', to: '2026-09-01' }))).code,
    ).toBe('invalid_details')
  })
})

describe('setDefaultBudgetLine', () => {
  it("sets the default from the household's today", async () => {
    const { ctx, state } = fakeContext({ tables })
    const result = await setDefaultBudgetLine(ctx, { budget_line_id: LINE })
    expect(state.rpcCalls[0]).toEqual({
      fn: 'set_household_default_budget_line',
      args: { p_budget_line_id: LINE, p_from: '2026-10-02' },
    })
    expect(result).toEqual({ budget_line_id: LINE, from: '2026-10-02' })
  })

  it('reports an ineligible line', async () => {
    const { ctx } = fakeContext({
      tables,
      rpcError: true,
      failureMessage: 'default_budget_line_invalid',
    })
    expect((await failure(setDefaultBudgetLine(ctx, { budget_line_id: LINE }))).code).not.toBe(
      'query_failed',
    )
  })
})
