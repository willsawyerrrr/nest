import { describe, expect, it } from 'vitest'
import { backfillAction, backfillOutcome, backfillRange, backfillSummary } from './backfillReview'

describe('backfillRange', () => {
  it('bounds only the end the scope names', () => {
    expect(backfillRange('all', '2024-01-01')).toEqual({ from: null, to: null })
    expect(backfillRange('until', '2024-01-01')).toEqual({ from: null, to: '2024-01-01' })
    expect(backfillRange('since', '2024-01-01')).toEqual({ from: '2024-01-01', to: null })
  })
})

describe('backfillSummary', () => {
  it('names the first and last day', () => {
    expect(
      backfillSummary({ transactions: 1204, firstOn: '2019-03-03', lastOn: '2025-03-30' }),
    ).toContain('brought in 1,204 transactions to review, from 3 Mar 2019 to 30 Mar 2025.')
  })

  it('names one day once', () => {
    expect(
      backfillSummary({ transactions: 1, firstOn: '2019-03-03', lastOn: '2019-03-03' }),
    ).toContain('brought in 1 transaction to review, from 3 Mar 2019.')
  })
})

describe('backfillAction', () => {
  it('counts what it marks once that is known', () => {
    expect(backfillAction(null)).toBe('Mark reviewed')
    expect(backfillAction(1204)).toBe('Mark 1,204 reviewed')
  })
})

describe('backfillOutcome', () => {
  it('says how many were marked', () => {
    expect(backfillOutcome(1)).toBe('Marked 1 transaction reviewed.')
    expect(backfillOutcome(412)).toBe('Marked 412 transactions reviewed.')
  })
})
