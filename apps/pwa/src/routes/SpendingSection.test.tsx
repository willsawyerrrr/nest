import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '../test/render'
import { SpendingSection } from './SpendingSection'

const hooks = vi.hoisted(() => ({
  budgetLines: { loading: false } as Record<string, unknown>,
  usePlanningMode: vi.fn(() => ({ active: false })),
  screenProps: null as Record<string, unknown> | null,
}))

vi.mock('../components/LoadingScreen', () => ({
  LoadingScreen: () => <div data-testid="loading" />,
}))
vi.mock('../hooks/useBudgetLines', () => ({ useBudgetLines: () => hooks.budgetLines }))
vi.mock('../hooks/useGifts', () => ({ useGifts: () => ({ loading: false }) }))
vi.mock('../hooks/useBreakdowns', () => ({ useBreakdowns: () => ({ loading: false }) }))
vi.mock('../hooks/useMembers', () => ({
  useMembers: () => ({ loading: false, members: [{ id: 'm1', name: 'Ada' }] }),
}))
vi.mock('../hooks/useCurrentMember', () => ({
  useCurrentMember: () => ({ loading: false, member: { id: 'm1' } }),
}))
vi.mock('../hooks/useMemberAllowances', () => ({
  useMemberAllowances: () => ({ loading: false, allowances: [] }),
}))
vi.mock('../hooks/useActualSpend', () => ({ useActualSpend: () => ({ periods: null }) }))
vi.mock('../components/PlanningModeProvider', () => ({ usePlanningMode: hooks.usePlanningMode }))
vi.mock('../components/SpendRulesModal', () => ({
  SpendRulesModal: ({ rules, onClose }: { rules: { title: string }; onClose: () => void }) => (
    <button type="button" onClick={onClose}>
      {rules.title}
    </button>
  ),
}))
vi.mock('../components/SpendingScreen', () => ({
  SpendingScreen: (props: Record<string, unknown>) => {
    hooks.screenProps = props
    return <div data-testid="spending-screen" />
  },
}))

afterEach(() => hooks.usePlanningMode.mockReturnValue({ active: false }))

function loaded() {
  hooks.budgetLines = { loading: false, liveLines: [], allLines: [], today: '2026-06-01' }
}

describe('SpendingSection', () => {
  it('shows the loading screen until every source loads', () => {
    hooks.budgetLines = { loading: true }
    render(<SpendingSection />)
    expect(screen.getByTestId('loading')).toBeInTheDocument()
  })

  it('hands the screen the plan, members and spend', () => {
    loaded()
    render(<SpendingSection />)
    expect(screen.getByTestId('spending-screen')).toBeInTheDocument()
    expect(hooks.screenProps).toMatchObject({
      today: '2026-06-01',
      members: [{ id: 'm1', name: 'Ada' }],
      currentMemberId: 'm1',
      actual: { periods: null },
    })
  })

  it('opens a target’s rules sheet, and offers none in planning mode', async () => {
    loaded()
    render(<SpendingSection />)
    act(() =>
      (hooks.screenProps!.onOpenRules as (rules: unknown) => void)({
        target: { kind: 'not_budgeted' },
        title: 'Not budgeted rules',
      }),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Not budgeted rules' }))
    expect(screen.queryByRole('button', { name: 'Not budgeted rules' })).toBeNull()

    hooks.usePlanningMode.mockReturnValue({ active: true })
    render(<SpendingSection />)
    expect(hooks.screenProps?.onOpenRules).toBeUndefined()
  })
})
