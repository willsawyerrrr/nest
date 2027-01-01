import { describe, expect, it } from 'vitest'
import { ToolError } from '../errors.ts'
import { fakeContext } from '../test/fakeContext.ts'
import {
  getHousehold,
  listAccounts,
  listCategories,
  listMembers,
  listTransactions,
  renameAccount,
  renameAccountInput,
  renameHousehold,
  renameHouseholdInput,
  setAccountNetWorthExclusion,
  setMemberDateOfBirth,
  setPayAccount,
  setTransactionNote,
} from './ledger.ts'

async function failure(run: Promise<unknown>): Promise<ToolError> {
  const error = await run.then(
    () => null,
    (caught: unknown) => caught,
  )
  expect(error).toBeInstanceOf(ToolError)
  return error as ToolError
}

const base = { type: 'transaction', source: 'up', deleted_from_source_at: null }
const own = { ...base, id: 'a-own', name: 'Alex Spending', owner_member_id: 'm-self' }
const joint = { ...base, id: 'a-joint', name: 'Joint', owner_member_id: null }
const theirs = { ...base, id: 'a-sam', name: "Sam's Spending", owner_member_id: 'm-other' }
const tables = {
  accounts: [own, joint, theirs].map((a) => ({ ...a, household_id: 'h-1' })),
  members: [
    { id: 'm-self', name: 'Alex', date_of_birth: '1990-05-01', email: 'a@x.test' },
    { id: 'm-other', name: 'Sam', date_of_birth: null, email: 's@x.test' },
  ],
  accounts_with_balance: [
    { ...own, balance_cents: 1_234_56, exclude_from_net_worth: false },
    { ...joint, balance_cents: 9_00, exclude_from_net_worth: true },
  ],
  account_directory: [own, joint, theirs],
}

describe('listAccounts', () => {
  it('shows a co-member spending account by name with no balance', async () => {
    const { ctx } = fakeContext({ tables })
    const { accounts } = await listAccounts(ctx)
    expect(accounts.map((a) => a.name)).toEqual(['Alex Spending', 'Joint', "Sam's Spending"])
    expect(accounts[0]).toMatchObject({
      balance_visible: true,
      balance_cents: 1_234_56,
      owner: 'Alex',
      exclude_from_net_worth: false,
    })
    expect(accounts[1]).toMatchObject({ owner: null, exclude_from_net_worth: true })
    expect(accounts[2]).toMatchObject({
      balance_visible: false,
      balance_cents: null,
      exclude_from_net_worth: null,
      owner: 'Sam',
    })
  })

  it('names the bank an openfeed account comes from', async () => {
    const offset = {
      ...own,
      source: 'openfeed',
      source_name: 'CommBank Everyday Offset',
      institution_name: 'CommBank',
      balance_cents: 1_00,
      exclude_from_net_worth: false,
    }
    const { ctx } = fakeContext({ tables: { ...tables, accounts_with_balance: [offset] } })
    const { accounts } = await listAccounts(ctx)
    expect(accounts.map((a) => a.institution)).toEqual(['CommBank', null, null])
  })
})

describe('setAccountNetWorthExclusion', () => {
  it('updates the flag on the named account in the household', async () => {
    const { ctx, state } = fakeContext({ tables })
    const result = await setAccountNetWorthExclusion(ctx, { account: 'joint', excluded: true })
    expect(state.updates).toEqual([
      {
        table: 'accounts',
        row: { exclude_from_net_worth: true },
        filters: [
          ['id', 'a-joint'],
          ['household_id', 'h-1'],
        ],
      },
    ])
    expect(result).toEqual({ id: 'a-joint', name: 'Joint', exclude_from_net_worth: true })
  })

  it('refuses an unknown or ambiguous account and reports a failed save with fixed copy', async () => {
    const { ctx } = fakeContext({ tables })
    expect(
      (await failure(setAccountNetWorthExclusion(ctx, { account: 'x', excluded: true }))).code,
    ).toBe('not_found')
    const dup = fakeContext({
      tables: { ...tables, account_directory: [own, { ...joint, name: 'Alex Spending' }] },
    })
    expect(
      (
        await failure(
          setAccountNetWorthExclusion(dup.ctx, { account: 'alex spending', excluded: true }),
        )
      ).code,
    ).toBe('invalid_details')
    const failing = fakeContext({ tables, updateError: true })
    const error = await failure(
      setAccountNetWorthExclusion(failing.ctx, { account: 'a-own', excluded: true }),
    )
    expect(error).toMatchObject({ code: 'save_failed', message: 'The record could not be saved.' })
  })
})

