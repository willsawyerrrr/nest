import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeBudgetLine, makeSpendTargets } from '../test/fixtures'
import { makeWrapper } from '../test/queryWrapper'
import { usePayeeSetup } from './usePayeeSetup'

const targets = makeSpendTargets({
  lines: [
    ...makeSpendTargets().lines,
    makeBudgetLine({ id: 'l3', name: 'Gym', line_group: 'wants', starts_on: '2026-10-01' }),
  ],
})

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }))

vi.mock('../lib/supabase', () => ({ supabase: { rpc: mocks.rpc, from: vi.fn() } }))
vi.mock('./useBudgetLines', () => ({
  useBudgetLines: () => ({ allBaselineLines: targets.lines }),
}))
vi.mock('./useMemberAllowances', () => ({
  useMemberAllowances: () => ({ allowances: targets.allowances }),
}))
vi.mock('./useMembers', () => ({ useMembers: () => ({ members: targets.members }) }))
vi.mock('./useCurrentMember', () => ({
  useCurrentMember: () => ({ member: targets.members[0], loading: false }),
}))

const spend = {
  payee: 'woolworths',
  description: 'Woolworths',
  target_kind: 'not_budgeted',
  budget_line_id: null,
  allowance_member_id: null,
  reason: 'default',
  spent_cents: 120_00,
  transaction_count: 3,
}

function respond(overrides: Record<string, { data: unknown; error: unknown }> = {}) {
  mocks.rpc.mockImplementation((name: string) =>
    Promise.resolve(
      overrides[name] ?? { data: name === 'payee_spend' ? [spend] : [], error: null },
    ),
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-20T02:00:00Z'))
  respond()
})

afterEach(() => {
  vi.useRealTimers()
  localStorage.clear()
})

async function loaded() {
  const hook = renderHook(() => usePayeeSetup(), { wrapper: makeWrapper() })
  await waitFor(() => expect(hook.result.current.presentation).not.toBeNull())
  return hook
}

describe('usePayeeSetup', () => {
  it('reads the past three months by payee and the choices made for them', async () => {
    const { result } = await loaded()
    expect(mocks.rpc).toHaveBeenCalledWith('payee_spend', { p_start: '2026-08-20' })
    expect(mocks.rpc).toHaveBeenCalledWith('payee_spend_choices', { p_payees: ['woolworths'] })
    expect(result.current.presentation?.toSort[0]?.payee).toBe('Woolworths')
    expect(result.current.failed).toBe(false)
  })

  it('reads no choices when that read fails', async () => {
    respond({ payee_spend_choices: { data: null, error: new Error('down') } })
    const { result } = await loaded()
    expect(result.current.presentation?.toSort[0]?.suggestion).toBeNull()
  })

  it('reports a failed spend read', async () => {
    respond({ payee_spend: { data: null, error: new Error('down') } })
    const { result } = renderHook(() => usePayeeSetup(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.failed).toBe(true))
    expect(result.current.presentation).toBeNull()
  })

  it('sends a payee as a rule over the window, or from a later item start', async () => {
    const { result } = await loaded()
    await act(async () => {
      expect(await result.current.send('Woolworths', { kind: 'budget_line', id: 'l1' })).toBeNull()
    })
    expect(mocks.rpc).toHaveBeenCalledWith(
      'create_spend_rule',
      expect.objectContaining({ p_budget_line_id: 'l1', p_apply_from: '2026-08-20' }),
    )
    await act(async () => {
      await result.current.send('Woolworths', { kind: 'budget_line', id: 'l3' })
      await result.current.send('Woolworths', { kind: 'budget_line', id: 'gone' })
      await result.current.send('Woolworths', { kind: 'not_budgeted' })
    })
    expect(mocks.rpc).toHaveBeenCalledWith(
      'create_spend_rule',
      expect.objectContaining({ p_budget_line_id: 'l3', p_apply_from: '2026-10-01' }),
    )
    expect(mocks.rpc).toHaveBeenCalledWith(
      'create_spend_rule',
      expect.objectContaining({ p_target_kind: 'not_budgeted', p_apply_from: '2026-08-20' }),
    )
  })

  it('returns a refused send’s copy, and sets a suggestion aside', async () => {
    const { result } = await loaded()
    respond({
      create_spend_rule: { data: null, error: { message: 'spend_rule_apply_from_future' } },
    })
    await act(async () => {
      expect(await result.current.send('Woolworths', { kind: 'not_budgeted' })).toBe(
        'Pick today or an earlier day.',
      )
    })
    act(() => result.current.dismiss('Woolworths', { kind: 'not_budgeted' }))
    expect(localStorage.getItem('dismissedRuleSuggestions')).toBe('["woolworths|not_budgeted:"]')
  })
})
