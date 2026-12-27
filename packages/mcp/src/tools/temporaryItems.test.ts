import { describe, expect, it } from 'vitest'
import { failure } from '../test/failure.ts'
import { fakeContext } from '../test/fakeContext.ts'
import {
  addTemporaryItem,
  deleteTemporaryItem,
  listTemporaryItems,
  updateTemporaryItem,
} from './temporaryItems.ts'

const ID = '8f14e45f-ceea-4d7a-8f4e-6c1f3f6b2a10'
const line = {
  id: ID,
  household_id: 'h-1',
  line_group: 'temporary',
  name: 'Rego',
  amount_cents: 40_00,
  frequency: 'fortnightly',
  interval_count: null,
  breakdown_id: null,
  is_gift_line: false,
  retired_on: '2027-01-02',
}

describe('temporary items', () => {
  it('lists Temporary lines alone, by last active day, per fortnight', async () => {
    const { ctx } = fakeContext({
      tables: {
        budget_line: [
          line,
          {
            ...line,
            id: 'i-2',
            name: 'Soon',
            amount_cents: 60_00,
            frequency: 'every_n_weeks',
            interval_count: 3,
            retired_on: '2026-11-01',
          },
          { ...line, id: 'i-3', name: 'Rent', line_group: 'needs', retired_on: null },
        ],
      },
    })
    const { items } = await listTemporaryItems(ctx)
    expect(items).toEqual([
      {
        id: 'i-2',
        name: 'Soon',
        contribution_cents: 40_00,
        target_date: '2026-10-31',
        weekly_cents: 20_00,
        fortnightly_cents: 40_00,
        monthly_cents: 86_67,
        managed_in_up: false,
      },
      expect.objectContaining({
        name: 'Rego',
        target_date: '2027-01-01',
        managed_in_up: false,
      }),
    ])
  })

  it('adds a fortnightly line ending after its target date', async () => {
    const { ctx, state } = fakeContext()
    await addTemporaryItem(ctx, {
      name: 'Rego',
      contribution_cents: 40_00,
      target_date: '2026-12-31',
    })
    expect(state.inserts).toEqual([
      {
        table: 'budget_line',
        row: {
          household_id: 'h-1',
          line_group: 'temporary',
          name: 'Rego',
          amount_cents: 40_00,
          frequency: 'fortnightly',
          retired_on: '2027-01-01',
        },
      },
    ])
  })

  it('reports a failed add with fixed copy', async () => {
    const { ctx } = fakeContext({ insertError: true })
    const error = await failure(
      addTemporaryItem(ctx, { name: 'R', contribution_cents: 1, target_date: '2027-01-01' }),
    )
    expect(error.code).toBe('save_failed')
    expect(error.message).not.toContain('upstream')
  })

  it("refuses to change or delete a Maybuy's instalments", async () => {
    const { ctx, state } = fakeContext({
      tables: { budget_line: [{ ...line, managed_by: 'up' }] },
    })
    const refused = { code: 'managed_in_up' }
    expect(await failure(updateTemporaryItem(ctx, { id: ID, name: 'X' }))).toMatchObject(refused)
    expect(await failure(deleteTemporaryItem(ctx, { id: ID }))).toMatchObject(refused)
    expect(state.updates).toEqual([])
    expect((await listTemporaryItems(ctx)).items[0]!.managed_in_up).toBe(true)
  })

  it('updates only the fields given', async () => {
    const { ctx, state } = fakeContext({ tables: { budget_line: [line] } })
    const updated = await updateTemporaryItem(ctx, { id: ID, target_date: '2027-03-01' })
    expect(state.updates[0]).toMatchObject({
      table: 'budget_line',
      row: { retired_on: '2027-03-02' },
    })
    expect(updated).toEqual({
      id: ID,
      name: 'Rego',
      contribution_cents: 40_00,
      target_date: '2027-03-01',
    })
  })

  it('makes a line with a new contribution fortnightly', async () => {
    const { ctx, state } = fakeContext({
      tables: { budget_line: [{ ...line, frequency: 'every_n_weeks', interval_count: 3 }] },
    })
    const updated = await updateTemporaryItem(ctx, {
      id: ID,
      name: 'Car',
      contribution_cents: 5_00,
    })
    expect(state.updates[0]?.row).toEqual({
      name: 'Car',
      amount_cents: 5_00,
      frequency: 'fortnightly',
      interval_count: null,
      foreign_currency: null,
      foreign_amount_cents: null,
    })
    expect(updated).toMatchObject({ name: 'Car', contribution_cents: 5_00 })
  })

  it('writes nothing when no field is given, and reports a failed update', async () => {
    const { ctx, state } = fakeContext({ tables: { budget_line: [line] }, updateError: true })
    await expect(updateTemporaryItem(ctx, { id: ID })).resolves.toMatchObject({ name: 'Rego' })
    expect(state.updates).toEqual([])
    expect((await failure(updateTemporaryItem(ctx, { id: ID, name: 'X' }))).code).toBe(
      'save_failed',
    )
  })

  it('refuses an id that is not a Temporary line', async () => {
    const { ctx } = fakeContext({ tables: { budget_line: [{ ...line, line_group: 'needs' }] } })
    expect((await failure(updateTemporaryItem(ctx, { id: ID, name: 'X' }))).code).toBe('not_found')
    expect((await failure(deleteTemporaryItem(ctx, { id: ID }))).code).toBe('not_found')
  })

  it('deletes a line', async () => {
    const { ctx, state } = fakeContext({ tables: { budget_line: [line] } })
    await expect(deleteTemporaryItem(ctx, { id: ID })).resolves.toEqual({ id: ID })
    expect(state.deletes[0]?.table).toBe('budget_line')
  })
})
