import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeCountsToward } from '../test/fixtures'
import { render, screen } from '../test/render'
import { CountsTowardPicker } from './CountsTowardPicker'

const onAction = vi.fn()

function renderPicker(overrides: Parameters<typeof makeCountsToward>[0] = {}) {
  return render(
    <CountsTowardPicker countsToward={makeCountsToward(overrides)} onAction={onAction} />,
  )
}

async function pick(name: string) {
  await userEvent.click(screen.getByRole('button', { name: 'Counts toward' }))
  await userEvent.click(await screen.findByRole('menuitem', { name }))
}

beforeEach(() => {
  vi.clearAllMocks()
  onAction.mockResolvedValue(null)
})

describe('CountsTowardPicker', () => {
  it('names where it counts and why, and sends a pick as a choice', async () => {
    renderPicker({ pending: true })
    expect(screen.getByText('By default · Counts while pending')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Counts toward' })).toHaveTextContent('Groceries')
    await userEvent.click(screen.getByRole('button', { name: 'Counts toward' }))
    expect(screen.queryByRole('menuitem', { name: 'Automatic' })).not.toBeInTheDocument()
    expect(screen.getByText('Needs')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('menuitem', { name: 'Not budgeted' }))
    expect(onAction).toHaveBeenCalledWith({ kind: 'choose', target: { kind: 'not_budgeted' } })
  })

  it('offers Automatic once chosen, and shows a refusal', async () => {
    onAction.mockResolvedValue('Spend can’t be sent there. Pick another.')
    renderPicker({ isChosen: true })
    await pick('Automatic')
    expect(onAction).toHaveBeenCalledWith({ kind: 'choose', target: null })
    expect(await screen.findByRole('alert')).toHaveTextContent('Spend can’t be sent there.')
  })

  it('makes a new payee’s pick a rule from the posting day, or a choice once unticked', async () => {
    renderPicker({ prompt: { kind: 'new_payee', payee: 'Cafe Lune' } })
    expect(screen.getByText('Pick where spending at Cafe Lune counts.')).toBeInTheDocument()
    await pick('Your allowance')
    expect(onAction).toHaveBeenCalledWith({
      kind: 'make_rule',
      payee: 'Cafe Lune',
      target: { kind: 'allowance', id: 'm1' },
      applyFrom: '2026-11-20',
    })
    await userEvent.click(screen.getByRole('checkbox', { name: 'Always send Cafe Lune there' }))
    await pick('Groceries')
    expect(onAction).toHaveBeenLastCalledWith({
      kind: 'choose',
      target: { kind: 'budget_line', id: 'l1' },
    })
  })

  it('keeps a new payee’s Automatic as a choice', async () => {
    renderPicker({ isChosen: true, prompt: { kind: 'new_payee', payee: 'Cafe Lune' } })
    await pick('Automatic')
    expect(onAction).toHaveBeenCalledWith({ kind: 'choose', target: null })
  })

  it('offers a suggested rule from now, or sets it aside', async () => {
    const target = { kind: 'budget_line', id: 'l1' } as const
    renderPicker({
      prompt: { kind: 'suggest_rule', payee: 'Cafe Lune', target, name: 'Groceries', count: 3 },
    })
    expect(
      screen.getByText('You’ve sent Cafe Lune to Groceries 3 times. Always send it there?'),
    ).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Make it a rule' }))
    expect(onAction).toHaveBeenCalledWith({
      kind: 'make_rule',
      payee: 'Cafe Lune',
      target,
      applyFrom: null,
    })
    await userEvent.click(screen.getByRole('button', { name: 'Not now' }))
    expect(onAction).toHaveBeenLastCalledWith({
      kind: 'dismiss_suggestion',
      payee: 'Cafe Lune',
      target,
    })
  })
})
