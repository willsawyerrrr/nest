import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '../test/render'
import { PayeesSection } from './PayeesSection'

const hooks = vi.hoisted(() => ({
  usePayeeSetup: vi.fn(),
  screenProps: null as Record<string, unknown> | null,
}))

vi.mock('../components/LoadingScreen', () => ({
  LoadingScreen: () => <div data-testid="loading" />,
}))
vi.mock('../hooks/usePayeeSetup', () => ({ usePayeeSetup: hooks.usePayeeSetup }))
vi.mock('../components/PayeesScreen', () => ({
  PayeesScreen: (props: Record<string, unknown>) => {
    hooks.screenProps = props
    return <div data-testid="payees-screen" />
  },
}))

const send = vi.fn()
const dismiss = vi.fn()
const presentation = { toSort: [], sorted: [], choices: [] }

beforeEach(() => {
  vi.clearAllMocks()
  hooks.usePayeeSetup.mockReturnValue({ presentation, failed: false, send, dismiss })
})

describe('PayeesSection', () => {
  it('passes the lists and actions through', () => {
    render(<PayeesSection />)
    expect(hooks.screenProps).toEqual({ presentation, onSend: send, onDismiss: dismiss })
  })

  it('loads, then says when the spend could not be read', () => {
    hooks.usePayeeSetup.mockReturnValue({ presentation: null, failed: false, send, dismiss })
    const { rerender } = render(<PayeesSection />)
    expect(screen.getByTestId('loading')).toBeInTheDocument()
    hooks.usePayeeSetup.mockReturnValue({ presentation: null, failed: true, send, dismiss })
    rerender(<PayeesSection />)
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load spending by payee.')
  })
})