describe('renameAccount', () => {
  const offset = {
    ...base,
    id: 'a-offset',
    household_id: 'h-1',
    name: 'CommBank Everyday Offset',
    source: 'openfeed',
    source_name: 'CommBank Everyday Offset',
    owner_member_id: 'm-self',
  }
  const withOffset = (extra: Partial<typeof offset> = {}) => {
    const row = { ...offset, ...extra }
    return fakeContext({
      tables: {
        ...tables,
        accounts: [...tables.accounts, row],
        account_directory: [own, row],
      },
    })
  }

  it('names the account, and restores the bank name for null', async () => {
    const { ctx, state } = withOffset({ name: 'Bills' })
    expect(await renameAccount(ctx, { account: 'bills', name: 'Holiday' })).toEqual({
      id: 'a-offset',
      name: 'Holiday',
      bank_name: 'CommBank Everyday Offset',
    })
    await renameAccount(ctx, { account: 'a-offset', name: null })
    expect(state.updates.map((update) => update.row)).toEqual([
      { name: 'Holiday' },
      { name: 'CommBank Everyday Offset' },
    ])
  })

  it('refuses an Up account and a co-member account', async () => {
    const up = withOffset()
    expect((await failure(renameAccount(up.ctx, { account: 'a-own', name: 'X' }))).code).toBe(
      'invalid_details',
    )
    const theirs = withOffset({ owner_member_id: 'm-other' })
    expect(
      (await failure(renameAccount(theirs.ctx, { account: 'a-offset', name: 'X' }))).code,
    ).toBe('invalid_details')
    expect([...up.state.updates, ...theirs.state.updates]).toEqual([])
  })

  it('holds the name to 1 to 60 characters', () => {
    const valid = (name: string | null) =>
      renameAccountInput.safeParse({ account: 'a', name }).success
    expect([valid(null), valid('Bills'), valid(' '), valid('x'.repeat(61))]).toEqual([
      true,
      true,
      false,
      false,
    ])
  })
})

describe('members', () => {
  it('lists names and dates of birth without emails', async () => {
    const { ctx } = fakeContext({ tables })
    const { members } = await listMembers(ctx)
    expect(members).toEqual([
      { id: 'm-self', name: 'Alex', date_of_birth: '1990-05-01', is_you: true },
      { id: 'm-other', name: 'Sam', date_of_birth: null, is_you: false },
    ])
  })

  it('sets a co-member date of birth through the RPC', async () => {
    const { ctx, state } = fakeContext({ tables })
    await setMemberDateOfBirth(ctx, { member: 'sam', date_of_birth: '1992-02-29' })
    expect(state.rpcCalls).toEqual([
      {
        fn: 'set_member_date_of_birth',
        args: { p_member_id: 'm-other', p_date_of_birth: '1992-02-29' },
      },
    ])
    await setMemberDateOfBirth(ctx, { member: 'Sam', date_of_birth: null })
    expect(state.rpcCalls[1]?.args).toEqual({ p_member_id: 'm-other', p_date_of_birth: null })
  })

  it('rejects impossible, future, and unknown inputs', async () => {
    const { ctx, state } = fakeContext({ tables })
    for (const date_of_birth of ['2026-02-30', '2030-01-01']) {
      expect(
        (await failure(setMemberDateOfBirth(ctx, { member: 'Sam', date_of_birth }))).code,
      ).toBe('invalid_details')
    }
    expect(
      (await failure(setMemberDateOfBirth(ctx, { member: 'Nobody', date_of_birth: null }))).code,
    ).toBe('not_found')
    expect(state.rpcCalls).toEqual([])
    const failing = fakeContext({ tables, rpcError: true })
    expect(
      (await failure(setMemberDateOfBirth(failing.ctx, { member: 'Sam', date_of_birth: null })))
        .code,
    ).toBe('save_failed')
  })
})

