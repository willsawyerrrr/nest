import { describe, expect, it } from 'vitest'
import { ToolError } from '../errors.ts'
import { fakeContext } from '../test/fakeContext.ts'
import {
  addBudgetLine,
  deleteBudgetLine,
  keepBudgetLine,
  retireBudgetLine,
  updateBudgetLine,
} from './budgetLines.ts'

const ID = '8f14e45f-ceea-4d7a-8f4e-6c1f3f6b2a10'
const ACCOUNT = '1b6453c4-6b6d-4c1a-9a43-2f0f1a2b3c4d'
const OTHER_ACCOUNT = '2c7564d5-7c7e-4d2b-8b54-3a1a2b3c4d5e'
const line = {
  id: ID,
  household_id: 'h-1',
  name: 'Netflix',
  line_group: 'wants',
  amount_cents: 22_99,
  frequency: 'monthly',
  interval_count: null,
  management_url: null,
  breakdown_id: null,
  is_gift_line: false,
  goal_id: null,
  destination_account_id: null,
  allowance_member_id: null,
}

async function failure(run: Promise<unknown>): Promise<ToolError> {
  const error = await run.then(
    () => null,
    (caught: unknown) => caught,
  )
  expect(error).toBeInstanceOf(ToolError)
  return error as ToolError
}

describe('addBudgetLine', () => {
  it('inserts a manual line into the household, normalising the link', async () => {
    const { ctx, state } = fakeContext()
    const result = await addBudgetLine(ctx, {
      name: 'Netflix',
      group: 'wants',
      amount_cents: 22_99,
      frequency: 'monthly',
      management_url: 'netflix.com/account',
    })
    expect(state.inserts).toEqual([
      {
        table: 'budget_line',
        row: {
          household_id: 'h-1',
          name: 'Netflix',
          line_group: 'wants',
          amount_cents: 22_99,
          frequency: 'monthly',
          interval_count: null,
          management_url: 'https://netflix.com/account',
          goal_id: null,
          destination_account_id: null,
          allowance_member_id: null,
        },
      },
    ])
    expect(result).toMatchObject({ id: 'new-id', management_url: 'https://netflix.com/account' })
  })

  it('requires an interval count for an every-N frequency only', async () => {
    const { ctx } = fakeContext()
    const base = { name: 'Rego', group: 'needs', amount_cents: 1_00 } as const
    expect((await failure(addBudgetLine(ctx, { ...base, frequency: 'every_n_weeks' }))).code).toBe(
      'invalid_details',
    )
    expect(
      (await failure(addBudgetLine(ctx, { ...base, frequency: 'weekly', interval_count: 2 }))).code,
    ).toBe('invalid_details')
    await expect(
      addBudgetLine(ctx, { ...base, frequency: 'every_n_months', interval_count: 3 }),
    ).resolves.toMatchObject({ interval_count: 3 })
  })

  it('reports a failed insert with fixed copy', async () => {
    const { ctx } = fakeContext({ insertError: true })
    const error = await failure(
      addBudgetLine(ctx, { name: 'A', group: 'needs', amount_cents: 1, frequency: 'weekly' }),
    )
    expect(error.code).toBe('save_failed')
    expect(error.message).not.toContain('upstream')
  })
})

