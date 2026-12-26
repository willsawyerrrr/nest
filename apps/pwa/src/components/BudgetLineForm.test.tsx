import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ITEM_OVERDRAWS_ALLOWANCE, SOLE_MEMBER_ALLOWANCE } from '../lib/allowances'
import { LIFESPAN_COPY } from '../lib/budgetLineLifespan'
import type { ExchangeRate } from '../lib/foreignPrice'
import { MANAGED_IN_UP_COPY } from '../lib/managedInUp'
import { makeBudgetLine } from '../test/fixtures'
import { render, screen, waitFor } from '../test/render'
import { enter } from '../test/userInput'
import { BudgetLineForm } from './BudgetLineForm'

const TODAY = '2026-06-01'

/** Picks an option from a Mantine `Select` identified by its label. */
async function selectOption(
  user: ReturnType<typeof userEvent.setup>,
  label: RegExp,
  option: string,
) {
  await user.click(screen.getByRole('combobox', { name: label }))
  await user.click(await screen.findByRole('option', { name: option }))
}

describe('BudgetLineForm', () => {
  it('submits a new line with dollars converted to cents', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<BudgetLineForm today={TODAY} defaultGroup="wants" onSubmit={onSubmit} />)

    await enter(user, screen.getByLabelText(/name/i), 'Dining out')
    await enter(user, screen.getByLabelText(/amount/i), '250.50')
    await user.click(screen.getByRole('button', { name: /add item/i }))

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith({
        line_group: 'wants',
        name: 'Dining out',
        amount_cents: 250_50,
        frequency: 'fortnightly',
        interval_count: null,
        goal_id: null,
        breakdown_id: null,
        destination_account_id: null,
        gift_recipient_member_id: null,
        is_gift_line: false,
        management_url: null,
        allowance_member_id: null,
      }),
    )
  })

  it('seeds the name and amount from a wishlist promote draft', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(
      <BudgetLineForm
        today={TODAY}
        draft={{ name: 'New couch', amountCents: 3_500_00 }}
        defaultGroup="discretionary"
        onSubmit={onSubmit}
      />,
    )

    expect(screen.getByLabelText(/name/i)).toHaveValue('New couch')
    expect(screen.getByLabelText(/amount/i)).toHaveValue('$3,500.00')

    await user.click(screen.getByRole('button', { name: /add item/i }))
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          line_group: 'discretionary',
          name: 'New couch',
          amount_cents: 3_500_00,
        }),
      ),
    )
  })

  it('submits a savings line with a null goal', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<BudgetLineForm today={TODAY} onSubmit={onSubmit} />)

    await selectOption(user, /group/i, 'Savings')
    await enter(user, screen.getByLabelText(/name/i), 'Emergency fund')
    await selectOption(user, /frequency/i, 'Monthly')
    await enter(user, screen.getByLabelText(/amount/i), '400')
    await user.click(screen.getByRole('button', { name: /add item/i }))

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith({
        line_group: 'savings',
        name: 'Emergency fund',
        amount_cents: 400_00,
        frequency: 'monthly',
        interval_count: null,
        goal_id: null,
        breakdown_id: null,
        destination_account_id: null,
        gift_recipient_member_id: null,
        is_gift_line: false,
        management_url: null,
        allowance_member_id: null,
      }),
    )
  })

  it('submits an every-N-weeks line with its interval', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<BudgetLineForm today={TODAY} defaultGroup="needs" onSubmit={onSubmit} />)

    await enter(user, screen.getByLabelText(/name/i), 'Bin night')
    await selectOption(user, /frequency/i, 'Every N weeks')
    await enter(user, screen.getByLabelText(/weeks between allocations/i), '4')
    await enter(user, screen.getByLabelText(/amount/i), '20')
    await user.click(screen.getByRole('button', { name: /add item/i }))

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith({
        line_group: 'needs',
        name: 'Bin night',
        amount_cents: 20_00,
        frequency: 'every_n_weeks',
        interval_count: 4,
        goal_id: null,
        breakdown_id: null,
        destination_account_id: null,
        gift_recipient_member_id: null,
        is_gift_line: false,
        management_url: null,
        allowance_member_id: null,
      }),
    )
  })

  it('submits an every-N-months line with its interval', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<BudgetLineForm today={TODAY} defaultGroup="needs" onSubmit={onSubmit} />)

    await enter(user, screen.getByLabelText(/name/i), 'Car service')
    await selectOption(user, /frequency/i, 'Every N months')
    await enter(user, screen.getByLabelText(/months between allocations/i), '6')
    await enter(user, screen.getByLabelText(/amount/i), '300')
    await user.click(screen.getByRole('button', { name: /add item/i }))

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith({
        line_group: 'needs',
        name: 'Car service',
        amount_cents: 300_00,
        frequency: 'every_n_months',
        interval_count: 6,
        goal_id: null,
        breakdown_id: null,
        destination_account_id: null,
        gift_recipient_member_id: null,
        is_gift_line: false,
        management_url: null,
        allowance_member_id: null,
      }),
    )
  })

  it('keeps submit disabled on an every-N-months line until the interval is valid', async () => {
    const user = userEvent.setup()
    render(<BudgetLineForm today={TODAY} defaultGroup="needs" onSubmit={vi.fn()} />)

    await enter(user, screen.getByLabelText(/name/i), 'Car service')
    await selectOption(user, /frequency/i, 'Every N months')
    await enter(user, screen.getByLabelText(/amount/i), '300')

    const button = screen.getByRole('button', { name: /add item/i })
    expect(button).toBeDisabled()

    await enter(user, screen.getByLabelText(/months between allocations/i), '6')
    expect(button).toBeEnabled()
  })

  it('keeps submit disabled on an every-N-weeks line until the interval is valid', async () => {
    const user = userEvent.setup()
    render(<BudgetLineForm today={TODAY} defaultGroup="needs" onSubmit={vi.fn()} />)

    await enter(user, screen.getByLabelText(/name/i), 'Bin night')
    await selectOption(user, /frequency/i, 'Every N weeks')
    await enter(user, screen.getByLabelText(/amount/i), '20')

    const button = screen.getByRole('button', { name: /add item/i })
    expect(button).toBeDisabled()

    await enter(user, screen.getByLabelText(/weeks between allocations/i), '4')
    expect(button).toBeEnabled()
  })

  it('disables submit until required fields are filled', async () => {
    const user = userEvent.setup()
    render(<BudgetLineForm today={TODAY} onSubmit={vi.fn()} />)

    const button = screen.getByRole('button', { name: /add item/i })
    expect(button).toBeDisabled()

    await enter(user, screen.getByLabelText(/name/i), 'Rent')
    expect(button).toBeDisabled()

    await enter(user, screen.getByLabelText(/amount/i), '1000')
    expect(button).toBeEnabled()
  })

  it('prefills fields from an existing line when editing', () => {
    const line = makeBudgetLine({
      line_group: 'needs',
      name: 'Rent',
      amount_cents: 2_000_00,
      frequency: 'monthly',
    })
    render(<BudgetLineForm today={TODAY} initial={line} onSubmit={vi.fn()} />)

    expect(screen.getByLabelText(/name/i)).toHaveValue('Rent')
    expect(screen.getByRole('combobox', { name: /group/i })).toHaveValue('Needs')
    expect(screen.getByLabelText(/amount/i)).toHaveValue('$2,000.00')
    expect(screen.getByRole('button', { name: /save changes/i })).toBeInTheDocument()
  })

  it('hides the goal picker for non-savings groups', () => {
    render(
      <BudgetLineForm
        today={TODAY}
        defaultGroup="needs"
        goals={[{ id: 'g1', name: 'House deposit' }]}
        onSubmit={vi.fn()}
      />,
    )
    expect(screen.queryByRole('combobox', { name: /goal/i })).not.toBeInTheDocument()
  })

  it('shows the goal picker for savings and investments groups', () => {
    render(
      <BudgetLineForm
        today={TODAY}
        defaultGroup="investments"
        goals={[{ id: 'g1', name: 'House deposit' }]}
        onSubmit={vi.fn()}
      />,
    )
    expect(screen.getByRole('combobox', { name: /goal/i })).toBeInTheDocument()
  })

  it('links a savings line to a chosen goal', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(
      <BudgetLineForm
        today={TODAY}
        defaultGroup="savings"
        goals={[{ id: 'g1', name: 'House deposit' }]}
        onSubmit={onSubmit}
      />,
    )

    await enter(user, screen.getByLabelText(/name/i), 'Deposit saver')
    await enter(user, screen.getByLabelText(/amount/i), '500')
    await selectOption(user, /goal/i, 'House deposit')
    await user.click(screen.getByRole('button', { name: /add item/i }))

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ goal_id: 'g1' })),
    )
  })

  it('clears the goal link when the group changes away from savings', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(
      <BudgetLineForm
        today={TODAY}
        defaultGroup="savings"
        goals={[{ id: 'g1', name: 'House deposit' }]}
        onSubmit={onSubmit}
      />,
    )

    await enter(user, screen.getByLabelText(/name/i), 'Rent')
    await enter(user, screen.getByLabelText(/amount/i), '500')
    await selectOption(user, /goal/i, 'House deposit')
    await selectOption(user, /group/i, 'Needs')
    expect(screen.queryByRole('combobox', { name: /goal/i })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /add item/i }))

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ line_group: 'needs', goal_id: null }),
      ),
    )
  })

  it('shows the funded-from picker for non-savings groups', () => {
    render(
      <BudgetLineForm
        today={TODAY}
        defaultGroup="needs"
        accounts={[{ id: 'a1', name: 'Everyday' }]}
        onSubmit={vi.fn()}
      />,
    )
    expect(screen.getByRole('combobox', { name: /funded from/i })).toBeInTheDocument()
  })

  it('hides the funded-from picker for savings and investments groups', () => {
    render(
      <BudgetLineForm
        today={TODAY}
        defaultGroup="savings"
        accounts={[{ id: 'a1', name: 'Everyday' }]}
        onSubmit={vi.fn()}
      />,
    )
    expect(screen.queryByRole('combobox', { name: /funded from/i })).not.toBeInTheDocument()
  })

  it('routes a non-savings line to a chosen account', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(
      <BudgetLineForm
        today={TODAY}
        defaultGroup="needs"
        accounts={[{ id: 'a1', name: 'Everyday' }]}
        onSubmit={onSubmit}
      />,
    )

    await enter(user, screen.getByLabelText(/name/i), 'Rent')
    await enter(user, screen.getByLabelText(/amount/i), '1000')
    await selectOption(user, /funded from/i, 'Everyday')
    await user.click(screen.getByRole('button', { name: /add item/i }))

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ destination_account_id: 'a1' }),
      ),
    )
  })

  it('filters the funded-from accounts as the user searches', async () => {
    const user = userEvent.setup()
    render(
      <BudgetLineForm
        today={TODAY}
        defaultGroup="needs"
        accounts={[
          { id: 'a1', name: 'Everyday' },
          { id: 'a2', name: 'Holiday saver' },
        ]}
        onSubmit={vi.fn()}
      />,
    )

    const combobox = screen.getByRole('combobox', { name: /funded from/i })
    await user.click(combobox)
    expect(screen.getByRole('option', { name: 'Everyday' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Holiday saver' })).toBeInTheDocument()

    await enter(user, combobox, 'Holi')
    expect(screen.queryByRole('option', { name: 'Everyday' })).not.toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Holiday saver' })).toBeInTheDocument()
  })

  it('clears the funded-from account when the group changes to savings', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(
      <BudgetLineForm
        today={TODAY}
        defaultGroup="needs"
        accounts={[{ id: 'a1', name: 'Everyday' }]}
        goals={[{ id: 'g1', name: 'House deposit' }]}
        onSubmit={onSubmit}
      />,
    )

    await enter(user, screen.getByLabelText(/name/i), 'Rent')
    await enter(user, screen.getByLabelText(/amount/i), '1000')
    await selectOption(user, /funded from/i, 'Everyday')
    await selectOption(user, /group/i, 'Savings')
    expect(screen.queryByRole('combobox', { name: /funded from/i })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /add item/i }))

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ line_group: 'savings', destination_account_id: null }),
      ),
    )
  })

  it('ignores a submit while invalid', () => {
    const onSubmit = vi.fn()
    const { container } = render(
      <BudgetLineForm today={TODAY} defaultGroup="needs" onSubmit={onSubmit} />,
    )

    const form = container.querySelector('form') as HTMLFormElement
    form.requestSubmit()

    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('shows an error when the save fails', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn().mockRejectedValue(new Error('nope'))
    render(<BudgetLineForm today={TODAY} defaultGroup="needs" onSubmit={onSubmit} />)

    await enter(user, screen.getByLabelText(/name/i), 'Rent')
    await enter(user, screen.getByLabelText(/amount/i), '1000')
    await user.click(screen.getByRole('button', { name: /add item/i }))

    expect(await screen.findByRole('alert')).toHaveTextContent(/could not save this budget item/i)
    expect(screen.getByRole('button', { name: /add item/i })).toBeEnabled()
  })

  it('preserves an existing line goal link on edit', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    const line = makeBudgetLine({
      line_group: 'savings',
      name: 'House deposit',
      amount_cents: 500_00,
      goal_id: 'g1',
    })
    render(<BudgetLineForm today={TODAY} initial={line} onSubmit={onSubmit} />)

    await user.click(screen.getByRole('button', { name: /save changes/i }))

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ goal_id: 'g1' })),
    )
  })

  it('saves a typed management link, adding https to a bare domain', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<BudgetLineForm today={TODAY} defaultGroup="wants" onSubmit={onSubmit} />)

    await enter(user, screen.getByLabelText(/name/i), 'Netflix')
    await enter(user, screen.getByLabelText(/amount/i), '20')
    await enter(user, screen.getByLabelText(/management link/i), 'netflix.com/account')
    await user.click(screen.getByRole('button', { name: /add item/i }))

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ management_url: 'https://netflix.com/account' }),
      ),
    )
  })

  it('rejects a non-http(s) management link and blocks submit', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<BudgetLineForm today={TODAY} defaultGroup="wants" onSubmit={onSubmit} />)

    await enter(user, screen.getByLabelText(/name/i), 'Netflix')
    await enter(user, screen.getByLabelText(/amount/i), '20')
    await enter(user, screen.getByLabelText(/management link/i), 'javascript:alert(1)')

    expect(screen.getByText(/starting with http/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /add item/i })).toBeDisabled()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('seeds and clears an existing management link on edit', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    const line = makeBudgetLine({
      line_group: 'wants',
      name: 'Netflix',
      management_url: 'https://www.netflix.com/account',
    })
    render(<BudgetLineForm today={TODAY} initial={line} onSubmit={onSubmit} />)

    const input = screen.getByLabelText(/management link/i)
    expect(input).toHaveValue('https://www.netflix.com/account')
    await user.clear(input)
    await user.click(screen.getByRole('button', { name: /save changes/i }))

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ management_url: null })),
    )
  })

  describe('drawing from an allowance', () => {
    const allowances = [{ memberId: 'm1', name: 'Ada’s allowance', remainingAnnualCents: 2_600_00 }]

    it('offers the allowance on a Discretionary item and submits it, dropping the funding account', async () => {
      const user = userEvent.setup()
      const onSubmit = vi.fn()
      render(
        <BudgetLineForm
          today={TODAY}
          defaultGroup="discretionary"
          accounts={[{ id: 'a1', name: 'Everyday' }]}
          allowances={allowances}
          onSubmit={onSubmit}
        />,
      )

      await enter(user, screen.getByLabelText(/name/i), 'Gym')
      await enter(user, screen.getByLabelText(/amount/i), '40')
      await selectOption(user, /funded from/i, 'Everyday')
      await selectOption(user, /draw from allowance/i, 'Ada’s allowance')

      expect(screen.queryByRole('combobox', { name: /funded from/i })).not.toBeInTheDocument()
      expect(screen.getByText(/paid from ada’s allowance/i)).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: /add item/i }))
      await waitFor(() =>
        expect(onSubmit).toHaveBeenCalledWith(
          expect.objectContaining({
            allowance_member_id: 'm1',
            destination_account_id: null,
            line_group: 'discretionary',
          }),
        ),
      )
    })

    it('refuses an amount over what is left in the allowance, over a year', async () => {
      const user = userEvent.setup()
      render(
        <BudgetLineForm
          today={TODAY}
          defaultGroup="discretionary"
          allowances={allowances}
          onSubmit={vi.fn()}
        />,
      )

      await enter(user, screen.getByLabelText(/name/i), 'Gym')
      await selectOption(user, /draw from allowance/i, 'Ada’s allowance')
      // $100 fortnightly is $2,600 a year: exactly what is left.
      await enter(user, screen.getByLabelText(/amount/i), '100')
      expect(screen.queryByText(/more than is left/i)).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: /add item/i })).toBeEnabled()

      await user.clear(screen.getByLabelText(/amount/i))
      await enter(user, screen.getByLabelText(/amount/i), '100.01')
      expect(screen.getByText(/more than is left in the allowance/i)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /add item/i })).toBeDisabled()
    })

    it('counts back what an edited item already draws', async () => {
      const user = userEvent.setup()
      const onSubmit = vi.fn()
      const line = makeBudgetLine({
        line_group: 'discretionary',
        amount_cents: 2_600_00,
        frequency: 'annual',
        allowance_member_id: 'm1',
      })
      render(
        <BudgetLineForm
          today={TODAY}
          initial={line}
          allowances={[{ ...allowances[0]!, remainingAnnualCents: 0 }]}
          onSubmit={onSubmit}
        />,
      )

      expect(screen.getByRole('button', { name: /save changes/i })).toBeEnabled()
      await user.clear(screen.getByLabelText(/amount/i))
      await enter(user, screen.getByLabelText(/amount/i), '2600.01')
      expect(screen.getByRole('button', { name: /save changes/i })).toBeDisabled()
    })

    it('counts an undrawn item in full when it moves onto an allowance', () => {
      const line = makeBudgetLine({
        line_group: 'discretionary',
        amount_cents: 2_600_00,
        frequency: 'annual',
        allowance_member_id: null,
      })
      render(
        <BudgetLineForm
          today={TODAY}
          initial={line}
          allowances={[{ ...allowances[0]!, remainingAnnualCents: 0 }]}
          defaultAllowanceMemberId="m1"
          onSubmit={vi.fn()}
        />,
      )
      expect(screen.getByText(/more than is left/i)).toBeInTheDocument()
    })

    it('says so when the database refuses an item that overdraws the allowance', async () => {
      const user = userEvent.setup()
      const onSubmit = vi.fn().mockRejectedValue({ message: 'allowance_overdrawn' })
      render(
        <BudgetLineForm
          today={TODAY}
          defaultGroup="discretionary"
          allowances={allowances}
          onSubmit={onSubmit}
        />,
      )

      await enter(user, screen.getByLabelText(/name/i), 'Gym')
      await selectOption(user, /draw from allowance/i, 'Ada’s allowance')
      await enter(user, screen.getByLabelText(/amount/i), '10')
      await user.click(screen.getByRole('button', { name: /add item/i }))

      expect(await screen.findByText(ITEM_OVERDRAWS_ALLOWANCE)).toBeInTheDocument()
    })

    it('says so when the database refuses an allowance in a household with one member', async () => {
      const user = userEvent.setup()
      const onSubmit = vi.fn().mockRejectedValue({ message: 'allowance_sole_member' })
      render(
        <BudgetLineForm
          today={TODAY}
          defaultGroup="discretionary"
          allowances={allowances}
          onSubmit={onSubmit}
        />,
      )

      await enter(user, screen.getByLabelText(/name/i), 'Gym')
      await selectOption(user, /draw from allowance/i, 'Ada’s allowance')
      await enter(user, screen.getByLabelText(/amount/i), '10')
      await user.click(screen.getByRole('button', { name: /add item/i }))

      expect(await screen.findByText(SOLE_MEMBER_ALLOWANCE)).toBeInTheDocument()
    })

    it('does not offer the allowance outside Discretionary', () => {
      render(
        <BudgetLineForm
          today={TODAY}
          defaultGroup="wants"
          allowances={allowances}
          onSubmit={vi.fn()}
        />,
      )
      expect(screen.queryByLabelText(/draw from allowance/i)).not.toBeInTheDocument()
    })

    it('does not offer it when nobody has an allowance', () => {
      render(<BudgetLineForm today={TODAY} defaultGroup="discretionary" onSubmit={vi.fn()} />)
      expect(screen.queryByLabelText(/draw from allowance/i)).not.toBeInTheDocument()
    })

    it('releases the allowance when the item moves out of Discretionary', async () => {
      const user = userEvent.setup()
      const onSubmit = vi.fn()
      const line = makeBudgetLine({
        line_group: 'discretionary',
        name: 'Gym',
        allowance_member_id: 'm1',
      })
      render(
        <BudgetLineForm today={TODAY} initial={line} allowances={allowances} onSubmit={onSubmit} />,
      )

      expect(screen.getByRole('combobox', { name: /draw from allowance/i })).toHaveValue(
        'Ada’s allowance',
      )
      await selectOption(user, /group/i, 'Wants')
      await user.click(screen.getByRole('button', { name: /save changes/i }))

      await waitFor(() =>
        expect(onSubmit).toHaveBeenCalledWith(
          expect.objectContaining({ line_group: 'wants', allowance_member_id: null }),
        ),
      )
    })
  })
  describe('lifespan', () => {
    it('starts a new line on a picked day', async () => {
      const user = userEvent.setup()
      const onSubmit = vi.fn()
      render(<BudgetLineForm today={TODAY} defaultGroup="wants" onSubmit={onSubmit} />)

      await enter(user, screen.getByLabelText(/name/i), 'Gym')
      await enter(user, screen.getByLabelText(/amount/i), '40')
      const starts = screen.getByRole('textbox', { name: /starts/i })
      await user.clear(starts)
      await enter(user, starts, '1 July 2026')
      await user.tab()
      await user.click(screen.getByRole('button', { name: /add item/i }))

      await waitFor(() =>
        expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ starts_on: '2026-07-01' })),
      )
    })

    it('keeps an edited line’s own start unless it moves', async () => {
      const user = userEvent.setup()
      const onSubmit = vi.fn()
      render(
        <BudgetLineForm
          today={TODAY}
          initial={makeBudgetLine({ line_group: 'needs', starts_on: '2026-07-01' })}
          onSubmit={onSubmit}
        />,
      )
      await user.click(screen.getByRole('button', { name: /save changes/i }))

      await waitFor(() => expect(onSubmit).toHaveBeenCalled())
      expect(onSubmit.mock.calls[0]![0]).not.toHaveProperty('starts_on')
    })

    it('refuses a change day on or before the line’s start', async () => {
      const user = userEvent.setup()
      const onChangeFrom = vi.fn()
      render(
        <BudgetLineForm
          today={TODAY}
          initial={makeBudgetLine({ line_group: 'needs', starts_on: TODAY })}
          onSubmit={vi.fn()}
          onChangeFrom={onChangeFrom}
        />,
      )
      await user.click(screen.getByRole('switch', { name: /change from a date/i }))

      expect(screen.getByText('Pick a day after this item starts.')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Save from that day' })).toBeDisabled()
    })

    it.each([
      ['budget_line_managed', MANAGED_IN_UP_COPY.item],
      ['savings_goal_funded_by_up', MANAGED_IN_UP_COPY.funding],
    ])('names the refusal %s', async (message, copy) => {
      const user = userEvent.setup()
      render(
        <BudgetLineForm
          today={TODAY}
          initial={makeBudgetLine({ line_group: 'needs' })}
          onSubmit={vi.fn().mockRejectedValue({ message })}
        />,
      )
      await user.click(screen.getByRole('button', { name: /save changes/i }))
      expect(await screen.findByRole('alert')).toHaveTextContent(copy)
    })

    it('offers every goal but a Maybuy, which funds itself', async () => {
      const user = userEvent.setup()
      render(
        <BudgetLineForm
          today={TODAY}
          defaultGroup="savings"
          goals={[
            { id: 'g1', name: 'Car' },
            { id: 'g2', name: 'Switch', maybuy_status: 'paused' },
          ]}
          onSubmit={vi.fn()}
        />,
      )
      await user.click(screen.getByRole('combobox', { name: 'Goal' }))
      expect(await screen.findByRole('option', { name: 'Car' })).toBeInTheDocument()
      expect(screen.queryByRole('option', { name: 'Switch' })).not.toBeInTheDocument()
    })

    it('changes a line from a picked day, naming each refusal', async () => {
      const user = userEvent.setup()
      const onChangeFrom = vi
        .fn()
        .mockRejectedValueOnce({ message: 'budget_line_retired' })
        .mockRejectedValueOnce({ message: 'budget_line_retire_before_start' })
        .mockResolvedValue(undefined)
      render(
        <BudgetLineForm
          today={TODAY}
          initial={makeBudgetLine({ line_group: 'needs', starts_on: '2026-01-01' })}
          onSubmit={vi.fn()}
          onChangeFrom={onChangeFrom}
        />,
      )
      await user.click(screen.getByRole('switch', { name: /change from a date/i }))
      const from = screen.getByRole('textbox', { name: /from/i })
      await user.clear(from)
      await enter(user, from, '1 July 2026')
      await user.tab()
      const save = screen.getByRole('button', { name: 'Save from that day' })

      await user.click(save)
      expect(await screen.findByRole('alert')).toHaveTextContent(LIFESPAN_COPY.alreadyRetired)
      await user.click(save)
      await waitFor(() =>
        expect(screen.getByRole('alert')).toHaveTextContent(LIFESPAN_COPY.changeBeforeStart),
      )
      await user.click(save)
      await waitFor(() => expect(onChangeFrom).toHaveBeenCalledTimes(3))
      expect(onChangeFrom).toHaveBeenLastCalledWith(
        '2026-07-01',
        expect.objectContaining({ line_group: 'needs' }),
      )
    })

    it('offers no Change from a date on a new line', () => {
      render(<BudgetLineForm today={TODAY} onSubmit={vi.fn()} onChangeFrom={vi.fn()} />)
      expect(screen.queryByRole('switch', { name: /change from a date/i })).toBeNull()
    })
  })

  describe('a Temporary item', () => {
    const temporary = makeBudgetLine({
      line_group: 'temporary',
      name: 'Course',
      starts_on: '2026-01-01',
      retired_on: '2026-08-04',
    })
    const pickDay = async (
      user: ReturnType<typeof userEvent.setup>,
      label: RegExp,
      day: string,
    ) => {
      const input = screen.getByRole('textbox', { name: label })
      await user.clear(input)
      await enter(user, input, day)
      await user.tab()
    }

    it('requires a last day on or after its start, saved as the day after', async () => {
      const user = userEvent.setup()
      const onSubmit = vi.fn()
      render(<BudgetLineForm today={TODAY} defaultGroup="temporary" onSubmit={onSubmit} />)
      await enter(user, screen.getByLabelText(/name/i), 'Course')
      await enter(user, screen.getByLabelText(/amount/i), '80')
      const add = screen.getByRole('button', { name: /add item/i })
      expect(add).toBeDisabled()

      await pickDay(user, /ends/i, '31 May 2026')
      expect(screen.getByText(LIFESPAN_COPY.endBeforeStart)).toBeInTheDocument()
      expect(add).toBeDisabled()

      await pickDay(user, /ends/i, '1 June 2026')
      await user.click(add)
      await waitFor(() =>
        expect(onSubmit).toHaveBeenCalledWith(
          expect.objectContaining({ line_group: 'temporary', retired_on: '2026-06-02' }),
        ),
      )
    })

    it('opens on its last day and drops it when the item leaves Temporary', async () => {
      const user = userEvent.setup()
      const onSubmit = vi.fn()
      render(<BudgetLineForm today={TODAY} initial={temporary} onSubmit={onSubmit} />)
      expect(screen.getByRole('textbox', { name: /ends/i })).toHaveValue('3 Aug 2026')

      await selectOption(user, /group/i, 'Wants')
      expect(screen.queryByRole('textbox', { name: /ends/i })).toBeNull()
      await user.click(screen.getByRole('button', { name: /save changes/i }))
      await waitFor(() =>
        expect(onSubmit).toHaveBeenCalledWith(
          expect.objectContaining({ line_group: 'wants', retired_on: null }),
        ),
      )
    })

    it('asks an item joining Temporary for its last day', async () => {
      const user = userEvent.setup()
      const onSubmit = vi.fn()
      render(
        <BudgetLineForm
          today={TODAY}
          initial={makeBudgetLine({ line_group: 'wants', starts_on: '2026-01-01' })}
          onSubmit={onSubmit}
        />,
      )
      await selectOption(user, /group/i, 'Temporary')
      const save = screen.getByRole('button', { name: /save changes/i })
      expect(save).toBeDisabled()
      await pickDay(user, /ends/i, '31 August 2026')
      await user.click(save)
      await waitFor(() =>
        expect(onSubmit).toHaveBeenCalledWith(
          expect.objectContaining({ line_group: 'temporary', retired_on: '2026-09-01' }),
        ),
      )
    })

    it('changes from a day before it ends', async () => {
      const user = userEvent.setup()
      const onChangeFrom = vi.fn().mockResolvedValue(undefined)
      render(
        <BudgetLineForm
          today={TODAY}
          initial={temporary}
          onSubmit={vi.fn()}
          onChangeFrom={onChangeFrom}
        />,
      )
      await user.click(screen.getByRole('switch', { name: /change from a date/i }))
      const save = screen.getByRole('button', { name: 'Save from that day' })
      await pickDay(user, /from/i, '4 August 2026')
      expect(screen.getByText(LIFESPAN_COPY.changeAfterEnd)).toBeInTheDocument()
      expect(save).toBeDisabled()

      await pickDay(user, /from/i, '1 July 2026')
      await user.click(save)
      await waitFor(() =>
        expect(onChangeFrom).toHaveBeenCalledWith(
          '2026-07-01',
          expect.objectContaining({ retired_on: '2026-08-04' }),
        ),
      )
    })
  })

  describe('foreign price', () => {
    const rates: ExchangeRate[] = [
      { currency: 'USD', units_per_aud: 0.65, rate_on: '2026-12-15' },
      { currency: 'EUR', units_per_aud: 0.6, rate_on: '2026-12-15' },
    ]

    it('offers no currency before any rate is known', () => {
      render(<BudgetLineForm today={TODAY} onSubmit={vi.fn()} />)
      expect(screen.queryByRole('combobox', { name: /currency/i })).toBeNull()
    })

    it('prices a new line in another currency, showing its conversion', async () => {
      const user = userEvent.setup()
      const onSubmit = vi.fn()
      render(
        <BudgetLineForm
          today={TODAY}
          defaultGroup="wants"
          exchangeRates={rates}
          onSubmit={onSubmit}
        />,
      )

      expect(screen.getByRole('combobox', { name: /currency/i })).toHaveValue(
        'AUD · Australian Dollar',
      )
      await selectOption(user, /currency/i, 'USD · US Dollar')
      await enter(user, screen.getByLabelText(/name/i), 'Supabase')
      await enter(user, screen.getByLabelText(/amount/i), '27.50')
      expect(screen.getByText('About $42.31, at the rate on 15 Dec 2026.')).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: /add item/i }))

      await waitFor(() =>
        expect(onSubmit).toHaveBeenCalledWith(
          expect.objectContaining({
            amount_cents: 42_31,
            foreign_currency: 'USD',
            foreign_amount_cents: 27_50,
          }),
        ),
      )
    })

    it('states no foreign price on an AUD line', async () => {
      const user = userEvent.setup()
      const onSubmit = vi.fn()
      render(<BudgetLineForm today={TODAY} exchangeRates={rates} onSubmit={onSubmit} />)

      await enter(user, screen.getByLabelText(/name/i), 'Rent')
      await enter(user, screen.getByLabelText(/amount/i), '100')
      await user.click(screen.getByRole('button', { name: /add item/i }))

      await waitFor(() => expect(onSubmit).toHaveBeenCalled())
      expect(onSubmit.mock.calls[0]?.[0]).not.toHaveProperty('foreign_currency')
    })

    it("keeps a foreign line's price when editing", async () => {
      const user = userEvent.setup()
      const onSubmit = vi.fn()
      const line = makeBudgetLine({
        name: 'Supabase',
        amount_cents: 42_31,
        foreign_currency: 'USD',
        foreign_amount_cents: 27_50,
      })
      render(
        <BudgetLineForm today={TODAY} initial={line} exchangeRates={rates} onSubmit={onSubmit} />,
      )

      expect(screen.getByRole('combobox', { name: /currency/i })).toHaveValue('USD · US Dollar')
      expect(screen.getByLabelText(/amount/i)).toHaveValue('USD 27.50')
      await user.click(screen.getByRole('button', { name: /save changes/i }))

      await waitFor(() =>
        expect(onSubmit).toHaveBeenCalledWith(
          expect.objectContaining({ foreign_currency: 'USD', foreign_amount_cents: 27_50 }),
        ),
      )
    })

    it('clears a foreign price when switched to AUD', async () => {
      const user = userEvent.setup()
      const onSubmit = vi.fn()
      const line = makeBudgetLine({
        amount_cents: 42_31,
        foreign_currency: 'USD',
        foreign_amount_cents: 27_50,
      })
      render(
        <BudgetLineForm today={TODAY} initial={line} exchangeRates={rates} onSubmit={onSubmit} />,
      )

      await selectOption(user, /currency/i, 'AUD · Australian Dollar')
      await user.click(screen.getByRole('button', { name: /save changes/i }))

      await waitFor(() =>
        expect(onSubmit).toHaveBeenCalledWith(
          expect.objectContaining({
            amount_cents: 27_50,
            foreign_currency: null,
            foreign_amount_cents: null,
          }),
        ),
      )
    })

    it("keeps the line's AUD figure when its currency has no rate", async () => {
      const user = userEvent.setup()
      const onSubmit = vi.fn()
      const line = makeBudgetLine({
        amount_cents: 10_00,
        foreign_currency: 'JPY',
        foreign_amount_cents: 1_000_00,
      })
      render(<BudgetLineForm today={TODAY} initial={line} onSubmit={onSubmit} />)

      expect(screen.getByRole('combobox', { name: /currency/i })).toHaveValue('JPY · Japanese Yen')
      await user.click(screen.getByRole('button', { name: /save changes/i }))

      await waitFor(() =>
        expect(onSubmit).toHaveBeenCalledWith(
          expect.objectContaining({ amount_cents: 10_00, foreign_amount_cents: 1_000_00 }),
        ),
      )
    })
  })
})

describe('BudgetLineForm for a goal', () => {
  it('offers only the groups that can fund the goal', async () => {
    const user = userEvent.setup()
    render(
      <BudgetLineForm
        draft={{ name: 'Car', goalId: 'g1' }}
        defaultGroup="savings"
        goals={[{ id: 'g1', name: 'Car' }]}
        today="2026-06-01"
        onSubmit={vi.fn()}
      />,
    )
    await user.click(screen.getByRole('combobox', { name: 'Group' }))
    expect(screen.getAllByRole('option', { hidden: false }).map((o) => o.textContent)).toEqual([
      'Savings',
      'Investments',
    ])
  })
})
