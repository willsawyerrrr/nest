import { describe, expect, it } from 'vitest'
import { amountProblem, draftConditions, draftOf, EMPTY_DRAFT } from './spendRuleDraft'
import { NO_CONDITIONS } from './spendRules'

describe('draftConditions', () => {
  it('sets nothing until a condition is given', () => {
    expect(draftConditions(EMPTY_DRAFT)).toBeNull()
    expect(draftConditions({ ...EMPTY_DRAFT, payee: '  ' })).toBeNull()
  })

  it('trims text and sorts lists', () => {
    expect(
      draftConditions({
        ...EMPTY_DRAFT,
        payee: ' Woolworths ',
        payeeMatch: 'equals',
        categoryIds: ['b', 'a'],
        accountIds: ['z', 'y'],
        text: ' lunch ',
      }),
    ).toEqual({
      ...NO_CONDITIONS,
      description_pattern: 'Woolworths',
      description_match: 'equals',
      up_category_ids: ['a', 'b'],
      account_ids: ['y', 'z'],
      text_pattern: 'lunch',
    })
  })

  it('reads an exact amount and a range', () => {
    expect(draftConditions({ ...EMPTY_DRAFT, amountMode: 'equals', amount: 12.5 })).toMatchObject({
      amount_cents: 12_50,
      amount_min_cents: null,
    })
    expect(
      draftConditions({ ...EMPTY_DRAFT, amountMode: 'range', minimum: 10, maximum: '' }),
    ).toMatchObject({ amount_min_cents: 10_00, amount_max_cents: null })
  })

  it('refuses an amount it cannot save', () => {
    const exact = { ...EMPTY_DRAFT, payee: 'x', amountMode: 'equals' as const, amount: 0 }
    expect(draftConditions(exact)).toBeNull()
    expect(amountProblem(exact)).toBe('Enter an amount greater than $0.')
    const empty = { ...EMPTY_DRAFT, amountMode: 'range' as const }
    expect(amountProblem(empty)).toBe('Enter an amount greater than $0.')
    const reversed = { ...EMPTY_DRAFT, amountMode: 'range' as const, minimum: 20, maximum: 10 }
    expect(amountProblem(reversed)).toBe('The lowest amount must not be more than the highest.')
    expect(amountProblem(EMPTY_DRAFT)).toBeNull()
  })
})

describe('draftOf', () => {
  it('reads a rule back into the form', () => {
    const conditions = {
      ...NO_CONDITIONS,
      description_pattern: 'Spotify',
      description_match: 'contains' as const,
      amount_min_cents: 10_00,
      amount_max_cents: 15_00,
    }
    const draft = draftOf(conditions)
    expect(draft).toMatchObject({ payee: 'Spotify', amountMode: 'range', minimum: 10, maximum: 15 })
    expect(draftConditions(draft)).toEqual(conditions)
    expect(
      draftOf({ ...NO_CONDITIONS, up_category_ids: ['a'], account_ids: ['b'], text_pattern: 't' }),
    ).toMatchObject({ amountMode: 'any', categoryIds: ['a'], accountIds: ['b'], text: 't' })
    expect(draftOf({ ...NO_CONDITIONS, amount_max_cents: 9_00 })).toMatchObject({
      amountMode: 'range',
      minimum: '',
      maximum: 9,
    })
    expect(draftOf({ ...NO_CONDITIONS, amount_cents: 5_00 })).toMatchObject({
      amountMode: 'equals',
      amount: 5,
    })
  })
})
