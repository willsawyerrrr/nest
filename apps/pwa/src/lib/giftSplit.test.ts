import { describe, expect, it } from 'vitest'
import type { GiftBudget } from '../hooks/useGifts'
import { makeGiftPurchase } from '../test/fixtures'
import type { GiftCandidate, GiftLinkRecipient } from './giftCandidates'
import {
  canSubmitSplit,
  isSplitMismatch,
  isSplitPortion,
  linkDraftFor,
  newGiftSplitPortion,
  splitAmounts,
  splitDraftOf,
  splitLeftCents,
  splitLinkRows,
  splitOf,
  splitRpcPortions,
  type GiftSplitDraft,
} from './giftSplit'

const candidate: GiftCandidate = {
  transactionId: 't1',
  description: 'Bookshop',
  amountCents: 45_00,
  postedOn: '2026-11-20',
  pending: false,
}
const alice: GiftLinkRecipient = {
  value: 'r1',
  label: 'Alice',
  occasions: [
    { value: 'b1', label: 'Birthday' },
    { value: 'b2', label: 'Christmas' },
  ],
}
const bob: GiftLinkRecipient = {
  value: 'r2',
  label: 'Bob',
  occasions: [{ value: 'b3', label: 'Christmas' }],
}
const budget: GiftBudget = {
  id: 'b3',
  recipient_id: 'r2',
  occasion_id: 'o1',
  budgeted_amount_cents: 100_00,
  event_date: null,
  household_id: 'h1',
  created_at: '',
  updated_at: '',
}

function draft(overrides: Partial<GiftSplitDraft> = {}): GiftSplitDraft {
  return {
    totalCents: 45_00,
    portions: [
      newGiftSplitPortion({ key: 'a', destination: 'gift', budgetId: 'b3', amount: 30 }),
      newGiftSplitPortion({
        key: 'b',
        purchaseId: 'p2',
        destination: 'adhoc',
        tagRecipientId: 'r1',
        amount: 15,
        description: ' Card ',
      }),
    ],
    discretionaryBudgetId: 'gdb1',
    ...overrides,
  }
}

describe('split amounts', () => {
  it('reads a lone portion as the whole, whatever its field says', () => {
    const lone = draft({ portions: [newGiftSplitPortion({ amount: '' })] })
    expect(splitAmounts(lone)).toEqual([45_00])
    expect(splitLeftCents(lone)).toBe(0)
  })

  it('reads several portions from their fields, an unreadable one as nothing', () => {
    const several = draft()
    several.portions[1]!.amount = ''
    expect(splitAmounts(several)).toEqual([30_00, null])
    expect(splitLeftCents(several)).toBe(15_00)
  })
})

describe('canSubmitSplit', () => {
  it('accepts complete portions that add up', () => {
    expect(canSubmitSplit(draft())).toBe(true)
    expect(
      canSubmitSplit(draft({ portions: [newGiftSplitPortion({ destination: 'unassigned' })] })),
    ).toBe(true)
  })

  it('refuses no portions, a gap, an unreadable amount, an unchosen gift, or a missing buffer', () => {
    expect(canSubmitSplit(draft({ portions: [] }))).toBe(false)
    expect(canSubmitSplit(draft({ totalCents: 50_00 }))).toBe(false)

    const unreadable = draft({ totalCents: 30_00 })
    unreadable.portions[1]!.amount = 'x'
    expect(canSubmitSplit(unreadable)).toBe(false)

    const unchosen = draft()
    unchosen.portions[0]!.budgetId = ''
    expect(canSubmitSplit(unchosen)).toBe(false)

    expect(canSubmitSplit(draft({ discretionaryBudgetId: null }))).toBe(false)
  })
})

describe('split writes', () => {
  it('links a transaction as one row per portion, stating every destination column', () => {
    expect(splitLinkRows(draft(), 't1', '2026-11-20')).toEqual([
      {
        gift_budget_id: 'b3',
        gift_discretionary_budget_id: null,
        recipient_id: null,
        amount_cents: 30_00,
        description: '',
        purchased_on: '2026-11-20',
        transaction_id: 't1',
      },
      {
        gift_budget_id: null,
        gift_discretionary_budget_id: 'gdb1',
        recipient_id: 'r1',
        amount_cents: 15_00,
        description: 'Card',
        purchased_on: '2026-11-20',
        transaction_id: 't1',
      },
    ])
  })

  it('names an existing purchase by id in the RPC portions, an unreadable amount as zero', () => {
    const unreadable = draft()
    unreadable.portions[0]!.amount = ''
    expect(splitRpcPortions(unreadable)).toEqual([
      {
        gift_budget_id: 'b3',
        gift_discretionary_budget_id: null,
        recipient_id: null,
        amount_cents: 0,
        description: '',
      },
      {
        id: 'p2',
        gift_budget_id: null,
        gift_discretionary_budget_id: 'gdb1',
        recipient_id: 'r1',
        amount_cents: 15_00,
        description: 'Card',
      },
    ])
    expect(splitLinkRows(unreadable, 't1', '2026-11-20')[0]!.amount_cents).toBe(0)
  })
})

