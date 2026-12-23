import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeInflow, makePayCycle } from '../test/fixtures'
import { act, render, screen } from '../test/render'
import { InflowsSection } from './InflowsSection'

const hooks = vi.hoisted(() => ({
  useMembers: vi.fn(),
  useInflows: vi.fn(),
  offerFor: vi.fn(),
  planning: false,
  screenProps: null as Record<string, unknown> | null,
}))

vi.mock('../components/LoadingScreen', () => ({
  LoadingScreen: () => <div data-testid="loading" />,
}))
vi.mock('../components/PlanningModeProvider', () => ({
  usePlanningMode: () => ({ active: hooks.planning }),
}))
vi.mock('../hooks/useMembers', () => ({ useMembers: hooks.useMembers }))
vi.mock('../hooks/useInflows', () => ({ useInflows: hooks.useInflows }))
vi.mock('../hooks/usePayCycle', () => ({
  usePayCycle: () => makePayCycle({ offerFor: hooks.offerFor }),
}))
vi.mock('../components/InflowScreen', () => ({
  InflowScreen: (props: Record<string, unknown>) => {
    hooks.screenProps = props
    return <div data-testid="inflow-screen" />
  },
}))

const members = [{ id: 'm1', name: 'Alex' }]
const saved = makeInflow({ id: 'i1' })
const input = makeInflow({ schedule: 'monthly' })

function renderLoaded(overrides: Record<string, unknown> = {}) {
  const inflows = {
    loading: false,
    inflows: [saved],
    baselineInflows: [saved],
    create: vi.fn(() => Promise.resolve()),
    update: vi.fn(() => Promise.resolve()),
    remove: vi.fn(),
    ...overrides,
  }
  hooks.useMembers.mockReturnValue({ members, loading: false })
  hooks.useInflows.mockReturnValue(inflows)
  render(<InflowsSection />)
  return inflows
}

interface Handlers {
  onCreateInflow: (inflow: unknown) => Promise<void>
  onUpdateInflow: (id: string, inflow: unknown) => Promise<void>
}

const handlers = () => hooks.screenProps as unknown as Handlers
const create = () => handlers().onCreateInflow(input)
const update = () => handlers().onUpdateInflow('i1', input)

beforeEach(() => {
  hooks.offerFor.mockClear()
  hooks.planning = false
})

describe('InflowsSection', () => {
  it('shows the loading screen until members and inflows load', () => {
    hooks.useMembers.mockReturnValue({ members: null, loading: true })
    hooks.useInflows.mockReturnValue({ loading: false })
    render(<InflowsSection />)
    expect(screen.getByTestId('loading')).toBeInTheDocument()
  })

  it('renders the inflow screen with members and inflows', () => {
    renderLoaded()
    expect(screen.getByTestId('inflow-screen')).toBeInTheDocument()
    expect(hooks.screenProps).toMatchObject({ members, inflows: [saved] })
  })

  it('considers a pay cycle switch once an inflow is added or edited', async () => {
    const inflows = renderLoaded()
    await act(create)
    expect(inflows.create).toHaveBeenCalledWith(input)
    expect(hooks.offerFor).toHaveBeenLastCalledWith([{ inflow: input }])
    await act(update)
    expect(inflows.update).toHaveBeenCalledWith('i1', input)
    expect(hooks.offerFor).toHaveBeenLastCalledWith([{ inflow: input, previous: saved }])
  })

  it('offers nothing for a failed save or a planning-mode draft', async () => {
    renderLoaded({ create: vi.fn(() => Promise.reject(new Error('down'))) })
    await expect(create()).rejects.toThrow('down')
    hooks.planning = true
    renderLoaded()
    await act(create)
    expect(hooks.offerFor).not.toHaveBeenCalled()
  })
})