describe('household and pay account', () => {
  const households = [
    { id: 'h-1', name: 'Home', timezone: 'Australia/Sydney', pay_account_id: 'a-own' },
  ]

  it('reports the pay account by name', async () => {
    const { ctx } = fakeContext({ tables: { ...tables, households } })
    expect(await getHousehold(ctx)).toEqual({
      id: 'h-1',
      name: 'Home',
      timezone: 'Australia/Sydney',
      pay_account: { id: 'a-own', name: 'Alex Spending' },
      pay_cycle: {
        cadence: 'fortnightly',
        payday: null,
        current_period: { from: expect.any(String), to: expect.any(String) },
        pending: null,
      },
      default_budget_line: null,
      default_budget_line_history: [],
    })
  })

  it('reports the default item in force today and its history', async () => {
    const { ctx } = fakeContext({
      tables: {
        ...tables,
        households,
        budget_line: [
          { id: 'l-old', name: 'Groceries' },
          { id: 'l-new', name: 'Food' },
        ],
        household_default_budget_line: [
          { household_id: 'h-1', valid_from: '2026-12-01', budget_line_id: null },
          { household_id: 'h-1', valid_from: '2026-07-01', budget_line_id: 'l-old' },
          { household_id: 'h-1', valid_from: '2026-09-01', budget_line_id: 'l-new' },
        ],
      },
    })
    const household = await getHousehold(ctx)
    expect(household.default_budget_line).toEqual({ id: 'l-new', name: 'Food' })
    expect(household.default_budget_line_history.map((row) => row.valid_from)).toEqual([
      '2026-07-01',
      '2026-09-01',
      '2026-12-01',
    ])
  })

  it('reports no pay account, and a missing household', async () => {
    const none = fakeContext({
      tables: { households: [{ ...households[0], pay_account_id: null }] },
    })
    expect((await getHousehold(none.ctx)).pay_account).toBeNull()
    expect(
      (await failure(getHousehold(fakeContext({ tables: { households: [] } }).ctx))).code,
    ).toBe('not_found')
  })

  it('renames the household to the trimmed name', async () => {
    const { ctx, state } = fakeContext({ tables: { ...tables, households } })
    const input = renameHouseholdInput.parse({ name: '  The Burrow  ' })
    expect(await renameHousehold(ctx, input)).toEqual({ id: 'h-1', name: 'The Burrow' })
    expect(state.updates).toEqual([
      { table: 'households', row: { name: 'The Burrow' }, filters: [['id', 'h-1']] },
    ])
  })

  it('refuses a blank or overlong name and reports a failed rename with fixed copy', async () => {
    expect(renameHouseholdInput.safeParse({ name: '   ' }).success).toBe(false)
    expect(renameHouseholdInput.safeParse({ name: 'a'.repeat(101) }).success).toBe(false)
    const failing = fakeContext({ tables: { ...tables, households }, updateError: true })
    expect(await failure(renameHousehold(failing.ctx, { name: 'Home' }))).toMatchObject({
      code: 'save_failed',
      message: 'The record could not be saved.',
    })
  })

  it('sets and clears the pay account through the RPC', async () => {
    const { ctx, state } = fakeContext({ tables })
    expect(await setPayAccount(ctx, { account: 'Joint' })).toEqual({
      pay_account: { id: 'a-joint', name: 'Joint' },
    })
    expect(await setPayAccount(ctx, { account: null })).toEqual({ pay_account: null })
    expect(state.rpcCalls).toEqual([
      { fn: 'set_household_pay_account', args: { p_account_id: 'a-joint' } },
      { fn: 'set_household_pay_account', args: { p_account_id: null } },
    ])
  })

  it('refuses an unknown account and reports an RPC failure with fixed copy', async () => {
    const { ctx } = fakeContext({ tables })
    expect((await failure(setPayAccount(ctx, { account: 'nope' }))).code).toBe('not_found')
    const failing = fakeContext({ tables, rpcError: true })
    expect(await failure(setPayAccount(failing.ctx, { account: 'Joint' }))).toMatchObject({
      code: 'save_failed',
      message: 'The record could not be saved.',
    })
  })
})