describe('splitOf', () => {
  const big = makeGiftPurchase({ id: 'p1', transaction_id: 't1', amount_cents: 30_00 })
  const small = makeGiftPurchase({ id: 'p2', transaction_id: 't1', amount_cents: 15_00 })
  const tieA = makeGiftPurchase({ id: 'p3', transaction_id: 't1', amount_cents: 15_00 })
  const other = makeGiftPurchase({ id: 'p4', transaction_id: 't2' })
  const handEntered = makeGiftPurchase({ id: 'p5' })
  const purchases = [tieA, small, other, big, handEntered]

  it('holds every purchase sharing the transaction, largest first, ties by id', () => {
    expect(splitOf(small, purchases).map((p) => p.id)).toEqual(['p1', 'p2', 'p3'])
    expect(isSplitPortion(small, purchases)).toBe(true)
  })

  it('holds a hand-entered purchase alone', () => {
    expect(splitOf(handEntered, purchases)).toEqual([handEntered])
    expect(isSplitPortion(handEntered, purchases)).toBe(false)
  })
})

describe('splitDraftOf', () => {
  it('starts from each portion where it counts, its recipient read off its budget', () => {
    const purchases = [
      makeGiftPurchase({
        id: 'p1',
        transaction_id: 't1',
        gift_budget_id: 'b3',
        amount_cents: 20_00,
      }),
      makeGiftPurchase({
        id: 'p2',
        transaction_id: 't1',
        gift_budget_id: null,
        gift_discretionary_budget_id: 'gdb1',
        recipient_id: 'r1',
        amount_cents: 15_00,
      }),
      makeGiftPurchase({
        id: 'p3',
        transaction_id: 't1',
        gift_budget_id: null,
        amount_cents: 10_00,
      }),
      makeGiftPurchase({ id: 'p4', transaction_id: 't1', gift_budget_id: 'gone', amount_cents: 0 }),
    ]
    const result = splitDraftOf(purchases[0]!, purchases, [budget], 'gdb1')

    expect(result.totalCents).toBe(45_00)
    expect(result.discretionaryBudgetId).toBe('gdb1')
    expect(result.portions).toEqual([
      expect.objectContaining({
        key: 'p1',
        purchaseId: 'p1',
        destination: 'gift',
        recipientId: 'r2',
        budgetId: 'b3',
        amount: 20,
      }),
      expect.objectContaining({ destination: 'adhoc', tagRecipientId: 'r1', budgetId: '' }),
      expect.objectContaining({ destination: 'unassigned' }),
      expect.objectContaining({ destination: 'gift', recipientId: '', budgetId: 'gone' }),
    ])
  })
})

describe('linkDraftFor', () => {
  it('starts on the only recipient and their only occasion', () => {
    const result = linkDraftFor(candidate, [bob], null)
    expect(result.totalCents).toBe(45_00)
    expect(result.portions).toEqual([
      expect.objectContaining({
        destination: 'gift',
        recipientId: 'r2',
        budgetId: 'b3',
        amount: 45,
        description: 'Bookshop',
      }),
    ])
  })

  it('leaves the occasion to choose where the sole recipient has several', () => {
    expect(linkDraftFor(candidate, [alice], 'gdb1').portions[0]).toEqual(
      expect.objectContaining({ recipientId: 'r1', budgetId: '' }),
    )
  })

  it('leaves the recipient to choose where there are several', () => {
    expect(linkDraftFor(candidate, [alice, bob], null).portions[0]).toEqual(
      expect.objectContaining({ destination: 'gift', recipientId: '', budgetId: '' }),
    )
  })

  it('starts unassigned while there is no gift to count against', () => {
    expect(linkDraftFor(candidate, [], null).portions[0]!.destination).toBe('unassigned')
  })
})

describe('isSplitMismatch', () => {
  it('recognises the database refusal alone', () => {
    expect(isSplitMismatch({ message: 'gift_split_mismatch' })).toBe(true)
    expect(isSplitMismatch(new Error('boom'))).toBe(false)
    expect(isSplitMismatch(null)).toBe(false)
    expect(isSplitMismatch('gift_split_mismatch')).toBe(false)
  })
})
