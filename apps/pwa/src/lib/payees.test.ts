import { describe, expect, it } from 'vitest'
import { makeSpendTargets } from '../test/fixtures'
import { addMonths, payeeSetup, type PayeeSpendRow } from './payees'

function row(overrides: Partial<PayeeSpendRow> = {}): PayeeSpendRow {
  return {
    payee: 'woolworths',
    description: 'Woolworths',
    target_kind: 'budget_line',
    budget_line_id: 'l1',
    allowance_member_id: null,
    reason: 'default',
    spent_cents: 120_00,
    transaction_count: 3,
    ...overrides,
  }
}

const targets = makeSpendTargets()
const noHistory = { choices: [], rules: [], dismissed: new Set<string>() }

describe('addMonths', () => {
  it('moves by calendar months, clamped to the month’s last day', () => {
    expect(addMonths('2026-11-20', -3)).toBe('2026-08-20')
    expect(addMonths('2026-05-31', -3)).toBe('2026-02-28')
    expect(addMonths('2026-02-15', -3)).toBe('2025-11-15')
  })
})

describe('payeeSetup', () => {
  it('lists payees to sort and those rules place, largest first', () => {
    const presentation = payeeSetup(
      [
        row(),
        row({ payee: 'aldi', description: 'ALDI', spent_cents: 120_00, transaction_count: 1 }),
        row({ payee: 'gym', description: 'Gym', reason: 'rule', spent_cents: 60_00 }),
        row({ payee: 'refund', description: 'Refund', spent_cents: -5_00 }),
      ],
      targets,
      noHistory,
      '2026-11-20',
    )
    expect(presentation.toSort.map(({ payee, detail }) => [payee, detail])).toEqual([
      ['ALDI', '1 payment · Counts toward Groceries · By default'],
      ['Woolworths', '3 payments · Counts toward Groceries · By default'],
    ])
    expect(presentation.sorted).toEqual([
      {
        id: 'gym',
        payee: 'Gym',
        spentCents: 60_00,
        detail: '3 payments · Counts toward Groceries · By a rule',
        suggestion: null,
      },
    ])
    expect(presentation.choices.at(-1)?.title).toBe('Other')
  })

  it('names several places and mixed reasons, keeping a partly automatic payee to sort', () => {
    const presentation = payeeSetup(
      [
        row({ reason: 'rule', spent_cents: 10_00, description: 'WOOLWORTHS 123' }),
        row({ target_kind: 'not_budgeted', budget_line_id: null, spent_cents: 30_00 }),
        row({ target_kind: 'budget_line', budget_line_id: null, spent_cents: 1_00 }),
      ],
      targets,
      {
        ...noHistory,
        choices: [
          {
            payee: 'woolworths',
            target_kind: 'budget_line',
            budget_line_id: 'l1',
            allowance_member_id: null,
            choice_count: 4,
          },
        ],
      },
      '2026-11-20',
    )
    expect(presentation.sorted).toEqual([])
    expect(presentation.toSort[0]).toMatchObject({
      payee: 'Woolworths',
      spentCents: 41_00,
      detail: '9 payments · Counts toward 2 places · Mixed',
      suggestion: { name: 'Groceries', count: 4 },
    })
  })

  it('keeps a payee placed only by hand or an item’s details to sort, with no suggestion', () => {
    const presentation = payeeSetup(
      [row({ reason: 'item_details' })],
      targets,
      noHistory,
      '2026-11-20',
    )
    expect(presentation.toSort[0]?.suggestion).toBeNull()
    expect(presentation.sorted).toEqual([])
  })
})