describe('updateBudgetLine', () => {
  it('changes only the given fields', async () => {
    const { ctx, state } = fakeContext({ tables: { budget_line: [line] } })
    await updateBudgetLine(ctx, { id: ID, amount_cents: 25_99 })
    expect(state.updates).toEqual([
      {
        table: 'budget_line',
        row: {
          name: 'Netflix',
          line_group: 'wants',
          amount_cents: 25_99,
          frequency: 'monthly',
          interval_count: null,
          management_url: null,
          goal_id: null,
          destination_account_id: null,
          allowance_member_id: null,
          foreign_currency: null,
          foreign_amount_cents: null,
        },
        filters: [
          ['id', ID],
          ['household_id', 'h-1'],
        ],
      },
    ])
  })

  it('clears the link with null and drops the count when the frequency becomes fixed', async () => {
    const { ctx, state } = fakeContext({
      tables: {
        budget_line: [
          {
            ...line,
            frequency: 'every_n_weeks',
            interval_count: 3,
            management_url: 'https://a.io',
          },
        ],
      },
    })
    await updateBudgetLine(ctx, { id: ID, frequency: 'weekly', management_url: null })
    expect(state.updates[0]?.row).toMatchObject({
      frequency: 'weekly',
      interval_count: null,
      management_url: null,
    })
  })

  it('refuses a line Up manages', async () => {
    const { ctx, state } = fakeContext({
      tables: { budget_line: [{ ...line, managed_by: 'up' }] },
    })
    const refused = { code: 'managed_in_up' }
    expect(await failure(updateBudgetLine(ctx, { id: ID, name: 'X' }))).toMatchObject(refused)
    expect(await failure(retireBudgetLine(ctx, { id: ID }))).toMatchObject(refused)
    expect(await failure(deleteBudgetLine(ctx, { id: ID }))).toMatchObject(refused)
    expect(state.updates).toEqual([])
  })

  it('refuses a derived line', async () => {
    const { ctx, state } = fakeContext({
      tables: { budget_line: [{ ...line, breakdown_id: 'b-1' }] },
    })
    expect((await failure(updateBudgetLine(ctx, { id: ID, name: 'X' }))).code).toBe('derived_line')
    expect(state.updates).toEqual([])
  })

  it('reports an unknown or unreadable line as not found', async () => {
    const { ctx } = fakeContext()
    expect((await failure(updateBudgetLine(ctx, { id: ID, name: 'X' }))).code).toBe('not_found')
  })

  it('reports a failed update with fixed copy', async () => {
    const { ctx } = fakeContext({ tables: { budget_line: [line] }, updateError: true })
    const error = await failure(updateBudgetLine(ctx, { id: ID, name: 'X' }))
    expect(error.code).toBe('save_failed')
  })
})

