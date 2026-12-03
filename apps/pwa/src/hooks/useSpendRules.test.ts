import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NO_CONDITIONS } from '../lib/spendRules'
import { makeWrapper } from '../test/queryWrapper'
import { makeSupabaseBuilder, type SupabaseBuilder } from '../test/supabaseBuilder'
import { useRuleMove, useSpendRules } from './useSpendRules'

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  builders: {} as Record<string, SupabaseBuilder>,
  rpcResults: {} as Record<string, { data: unknown; error: unknown }>,
}))

vi.mock('../lib/supabase', () => ({ supabase: { from: mocks.from, rpc: mocks.rpc } }))
vi.mock('./useBudgetLines', () => ({
  useBudgetLines: () => ({ allLines: [{ id: 'groceries', name: 'Groceries' }] }),
}))
vi.mock('./useMembers', () => ({ useMembers: () => ({ members: [{ id: 'm1', name: 'Ada' }] }) }))
vi.mock('./useCurrentMember', () => ({ useCurrentMember: () => ({ member: { id: 'm1' } }) }))
vi.mock('./useAccountDirectory', () => ({
  useAccountDirectory: () => ({ accounts: [{ id: 'a1', name: 'Spending' }] }),
}))
vi.mock('./useTransactionReview', () => ({ useUpCategories: () => ({ categories: [] }) }))

const rule = (id: string, overrides: Record<string, unknown> = {}) => ({
  ...NO_CONDITIONS,
  id,
  target_kind: 'budget_line',
  budget_line_id: 'groceries',
  allowance_member_id: null,
  sort_order: 0,
  created_at: '',
  first_valid_from: null,
  description_pattern: id,
  description_match: 'contains',
  ...overrides,
})

const woolworths = { ...NO_CONDITIONS, description_pattern: 'woolworths' }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-03T02:00:00Z'))
  mocks.builders = {
    current_spend_rules: makeSupabaseBuilder(['select', 'order']),
    item_spend_rules: makeSupabaseBuilder(['select']),
    transactions: makeSupabaseBuilder(['select', 'gte', 'neq', 'order', 'limit']),
  }
  mocks.builders.current_spend_rules!.result = { data: [rule('a'), rule('b')], error: null }
  mocks.builders.transactions!.result = { data: [{ id: 't1' }], error: null }
  mocks.from.mockImplementation((table: string) => mocks.builders[table])
  mocks.rpcResults = {
    spend_resolution: { data: [], error: null },
    create_spend_rule: { data: 'new', error: null },
  }
  mocks.rpc.mockImplementation(
    async (name: string) => mocks.rpcResults[name] ?? { data: null, error: null },
  )
})

afterEach(() => vi.useRealTimers())

async function loaded(withWindow = true) {
  const hook = renderHook(() => useSpendRules(withWindow), { wrapper: makeWrapper() })
  await waitFor(() => expect(hook.result.current.data).not.toBeNull())
  return hook.result
}

