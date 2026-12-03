import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeReviewTransaction, makeSpendRule, makeSpendTargets } from '../test/fixtures'
import { makeWrapper } from '../test/queryWrapper'
import { fetchPayeeChoices, useCountsToward, useSpendTargets } from './useCountsToward'

const targets = makeSpendTargets()

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  select: vi.fn(),
  lines: null as unknown[] | null,
  memberLoading: false,
}))

vi.mock('../lib/supabase', () => ({
  supabase: { rpc: mocks.rpc, from: () => ({ select: mocks.select }) },
}))
vi.mock('./useBudgetLines', () => ({
  useBudgetLines: () => ({ allBaselineLines: mocks.lines }),
}))
vi.mock('./useMemberAllowances', () => ({
  useMemberAllowances: () => ({ allowances: targets.allowances }),
}))
vi.mock('./useMembers', () => ({ useMembers: () => ({ members: targets.members }) }))
vi.mock('./useCurrentMember', () => ({
  useCurrentMember: () => ({ member: targets.members[0], loading: mocks.memberLoading }),
}))

const resolution = {
  transaction_id: 't1',
  status: 'settled',
  target_kind: 'budget_line',
  budget_line_id: 'l1',
  allowance_member_id: null,
  reason: 'default',
}

function respond(overrides: Record<string, { data: unknown; error: unknown }> = {}) {
  mocks.rpc.mockImplementation((name: string) =>
    Promise.resolve(
      overrides[name] ?? {
        data: name === 'spend_resolution' ? [resolution] : [],
        error: null,
      },
    ),
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.lines = targets.lines as unknown[]
  mocks.memberLoading = false
  respond()
  mocks.select.mockResolvedValue({ data: [], error: null })
})

afterEach(() => localStorage.clear())

const transactions = [makeReviewTransaction()]

async function loaded() {
  const hook = renderHook(() => useCountsToward(transactions), { wrapper: makeWrapper() })
  await waitFor(() => expect(hook.result.current.byId.get('t1')?.prompt).toBeTruthy())
  return hook
}

describe('useSpendTargets', () => {
  it('waits for every read, then names the signed-in member', () => {
    mocks.memberLoading = true
    const waiting = renderHook(() => useSpendTargets(), { wrapper: makeWrapper() })
    expect(waiting.result.current.targets).toBeNull()
    mocks.memberLoading = false
    const ready = renderHook(() => useSpendTargets(), { wrapper: makeWrapper() })
    expect(ready.result.current.targets?.currentMemberId).toBe('m1')
  })
})

describe('fetchPayeeChoices', () => {
  it('reads nothing for no payees, and throws a failed read', async () => {
    expect(await fetchPayeeChoices([])).toEqual([])
    respond({ payee_spend_choices: { data: null, error: new Error('down') } })
    await expect(fetchPayeeChoices(['cafe'])).rejects.toThrow('down')
  })
})

