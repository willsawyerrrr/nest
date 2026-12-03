import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setBudgetDraft, takeBudgetDraft } from '../lib/promoteDraft'
import { act, render, screen } from '../test/render'
import { BudgetSection } from './BudgetSection'

const hooks = vi.hoisted(() => ({
  useBudgetLines: vi.fn(),
  lifespans: {
    loading: false,
    countedSpendIds: new Set<string>(),
    defaultHistory: [],
    retire: vi.fn(),
    changeFrom: vi.fn(),
  },
  useTemporaryItems: vi.fn(),
  useGoals: vi.fn(),
  useGifts: vi.fn(),
  useBreakdowns: vi.fn(),
  useAccountDirectory: vi.fn(),
  useSuperProfiles: vi.fn(),
  useMembers: vi.fn(() => ({ loading: false, members: [] as unknown[] })),
  useMemberAllowances: vi.fn((): Record<string, unknown> => ({ loading: false, allowances: [] })),
  useCurrentMember: vi.fn(() => ({
    loading: false,
    member: { id: 'm1' } as { id: string } | null,
  })),
  usePlanningMode: vi.fn(() => ({ active: false })),
  derivedEditor: vi.fn(),
  screenProps: null as Record<string, unknown> | null,
}))

vi.mock('../components/LoadingScreen', () => ({
  LoadingScreen: () => <div data-testid="loading" />,
}))
vi.mock('../hooks/useBudgetLines', () => ({ useBudgetLines: hooks.useBudgetLines }))
vi.mock('../hooks/useBudgetLineLifespans', () => ({
  useBudgetLineLifespans: () => hooks.lifespans,
}))
vi.mock('../hooks/useTemporaryItems', () => ({ useTemporaryItems: hooks.useTemporaryItems }))
vi.mock('../hooks/useGoals', () => ({ useGoals: hooks.useGoals }))
vi.mock('../hooks/useGifts', () => ({ useGifts: hooks.useGifts }))
vi.mock('../hooks/useBreakdowns', () => ({ useBreakdowns: hooks.useBreakdowns }))
vi.mock('../hooks/useActualSpend', () => ({ useActualSpend: () => ({ periods: null }) }))
vi.mock('../hooks/useAccountDirectory', () => ({
  useAccountDirectory: hooks.useAccountDirectory,
}))
vi.mock('../hooks/useSuperProfiles', () => ({ useSuperProfiles: hooks.useSuperProfiles }))
vi.mock('../hooks/useMembers', () => ({ useMembers: hooks.useMembers }))
vi.mock('../hooks/useCurrentMember', () => ({ useCurrentMember: hooks.useCurrentMember }))
vi.mock('../hooks/useMemberAllowances', () => ({
  useMemberAllowances: hooks.useMemberAllowances,
}))
vi.mock('../hooks/useDerivedLineEditor', () => ({
  useDerivedLineEditor: () => hooks.derivedEditor,
}))
vi.mock('../components/PlanningModeProvider', () => ({ usePlanningMode: hooks.usePlanningMode }))
vi.mock('../components/SpendRulesModal', () => ({
  SpendRulesModal: ({ rules, onClose }: { rules: { title: string }; onClose: () => void }) => (
    <button type="button" onClick={onClose}>
      {rules.title}
    </button>
  ),
}))
vi.mock('../components/BudgetScreen', () => ({
  BudgetScreen: (props: Record<string, unknown>) => {
    hooks.screenProps = props
    return <div data-testid="budget-screen" />
  },
}))

afterEach(() => hooks.usePlanningMode.mockReturnValue({ active: false }))

function loadedHooks() {
  hooks.useBudgetLines.mockReturnValue({
    loading: false,
    lines: [],
    liveLines: [],
    today: '2026-06-01',
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
  })
  hooks.useTemporaryItems.mockReturnValue({
    loading: false,
    items: [],
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
  })
  hooks.useGoals.mockReturnValue({ loading: false, goals: [] })
  hooks.useGifts.mockReturnValue({ loading: false, budgets: [] })
  hooks.useBreakdowns.mockReturnValue({
    loading: false,
    breakdowns: [],
    items: [],
    update: vi.fn(),
  })
  hooks.useAccountDirectory.mockReturnValue({ loading: false, accounts: [] })
  hooks.useSuperProfiles.mockReturnValue({ loading: false, profiles: [] })
}