describe('budget line lifespan', () => {
  it('adds a line from a start date', async () => {
    const { ctx, state } = fakeContext()
    const result = await addBudgetLine(ctx, {
      name: 'Holiday',
      group: 'wants',
      amount_cents: 100_00,
      frequency: 'monthly',
      starts_on: '2027-03-01',
    })
    expect(state.inserts[0]?.row).toMatchObject({ starts_on: '2027-03-01' })
    expect(result.starts_on).toBe('2027-03-01')
  })

  it('changes a line from a date through change_budget_line_from, keeping the rest', async () => {
    const { ctx, state } = fakeContext({
      tables: { budget_line: [{ ...line, destination_account_id: ACCOUNT }] },
      rpcResults: { change_budget_line_from: 'replacement-id' },
    })
    const result = await updateBudgetLine(ctx, {
      id: ID,
      amount_cents: 25_99,
      change_from: '2026-11-01',
    })
    expect(state.updates).toEqual([])
    expect(state.rpcCalls).toEqual([
      {
        fn: 'change_budget_line_from',
        args: {
          p_budget_line_id: ID,
          p_change_on: '2026-11-01',
          p_line_group: 'wants',
          p_name: 'Netflix',
          p_amount_cents: 25_99,
          p_frequency: 'monthly',
          p_details: {
            goal_id: null,
            destination_account_id: ACCOUNT,
            allowance_member_id: null,
            management_url: null,
            foreign_currency: null,
            foreign_amount_cents: null,
          },
        },
      },
    ])
    expect(result).toMatchObject({ id: 'replacement-id', replaces: ID, starts_on: '2026-11-01' })
  })

  it('changes the funding account and link from a date', async () => {
    const { ctx, state } = fakeContext({
      tables: {
        budget_line: [{ ...line, destination_account_id: ACCOUNT }],
        account_directory: [{ id: OTHER_ACCOUNT }],
      },
      rpcResults: { change_budget_line_from: 'replacement-id' },
    })
    const result = await updateBudgetLine(ctx, {
      id: ID,
      destination_account_id: OTHER_ACCOUNT,
      management_url: 'netflix.com/account',
      change_from: '2026-11-01',
    })
    expect(state.rpcCalls[0]?.args).toMatchObject({
      p_details: {
        destination_account_id: OTHER_ACCOUNT,
        management_url: 'https://netflix.com/account',
      },
    })
    expect(result).toMatchObject({
      destination_account_id: OTHER_ACCOUNT,
      management_url: 'https://netflix.com/account',
    })
  })

  it('clears the funding account from a date', async () => {
    const { ctx, state } = fakeContext({
      tables: { budget_line: [{ ...line, destination_account_id: ACCOUNT }] },
      rpcResults: { change_budget_line_from: 'replacement-id' },
    })
    await updateBudgetLine(ctx, { id: ID, destination_account_id: null, change_from: '2026-11-01' })
    expect(state.rpcCalls[0]?.args).toMatchObject({ p_details: { destination_account_id: null } })
  })

  it('drops what the new group cannot carry when changing from a date', async () => {
    const { ctx, state } = fakeContext({
      tables: { budget_line: [{ ...line, destination_account_id: ACCOUNT }] },
      rpcResults: { change_budget_line_from: 'replacement-id' },
    })
    await updateBudgetLine(ctx, { id: ID, group: 'savings', change_from: '2026-11-01' })
    expect(state.rpcCalls[0]?.args).toMatchObject({
      p_line_group: 'savings',
      p_details: { destination_account_id: null },
    })
  })

  it('refuses an account the member cannot see when changing from a date', async () => {
    const { ctx, state } = fakeContext({ tables: { budget_line: [line] } })
    const error = await failure(
      updateBudgetLine(ctx, {
        id: ID,
        destination_account_id: OTHER_ACCOUNT,
        change_from: '2026-11-01',
      }),
    )
    expect(error.code).toBe('invalid_account')
    expect(state.rpcCalls).toEqual([])
  })

  it('refuses a start date with a change from a date', async () => {
    const { ctx, state } = fakeContext({ tables: { budget_line: [line] } })
    const error = await failure(
      updateBudgetLine(ctx, { id: ID, change_from: '2026-11-01', starts_on: '2026-10-01' }),
    )
    expect(error.code).toBe('invalid_details')
    expect(state.rpcCalls).toEqual([])
  })

  it('refuses deleting a line with counted spend, pointing at retiring', async () => {
    const { ctx } = fakeContext({
      tables: { budget_line: [line] },
      deleteError: true,
      failureMessage: 'budget_line_has_spend',
    })
    const error = await failure(deleteBudgetLine(ctx, { id: ID }))
    expect(error.code).toBe('has_counted_spend')
    expect(error.message).toContain('retire_budget_line')
  })

  it('deletes a line no spend has counted toward', async () => {
    const { ctx, state } = fakeContext({ tables: { budget_line: [line] } })
    await expect(deleteBudgetLine(ctx, { id: ID })).resolves.toEqual({ id: ID })
    expect(state.deletes).toHaveLength(1)
  })

  it('keeps a line due to end', async () => {
    const { ctx, state } = fakeContext({ tables: { budget_line: [line] } })
    await expect(keepBudgetLine(ctx, { id: ID })).resolves.toEqual({ id: ID, retired_on: null })
    expect(state.rpcCalls).toEqual([{ fn: 'keep_budget_line', args: { p_budget_line_id: ID } }])
  })

  it('retires a line from today by default', async () => {
    const { ctx, state } = fakeContext({ tables: { budget_line: [line] } })
    const result = await retireBudgetLine(ctx, { id: ID })
    expect(state.rpcCalls).toEqual([
      { fn: 'retire_budget_line', args: { p_budget_line_id: ID, p_retire_on: '2026-10-02' } },
    ])
    expect(result).toEqual({ id: ID, retired_on: '2026-10-02' })
  })

  it("retires from the household's own day just after its midnight", async () => {
    const { ctx, state } = fakeContext({
      tables: {
        budget_line: [line],
        households: [{ id: 'h-1', timezone: 'Australia/Brisbane' }],
      },
    })
    // 12:30am on 1 December in Brisbane; 1:30am in Sydney, 30 November in UTC.
    ctx.now = () => new Date('2026-11-30T14:30:00Z')
    expect(await retireBudgetLine(ctx, { id: ID })).toEqual({ id: ID, retired_on: '2026-12-01' })
    // 11:30pm on 30 November in Brisbane is already 1 December in Sydney.
    ctx.now = () => new Date('2026-11-30T13:30:00Z')
    expect(await retireBudgetLine(ctx, { id: ID })).toEqual({ id: ID, retired_on: '2026-11-30' })
    expect(state.rpcCalls.map((call) => call.args.p_retire_on)).toEqual([
      '2026-12-01',
      '2026-11-30',
    ])
  })

  it('names the replacement the default item needs', async () => {
    const { ctx } = fakeContext({
      tables: { budget_line: [line] },
      rpcError: true,
      failureMessage: 'budget_line_default_replacement_required',
    })
    expect((await failure(retireBudgetLine(ctx, { id: ID }))).code).toBe(
      'default_replacement_required',
    )
  })

  it('refuses retiring a derived line', async () => {
    const { ctx, state } = fakeContext({
      tables: { budget_line: [{ ...line, is_gift_line: true }] },
    })
    expect((await failure(retireBudgetLine(ctx, { id: ID }))).code).toBe('derived_line')
    expect(state.rpcCalls).toEqual([])
  })
})