describe('useCountsToward', () => {
  it('reads where each transaction counts and the prompt its payee raises', async () => {
    const { result } = await loaded()
    expect(mocks.rpc).toHaveBeenCalledWith('spend_resolution', { p_transaction_ids: ['t1'] })
    expect(mocks.rpc).toHaveBeenCalledWith('payee_spend_choices', { p_payees: ['cafe lune'] })
    expect(result.current.byId.get('t1')).toMatchObject({
      name: 'Groceries',
      prompt: { kind: 'new_payee', payee: 'Cafe Lune' },
    })
  })

  it('raises no prompt when the choices or rules cannot be read', async () => {
    respond({ payee_spend_choices: { data: null, error: new Error('down') } })
    const failedChoices = renderHook(() => useCountsToward(transactions), {
      wrapper: makeWrapper(),
    })
    await waitFor(() => expect(failedChoices.result.current.byId.size).toBe(1))
    expect(failedChoices.result.current.byId.get('t1')?.prompt).toBeNull()

    respond()
    mocks.select.mockResolvedValue({ data: null, error: new Error('down') })
    const failedRules = renderHook(() => useCountsToward(transactions), { wrapper: makeWrapper() })
    await waitFor(() => expect(failedRules.result.current.byId.size).toBe(1))
    expect(failedRules.result.current.byId.get('t1')?.prompt).toBeNull()
  })

  it('raises no prompt for a payee a rule catches', async () => {
    mocks.select.mockResolvedValue({ data: [makeSpendRule()], error: null })
    const { result } = renderHook(() => useCountsToward(transactions), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.byId.size).toBe(1))
    expect(result.current.byId.get('t1')?.prompt).toBeNull()
  })

  it('is empty before the transactions, targets or resolution land', async () => {
    const none = renderHook(() => useCountsToward(null), { wrapper: makeWrapper() })
    expect(none.result.current.byId.size).toBe(0)
    mocks.lines = null
    const noTargets = renderHook(() => useCountsToward(transactions), { wrapper: makeWrapper() })
    expect(noTargets.result.current.byId.size).toBe(0)
    mocks.lines = targets.lines as unknown[]
    respond({ spend_resolution: { data: null, error: new Error('down') } })
    const failed = renderHook(() => useCountsToward(transactions), { wrapper: makeWrapper() })
    await waitFor(() =>
      expect(mocks.rpc).toHaveBeenCalledWith('spend_resolution', expect.anything()),
    )
    expect(failed.result.current.byId.size).toBe(0)
  })

  it('sends a transaction somewhere, or back to automatic', async () => {
    const { result } = await loaded()
    let failure: string | null = 'unset'
    await act(async () => {
      failure = await result.current.perform('t1', {
        kind: 'choose',
        target: { kind: 'not_budgeted' },
      })
    })
    expect(failure).toBeNull()
    expect(mocks.rpc).toHaveBeenCalledWith('set_transaction_spend_target', {
      p_transaction_id: 't1',
      p_target_kind: 'not_budgeted',
    })
    await act(async () => {
      await result.current.perform('t1', { kind: 'choose', target: null })
    })
    expect(mocks.rpc).toHaveBeenCalledWith('clear_transaction_spend_target', {
      p_transaction_id: 't1',
    })
  })

  it('returns a refused choice’s copy', async () => {
    const { result } = await loaded()
    respond({
      set_transaction_spend_target: { data: null, error: { message: 'spend_target_invalid' } },
    })
    let failure: string | null = null
    await act(async () => {
      failure = await result.current.perform('t1', {
        kind: 'choose',
        target: { kind: 'not_budgeted' },
      })
    })
    expect(failure).toBe('Spend can’t be sent there. Pick another.')
  })

  it('makes a payee rule, returning a refusal’s copy', async () => {
    const { result } = await loaded()
    const action = {
      kind: 'make_rule',
      payee: 'Cafe Lune',
      target: { kind: 'budget_line', id: 'l1' },
      applyFrom: '2026-11-20',
    } as const
    await act(async () => {
      expect(await result.current.perform('t1', action)).toBeNull()
    })
    expect(mocks.rpc).toHaveBeenCalledWith('create_spend_rule', {
      p_target_kind: 'budget_line',
      p_budget_line_id: 'l1',
      p_description_pattern: 'Cafe Lune',
      p_description_match: 'equals',
      p_apply_from: '2026-11-20',
    })
    respond({ create_spend_rule: { data: null, error: { message: 'spend_target_inactive' } } })
    await act(async () => {
      expect(await result.current.perform('t1', action)).toBe('This item has stopped by that day.')
    })
  })

  it('sets a suggestion aside in this browser', async () => {
    const { result } = await loaded()
    await act(async () => {
      expect(
        await result.current.perform('t1', {
          kind: 'dismiss_suggestion',
          payee: 'Cafe Lune',
          target: { kind: 'not_budgeted' },
        }),
      ).toBeNull()
    })
    expect(localStorage.getItem('dismissedRuleSuggestions')).toBe('["cafe lune|not_budgeted:"]')
  })
})