describe('BudgetSection', () => {
  it('shows the loading screen until every source loads', () => {
    hooks.useBudgetLines.mockReturnValue({ loading: true })
    hooks.useTemporaryItems.mockReturnValue({ loading: false })
    hooks.useGoals.mockReturnValue({ loading: false })
    hooks.useGifts.mockReturnValue({ loading: false })
    hooks.useBreakdowns.mockReturnValue({ loading: false })
    hooks.useAccountDirectory.mockReturnValue({ loading: false })
    hooks.useSuperProfiles.mockReturnValue({ loading: false })
    render(<BudgetSection />)
    expect(screen.getByTestId('loading')).toBeInTheDocument()
  })

  it('renders the budget screen and maps goals, accounts, and breakdowns', () => {
    hooks.useBudgetLines.mockReturnValue({
      loading: false,
      lines: [],
      liveLines: [],
      today: '2026-06-01',
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
    })
    hooks.useTemporaryItems.mockReturnValue({
      loading: false,
      items: [],
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
    })
    hooks.useGoals.mockReturnValue({
      loading: false,
      goals: [{ id: 'g1', name: 'House', linked_account_id: 'a2' }],
    })
    hooks.useGifts.mockReturnValue({ loading: false, budgets: [] })
    hooks.useBreakdowns.mockReturnValue({
      loading: false,
      breakdowns: [{ id: 'b1', name: 'Meds', line_group: 'needs' }],
      items: [],
      update: vi.fn(),
    })
    hooks.useAccountDirectory.mockReturnValue({
      loading: false,
      accounts: [{ id: 'a1', name: 'Spending' }],
    })
    hooks.useSuperProfiles.mockReturnValue({ loading: false, profiles: [] })
    render(<BudgetSection />)
    expect(screen.getByTestId('budget-screen')).toBeInTheDocument()
    expect(hooks.screenProps?.goals).toEqual([{ id: 'g1', name: 'House', linkedAccountId: 'a2' }])
    expect(hooks.screenProps?.accounts).toEqual([{ id: 'a1', name: 'Spending' }])
    expect(hooks.screenProps?.breakdowns).toEqual([{ id: 'b1', name: 'Meds', line_group: 'needs' }])
    expect(hooks.screenProps?.onUpdateDerivedLine).toBe(hooks.derivedEditor)
  })

  it('hands a promoted wishlist draft to the screen and clears it once consumed', () => {
    setBudgetDraft({ name: 'New couch', amountCents: 3_500_00 })
    loadedHooks()
    render(<BudgetSection />)

    expect(hooks.screenProps?.promoteDraft).toEqual({ name: 'New couch', amountCents: 3_500_00 })
    expect(takeBudgetDraft()).toBeNull()

    act(() => (hooks.screenProps!.onPromoteConsumed as () => void)())
    expect(hooks.screenProps?.promoteDraft).toBeNull()
  })

  it('withholds the derived-line editor in planning mode so derived lines are read-only', () => {
    hooks.usePlanningMode.mockReturnValue({ active: true })
    loadedHooks()
    render(<BudgetSection />)
    expect(hooks.screenProps?.onUpdateDerivedLine).toBeUndefined()
  })

  it('opens a target’s rules sheet, and offers none in planning mode', async () => {
    loadedHooks()
    render(<BudgetSection />)
    act(() =>
      (hooks.screenProps!.onOpenRules as (rules: unknown) => void)({
        target: { kind: 'not_budgeted' },
        title: 'Not budgeted rules',
      }),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Not budgeted rules' }))
    expect(screen.queryByRole('button', { name: 'Not budgeted rules' })).toBeNull()

    hooks.usePlanningMode.mockReturnValue({ active: true })
    render(<BudgetSection />)
    expect(hooks.screenProps?.onOpenRules).toBeUndefined()
  })

  it('offers Stop budgeting and Change from a date outside planning mode only', () => {
    loadedHooks()
    render(<BudgetSection />)
    expect(hooks.screenProps?.today).toBe('2026-06-01')
    expect(hooks.screenProps?.countedSpendIds).toBe(hooks.lifespans.countedSpendIds)
    expect(hooks.screenProps?.onRetireLine).toBe(hooks.lifespans.retire)
    expect(hooks.screenProps?.onChangeLineFrom).toBe(hooks.lifespans.changeFrom)
    const isDefaultFrom = hooks.screenProps?.isDefaultFrom as (id: string, day: string) => boolean
    expect(isDefaultFrom('l1', '2026-06-01')).toBe(false)

    hooks.usePlanningMode.mockReturnValue({ active: true })
    render(<BudgetSection />)
    expect(hooks.screenProps?.onRetireLine).toBeUndefined()
    expect(hooks.screenProps?.onChangeLineFrom).toBeUndefined()
  })

  it('hands the screen the members and their allowances with the allowance edit', () => {
    loadedHooks()
    const update = vi.fn()
    hooks.useMembers.mockReturnValue({ loading: false, members: [{ id: 'm1', name: 'Ada' }] })
    hooks.useMemberAllowances.mockReturnValue({
      loading: false,
      allowances: [{ id: 'al1', member_id: 'm1' }],
      update,
    })
    render(<BudgetSection />)

    expect(hooks.screenProps?.members).toEqual([{ id: 'm1', name: 'Ada' }])
    expect(hooks.screenProps?.allowances).toEqual([{ id: 'al1', member_id: 'm1' }])
    expect(hooks.screenProps?.currentMemberId).toBe('m1')
    expect(hooks.screenProps?.onUpdateAllowance).toBe(update)
  })
})