describe('foreign prices', () => {
  const foreignLine = {
    ...line,
    amount_cents: 41_25,
    foreign_currency: 'USD',
    foreign_amount_cents: 27_50,
  }
  const FK_FAILURE =
    'insert or update on table "budget_line" violates foreign key constraint "budget_line_foreign_currency_fkey"'

  it('adds a line priced in another currency without an AUD amount', async () => {
    const { ctx, state } = fakeContext()
    const result = await addBudgetLine(ctx, {
      name: 'Claude',
      group: 'wants',
      foreign_currency: 'USD',
      foreign_amount_cents: 27_50,
      frequency: 'monthly',
    })
    expect(state.inserts[0]?.row).toMatchObject({
      foreign_currency: 'USD',
      foreign_amount_cents: 27_50,
    })
    expect(state.inserts[0]?.row).not.toHaveProperty('amount_cents')
    expect(result).toMatchObject({ foreign_currency: 'USD', foreign_amount_cents: 27_50 })
  })

  it('requires exactly one way of pricing a new line', async () => {
    const { ctx, state } = fakeContext()
    const base = { name: 'Claude', group: 'wants', frequency: 'monthly' } as const
    for (const pricing of [
      {},
      { amount_cents: 41_25, foreign_currency: 'USD', foreign_amount_cents: 27_50 },
      { foreign_currency: 'USD' },
      { foreign_amount_cents: 27_50 },
    ]) {
      expect((await failure(addBudgetLine(ctx, { ...base, ...pricing }))).code).toBe(
        'invalid_details',
      )
    }
    expect(state.inserts).toEqual([])
  })

  it('reports a currency with no rate as unknown_currency with fixed copy', async () => {
    const { ctx } = fakeContext({ insertError: true, failureMessage: FK_FAILURE })
    const error = await failure(
      addBudgetLine(ctx, {
        name: 'Claude',
        group: 'wants',
        foreign_currency: 'XYZ',
        foreign_amount_cents: 1_00,
        frequency: 'monthly',
      }),
    )
    expect(error.code).toBe('unknown_currency')
    expect(error.message).not.toContain('fkey')
  })

  it('reprices a foreign line without writing a stale AUD amount', async () => {
    const { ctx, state } = fakeContext({ tables: { budget_line: [foreignLine] } })
    const result = await updateBudgetLine(ctx, {
      id: ID,
      foreign_currency: 'EUR',
      foreign_amount_cents: 25_00,
    })
    expect(state.updates[0]?.row).toMatchObject({
      foreign_currency: 'EUR',
      foreign_amount_cents: 25_00,
    })
    expect(state.updates[0]?.row).not.toHaveProperty('amount_cents')
    expect(result.amount_cents).toBe(41_25)
  })

  it('keeps the foreign price when other fields change', async () => {
    const { ctx, state } = fakeContext({ tables: { budget_line: [foreignLine] } })
    await updateBudgetLine(ctx, { id: ID, name: 'Claude Pro' })
    expect(state.updates[0]?.row).toMatchObject({
      name: 'Claude Pro',
      foreign_currency: 'USD',
      foreign_amount_cents: 27_50,
    })
    expect(state.updates[0]?.row).not.toHaveProperty('amount_cents')
  })

  it('prices a foreign line in AUD from amount_cents alone', async () => {
    const { ctx, state } = fakeContext({ tables: { budget_line: [foreignLine] } })
    await updateBudgetLine(ctx, { id: ID, amount_cents: 40_00 })
    expect(state.updates[0]?.row).toMatchObject({
      amount_cents: 40_00,
      foreign_currency: null,
      foreign_amount_cents: null,
    })
  })

  it('prices a foreign line in AUD at its converted figure when the price is nulled', async () => {
    const { ctx, state } = fakeContext({ tables: { budget_line: [foreignLine] } })
    await updateBudgetLine(ctx, { id: ID, foreign_currency: null, foreign_amount_cents: null })
    expect(state.updates[0]?.row).toMatchObject({
      amount_cents: 41_25,
      foreign_currency: null,
      foreign_amount_cents: null,
    })
  })

  it('refuses an AUD amount with a foreign price, or half a foreign price', async () => {
    const { ctx, state } = fakeContext({ tables: { budget_line: [line] } })
    for (const pricing of [
      { amount_cents: 40_00, foreign_currency: 'USD', foreign_amount_cents: 27_50 },
      { foreign_currency: 'USD' },
      { foreign_currency: null, foreign_amount_cents: 27_50 },
    ]) {
      expect((await failure(updateBudgetLine(ctx, { id: ID, ...pricing }))).code).toBe(
        'invalid_details',
      )
    }
    expect(state.updates).toEqual([])
  })

  it('carries the foreign price into a change from a date', async () => {
    const { ctx, state } = fakeContext({
      tables: { budget_line: [foreignLine] },
      rpcResults: { change_budget_line_from: 'replacement-id' },
    })
    await updateBudgetLine(ctx, {
      id: ID,
      foreign_amount_cents: 30_00,
      foreign_currency: 'USD',
      change_from: '2026-11-01',
    })
    expect(state.rpcCalls[0]?.args).toMatchObject({
      p_details: { foreign_currency: 'USD', foreign_amount_cents: 30_00 },
    })
  })

  it('reports an unknown currency in a change from a date', async () => {
    const { ctx } = fakeContext({
      tables: { budget_line: [line] },
      rpcError: true,
      failureMessage: FK_FAILURE,
    })
    const error = await failure(
      updateBudgetLine(ctx, {
        id: ID,
        foreign_currency: 'XYZ',
        foreign_amount_cents: 1_00,
        change_from: '2026-11-01',
      }),
    )
    expect(error.code).toBe('unknown_currency')
  })
})