describe('listCategories', () => {
  const categories = [
    { id: 'c1', name: 'Groceries', kind: 'expense', parent_id: null, is_archived: false },
    { id: 'c2', name: 'Old', kind: 'expense', parent_id: 'c1', is_archived: true },
    { id: 'c3', name: 'Salary', kind: 'income', parent_id: null, is_archived: false },
  ]

  it('hides archived categories unless asked', async () => {
    const { ctx } = fakeContext({ tables: { categories } })
    expect((await listCategories(ctx, {})).categories.map((c) => c.id)).toEqual(['c1', 'c3'])
    expect(
      (await listCategories(ctx, { include_archived: true })).categories.map((c) => c.id),
    ).toEqual(['c1', 'c2', 'c3'])
  })
})

describe('listTransactions', () => {
  const row = (id: string, posted_at: string, extra: Record<string, unknown> = {}) => ({
    id,
    account_id: 'a-own',
    member_id: null,
    category_id: null,
    posted_at,
    amount_cents: -10_00,
    description: id,
    kind: 'expense',
    status: 'settled',
    external_category: null,
    transaction_type: 'Purchase',
    is_categorizable: true,
    up_message: null,
    up_note: null,
    notes: null,
    reviewed_at: null,
    reviewed_by_member_id: null,
    category_flagged_wrong_at: null,
    covered_from_account_id: null,
    ...extra,
  })
  const transactions = [
    row('t1', '2026-09-01T00:00:00Z', { notes: 'Dinner with Sam' }),
    row('t2', '2026-10-01T00:00:00Z', {
      external_category: 'gifts-and-charity',
      notes: "Sam's birthday",
      reviewed_at: '2026-10-02T00:00:00Z',
      reviewed_by_member_id: 'm-self',
    }),
    row('t3', '2026-09-15T00:00:00Z', {
      account_id: 'a-joint',
      kind: 'income',
      transaction_type: null,
      up_message: 'Rent',
      category_flagged_wrong_at: '2026-09-16T00:00:00Z',
    }),
  ]

  it('lists newest first with a limit and reports the total', async () => {
    const { ctx } = fakeContext({ tables: { ...tables, transactions } })
    const result = await listTransactions(ctx, { limit: 2 })
    expect(result.total).toBe(3)
    expect(result.transactions.map((t) => t.id)).toEqual(['t2', 't3'])
    expect(result.transactions[0]).toMatchObject({
      transaction_type: 'Purchase',
      is_categorizable: true,
      notes: "Sam's birthday",
      reviewed_at: '2026-10-02T00:00:00Z',
      reviewed_by_member_id: 'm-self',
      category_flagged_wrong_at: null,
    })
    expect(result.transactions[1]).toMatchObject({
      up_message: 'Rent',
      up_note: null,
      category_flagged_wrong_at: '2026-09-16T00:00:00Z',
    })
  })

  it('reports where the page spend counts, and nothing for what is not spend', async () => {
    const { ctx, state } = fakeContext({
      tables: { ...tables, transactions, budget_line: [{ id: 'l-1', name: 'Gifts' }] },
      rpcResults: {
        spend_resolution: [
          {
            transaction_id: 't2',
            target_kind: 'budget_line',
            budget_line_id: 'l-1',
            allowance_member_id: null,
            amount_cents: 10_00,
            reason: 'rule',
            rule_id: 'r-1',
          },
        ],
      },
    })
    const result = await listTransactions(ctx, { limit: 2 })
    expect(state.rpcCalls).toEqual([
      { fn: 'spend_resolution', args: { p_transaction_ids: ['t2', 't3'] } },
    ])
    expect(result.transactions[0]?.counts_toward).toEqual([
      {
        kind: 'budget_line',
        budget_line: { id: 'l-1', name: 'Gifts' },
        allowance_member: null,
        amount_cents: 10_00,
        reason: 'rule',
        rule_id: 'r-1',
      },
    ])
    expect(result.transactions[1]?.counts_toward).toEqual([])
  })

  it('names the saver a purchase was covered from, where the member can see it', async () => {
    const { ctx } = fakeContext({
      tables: {
        ...tables,
        transactions: [
          row('t1', '2026-09-01T00:00:00Z', { covered_from_account_id: 'a-own' }),
          row('t2', '2026-09-02T00:00:00Z', { covered_from_account_id: 'a-hidden' }),
          row('t3', '2026-09-03T00:00:00Z'),
        ],
      },
    })
    const result = await listTransactions(ctx, {})
    expect(result.transactions.map((t) => t.covered_from)).toEqual([
      null,
      { account_id: 'a-hidden', name: null },
      { account_id: 'a-own', name: 'Alex Spending' },
    ])
  })

  it('filters by account, kind, source category, and dates', async () => {
    const { ctx } = fakeContext({ tables: { ...tables, transactions } })
    const ids = async (input: Parameters<typeof listTransactions>[1]) =>
      (await listTransactions(ctx, input)).transactions.map((t) => t.id)
    expect(await ids({ account: 'Joint' })).toEqual(['t3'])
    expect(await ids({ kind: 'expense' })).toEqual(['t2', 't1'])
    expect(await ids({ external_category: 'gifts-and-charity' })).toEqual(['t2'])
    expect(await ids({ from: '2026-09-10', to: '2026-09-30' })).toEqual(['t3'])
    expect(await ids({ unreviewed: true })).toEqual(['t3', 't1'])
    expect(await ids({ note: 'SAM' })).toEqual(['t2', 't1'])
    expect(await ids({ note: 'sam', unreviewed: true })).toEqual(['t1'])
  })

  it('counts only a categorisable transaction as awaiting review', async () => {
    const rows = [
      row('internal', '2026-09-01T00:00:00Z', {
        kind: 'transfer',
        transaction_type: 'Transfer',
        is_categorizable: false,
      }),
      row('external', '2026-09-02T00:00:00Z', {
        kind: 'income',
        transaction_type: 'Transfer',
        is_categorizable: false,
      }),
      row('purchase', '2026-09-03T00:00:00Z', { is_categorizable: true }),
      row('salary', '2026-09-03T00:00:00Z', {
        kind: 'income',
        transaction_type: 'Salary',
        reviewed_at: '2026-09-03T00:00:00Z',
      }),
    ]
    const { ctx } = fakeContext({ tables: { ...tables, transactions: rows } })
    const result = await listTransactions(ctx, { unreviewed: true })
    expect(result.transactions.map((t) => t.id)).toEqual(['purchase'])
  })
})