describe('useSpendRules', () => {
  it('reads the rules, the item rules and the preview window', async () => {
    const result = await loaded()
    const data = result.current.data!
    expect(data.rules.map((r) => r.id)).toEqual(['a', 'b'])
    expect(data.transactions).toEqual([{ id: 't1' }])
    expect(data.today).toBe('2026-12-03')
    expect(data.names.currentMemberId).toBe('m1')
    expect(data.localDay('2026-12-02T14:00:00Z')).toBe('2026-12-03')
    expect(mocks.rpc).toHaveBeenCalledWith('spend_resolution', { p_start: '2026-09-04' })
    expect(mocks.builders.transactions!.gte).toHaveBeenCalledWith(
      'posted_at',
      expect.stringContaining('2026-09-0'),
    )
  })

  it('reads no window when not asked to', async () => {
    const result = await loaded(false)
    expect(result.current.data!.transactions).toEqual([])
    expect(mocks.from).not.toHaveBeenCalledWith('transactions')
  })

  it('waits for the window, and reports a failed read', async () => {
    mocks.builders.transactions!.result = { data: null, error: new Error('down') }
    const { result } = renderHook(() => useSpendRules(true), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.failed).toBe(true))
    expect(result.current.data).toBeNull()
  })

  it('reports each failed read', async () => {
    mocks.builders.current_spend_rules!.result = { data: null, error: new Error('down') }
    mocks.builders.item_spend_rules!.result = { data: null, error: new Error('down') }
    mocks.rpcResults.spend_resolution = { data: null, error: new Error('down') }
    const { result } = renderHook(() => useSpendRules(true), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.failed).toBe(true))
  })

  it('creates a rule, backdated, and puts it ahead of the rules named', async () => {
    const result = await loaded()
    let failure: string | null = 'unset'
    await act(async () => {
      failure = await result.current.create(
        { kind: 'allowance', id: 'm1' },
        woolworths,
        '2026-07-01',
        new Set(['b']),
      )
    })
    expect(failure).toBeNull()
    expect(mocks.rpc).toHaveBeenCalledWith('create_spend_rule', {
      p_target_kind: 'allowance',
      p_allowance_member_id: 'm1',
      p_description_pattern: 'woolworths',
      p_apply_from: '2026-07-01',
    })
    expect(mocks.rpc).toHaveBeenCalledWith('reorder_spend_rules', {
      p_rule_ids: ['a', 'new', 'b'],
    })
  })

  it('throws a refused create, and names a failed reorder', async () => {
    const result = await loaded()
    mocks.rpcResults.create_spend_rule = { data: null, error: { message: 'x' } }
    await expect(
      result.current.create({ kind: 'not_budgeted' }, woolworths, null, new Set()),
    ).rejects.toEqual({ message: 'x' })
    mocks.rpcResults.create_spend_rule = { data: 'new', error: null }
    mocks.rpcResults.reorder_spend_rules = { data: null, error: { message: 'down' } }
    let failure: string | null = null
    await act(async () => {
      failure = await result.current.create(
        { kind: 'budget_line', id: 'groceries' },
        woolworths,
        null,
        new Set(['a']),
      )
    })
    expect(failure).toBe('Could not reorder the rules. Please try again.')
  })

  it('updates changed conditions, and only reorders unchanged ones', async () => {
    const result = await loaded()
    await act(async () => {
      await result.current.update('b', woolworths, null, new Set())
    })
    expect(mocks.rpc).toHaveBeenCalledWith('update_spend_rule', {
      p_rule_id: 'b',
      p_description_pattern: 'woolworths',
    })
    mocks.rpc.mockClear()
    await act(async () => {
      await result.current.update(
        'b',
        { ...NO_CONDITIONS, description_pattern: 'b', description_match: 'contains' },
        null,
        new Set(['a']),
      )
    })
    expect(mocks.rpc).not.toHaveBeenCalledWith('update_spend_rule', expect.anything())
    expect(mocks.rpc).toHaveBeenCalledWith('reorder_spend_rules', { p_rule_ids: ['b', 'a'] })
  })

  it('writes a backdated edit of a rule it cannot find, and throws a refusal', async () => {
    const result = await loaded()
    await act(async () => {
      await result.current.update('gone', woolworths, '2026-07-01', new Set())
    })
    expect(mocks.rpc).toHaveBeenCalledWith('update_spend_rule', {
      p_rule_id: 'gone',
      p_description_pattern: 'woolworths',
      p_apply_from: '2026-07-01',
    })
    mocks.rpcResults.update_spend_rule = { data: null, error: { message: 'x' } }
    await expect(result.current.update('a', woolworths, null, new Set())).rejects.toEqual({
      message: 'x',
    })
  })

  it('stops a rule, and throws a refusal', async () => {
    const result = await loaded()
    await act(async () => {
      await result.current.retire('a', '2026-07-01')
    })
    expect(mocks.rpc).toHaveBeenCalledWith('delete_spend_rule', {
      p_rule_id: 'a',
      p_apply_from: '2026-07-01',
    })
    mocks.rpcResults.delete_spend_rule = { data: null, error: { message: 'x' } }
    await expect(result.current.retire('a', null)).rejects.toEqual({ message: 'x' })
  })

  it('previews a create, an edit and a stop', async () => {
    const result = await loaded()
    mocks.rpcResults.preview_spend_rule = { data: [{ transaction_id: 't1' }], error: null }
    expect(
      await result.current.preview({
        target: { kind: 'not_budgeted' },
        conditions: woolworths,
        applyFrom: '2026-07-01',
      }),
    ).toEqual([{ transaction_id: 't1' }])
    expect(mocks.rpc).toHaveBeenLastCalledWith('preview_spend_rule', {
      p_target_kind: 'not_budgeted',
      p_description_pattern: 'woolworths',
      p_apply_from: '2026-07-01',
    })
    await result.current.preview({ id: 'a', retire: true, applyFrom: '2026-07-01' })
    expect(mocks.rpc).toHaveBeenLastCalledWith('preview_spend_rule', {
      p_rule_id: 'a',
      p_retire: true,
      p_apply_from: '2026-07-01',
    })
    await result.current.preview({ applyFrom: '2026-07-01' })
    expect(mocks.rpc).toHaveBeenLastCalledWith('preview_spend_rule', {
      p_apply_from: '2026-07-01',
    })
    mocks.rpcResults.preview_spend_rule = { data: null, error: { message: 'x' } }
    await expect(result.current.preview({ applyFrom: '2026-07-01' })).rejects.toEqual({
      message: 'x',
    })
  })

  it('reorders every rule', async () => {
    const result = await loaded()
    let failure: string | null = 'unset'
    await act(async () => {
      failure = await result.current.reorder(['b', 'a'])
    })
    expect(failure).toBeNull()
    expect(mocks.rpc).toHaveBeenCalledWith('reorder_spend_rules', { p_rule_ids: ['b', 'a'] })
  })
})

describe('useRuleMove', () => {
  it('moves into an order, keeping why it failed, and ignores no order', async () => {
    const reorder = vi.fn().mockResolvedValue('failed')
    const { result } = renderHook(() => useRuleMove(reorder))
    await act(() => result.current.move(null))
    expect(reorder).not.toHaveBeenCalled()
    await act(() => result.current.move(['a']))
    expect(reorder).toHaveBeenCalledWith(['a'])
    expect(result.current.failure).toBe('failed')
  })
})