describe('temporary lines', () => {
  const temporary = {
    ...line,
    name: 'Flights',
    line_group: 'temporary',
    starts_on: '2026-09-01',
    retired_on: '2027-01-01',
  }

  it('adds one ending after its last active day', async () => {
    const { ctx, state } = fakeContext()
    const result = await addBudgetLine(ctx, {
      name: 'Flights',
      group: 'temporary',
      amount_cents: 100_00,
      frequency: 'monthly',
      ends_on: '2026-12-31',
    })
    expect(state.inserts[0]?.row).toMatchObject({
      line_group: 'temporary',
      retired_on: '2027-01-01',
    })
    expect(result).toMatchObject({ ends_on: '2026-12-31' })
  })

  it('needs an end, which no other group takes', async () => {
    const { ctx, state } = fakeContext({ tables: { budget_line: [line] } })
    const base = { name: 'Flights', amount_cents: 1_00, frequency: 'weekly' } as const
    for (const run of [
      addBudgetLine(ctx, { ...base, group: 'temporary' }),
      addBudgetLine(ctx, { ...base, group: 'wants', ends_on: '2026-12-31' }),
      updateBudgetLine(ctx, { id: ID, group: 'temporary' }),
      updateBudgetLine(ctx, { id: ID, ends_on: '2026-12-31' }),
    ]) {
      expect((await failure(run)).code).toBe('invalid_details')
    }
    expect(state.inserts).toEqual([])
    expect(state.updates).toEqual([])
  })

  it('keeps or moves the end when edited, and drops it on leaving', async () => {
    const { ctx, state } = fakeContext({ tables: { budget_line: [temporary] } })
    await updateBudgetLine(ctx, { id: ID, amount_cents: 5_00 })
    await updateBudgetLine(ctx, { id: ID, ends_on: '2027-02-28' })
    await updateBudgetLine(ctx, { id: ID, group: 'needs' })
    expect(state.updates.map((update) => update.row['retired_on'])).toEqual([
      '2027-01-01',
      '2027-03-01',
      undefined,
    ])
  })

  it('carries the end into a change from a date', async () => {
    const { ctx, state } = fakeContext({
      tables: { budget_line: [temporary] },
      rpcResults: { change_budget_line_from: 'replacement-id' },
    })
    await updateBudgetLine(ctx, { id: ID, amount_cents: 5_00, change_from: '2026-11-01' })
    expect(state.rpcCalls[0]?.args).toMatchObject({ p_details: { retired_on: '2027-01-01' } })
  })
})