describe('setTransactionNote', () => {
  const id = '11111111-1111-4111-8111-111111111111'
  const visible = { tables: { ...tables, transactions: [{ id, notes: null }] } }

  it('sets the note and marks the transaction reviewed through the RPC', async () => {
    const reviewed = {
      id,
      notes: 'Dinner',
      reviewed_at: '2026-11-20T00:00:00Z',
      reviewed_by_member_id: 'm-self',
    }
    const { ctx, state } = fakeContext({
      ...visible,
      rpcResults: { review_transaction: reviewed },
    })
    expect(await setTransactionNote(ctx, { transaction_id: id, note: ' Dinner ' })).toEqual(
      reviewed,
    )
    await setTransactionNote(ctx, { transaction_id: id, note: null })
    expect(state.rpcCalls).toEqual([
      { fn: 'review_transaction', args: { p_transaction_id: id, p_note: ' Dinner ' } },
      { fn: 'review_transaction', args: { p_transaction_id: id, p_note: '' } },
    ])
  })

  it('refuses a transaction the member cannot see and reports a failed save', async () => {
    const hidden = fakeContext({ tables })
    expect(
      (await failure(setTransactionNote(hidden.ctx, { transaction_id: id, note: 'x' }))).code,
    ).toBe('not_found')
    expect(hidden.state.rpcCalls).toEqual([])
    const failing = fakeContext({ ...visible, rpcError: true })
    expect(
      (await failure(setTransactionNote(failing.ctx, { transaction_id: id, note: 'x' }))).code,
    ).toBe('save_failed')
  })
})
