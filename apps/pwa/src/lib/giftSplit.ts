import type { GiftBudget, GiftPurchase } from '../hooks/useGifts'
import type { GiftCandidate, GiftLinkRecipient } from './giftCandidates'
import { centsToDollars, dollarsToCents } from './money'

/** Where a portion counts: a specific gift, the ad hoc buffer, or nothing yet. */
export type GiftSplitDestination = 'gift' | 'adhoc' | 'unassigned'

/** One portion of a split purchase: where it counts and how much of the whole it is. */
export interface GiftSplitPortion {
  /** A stable key for the form row. */
  key: string
  /** The purchase this portion already is; null for a new one. */
  purchaseId: string | null
  destination: GiftSplitDestination
  /** The chosen gift's recipient, narrowing its occasion picker. */
  recipientId: string
  /** The gift budget a `gift` portion counts against; `''` until chosen. */
  budgetId: string
  /** The record-keeping recipient tag of an `adhoc` portion. */
  tagRecipientId: string | null
  amount: number | string
  description: string
}

/**
 * A split being edited: portions that must add up to `totalCents`. A lone
 * portion is the whole amount, whatever its field says.
 */
export interface GiftSplitDraft {
  totalCents: number
  portions: GiftSplitPortion[]
  /** The household's ad hoc buffer id, or null before its first edit. */
  discretionaryBudgetId: string | null
}

/** The destination columns of a portion, every one stated so a multi-row insert's rows share their keys. */
export interface GiftSplitDestinationColumns {
  gift_budget_id: string | null
  gift_discretionary_budget_id: string | null
  recipient_id: string | null
}

/** One element of `split_gift_purchase`'s `p_portions`. */
export interface GiftSplitRpcPortion extends GiftSplitDestinationColumns {
  id?: string
  amount_cents: number
  description: string
}

/** One purchase of a card transaction linked as a split. */
export interface GiftSplitLinkRow extends GiftSplitDestinationColumns {
  amount_cents: number
  description: string
  purchased_on: string
  transaction_id: string
}

/** A blank portion counting against nothing yet. */
export function newGiftSplitPortion(fields: Partial<GiftSplitPortion> = {}): GiftSplitPortion {
  return {
    key: crypto.randomUUID(),
    purchaseId: null,
    destination: 'unassigned',
    recipientId: '',
    budgetId: '',
    tagRecipientId: null,
    amount: '',
    description: '',
    ...fields,
  }
}

/** Each portion's cents, null where its field is not a number. */
export function splitAmounts(draft: GiftSplitDraft): (number | null)[] {
  return draft.portions.length === 1
    ? [draft.totalCents]
    : draft.portions.map((portion) => dollarsToCents(portion.amount))
}

/** The cents not yet given to a portion; negative once the portions exceed the whole. */
export function splitLeftCents(draft: GiftSplitDraft): number {
  return splitAmounts(draft).reduce<number>((left, cents) => left - (cents ?? 0), draft.totalCents)
}

/** Whether every portion is complete and they add up to the whole. */
export function canSubmitSplit(draft: GiftSplitDraft): boolean {
  return (
    draft.portions.length > 0 &&
    splitLeftCents(draft) === 0 &&
    splitAmounts(draft).every((cents) => cents !== null) &&
    draft.portions.every((portion) =>
      portion.destination === 'gift'
        ? portion.budgetId !== ''
        : portion.destination === 'adhoc'
          ? draft.discretionaryBudgetId !== null
          : true,
    )
  )
}

function destinationColumns(
  portion: GiftSplitPortion,
  discretionaryBudgetId: string | null,
): GiftSplitDestinationColumns {
  return {
    gift_budget_id: portion.destination === 'gift' ? portion.budgetId : null,
    gift_discretionary_budget_id: portion.destination === 'adhoc' ? discretionaryBudgetId : null,
    recipient_id: portion.destination === 'adhoc' ? portion.tagRecipientId : null,
  }
}

/** The purchases linking a card transaction as this split, one per portion. */
export function splitLinkRows(
  draft: GiftSplitDraft,
  transactionId: string,
  purchasedOn: string,
): GiftSplitLinkRow[] {
  const amounts = splitAmounts(draft)
  return draft.portions.map((portion, index) => ({
    ...destinationColumns(portion, draft.discretionaryBudgetId),
    amount_cents: amounts[index] ?? 0,
    description: portion.description.trim(),
    purchased_on: purchasedOn,
    transaction_id: transactionId,
  }))
}

/** The `p_portions` argument of `split_gift_purchase`. */
export function splitRpcPortions(draft: GiftSplitDraft): GiftSplitRpcPortion[] {
  const amounts = splitAmounts(draft)
  return draft.portions.map((portion, index) => ({
    ...(portion.purchaseId !== null && { id: portion.purchaseId }),
    ...destinationColumns(portion, draft.discretionaryBudgetId),
    amount_cents: amounts[index] ?? 0,
    description: portion.description.trim(),
  }))
}

/**
 * The purchases a purchase's split holds, largest first: every visible one
 * sharing its card transaction, or the purchase alone when hand-entered.
 */
export function splitOf(purchase: GiftPurchase, purchases: GiftPurchase[]): GiftPurchase[] {
  if (purchase.transaction_id === null) {
    return [purchase]
  }
  return purchases
    .filter((other) => other.transaction_id === purchase.transaction_id)
    .sort((a, b) =>
      a.amount_cents === b.amount_cents
        ? a.id.localeCompare(b.id)
        : b.amount_cents - a.amount_cents,
    )
}

/** Whether a purchase is one portion of a split card payment. */
export function isSplitPortion(purchase: GiftPurchase, purchases: GiftPurchase[]): boolean {
  return splitOf(purchase, purchases).length > 1
}

/** The split form's starting point for a purchase's split. */
export function splitDraftOf(
  purchase: GiftPurchase,
  purchases: GiftPurchase[],
  budgets: GiftBudget[],
  discretionaryBudgetId: string | null,
): GiftSplitDraft {
  const split = splitOf(purchase, purchases)
  return {
    totalCents: split.reduce((total, portion) => total + portion.amount_cents, 0),
    portions: split.map((portion) => ({
      key: portion.id,
      purchaseId: portion.id,
      destination:
        portion.gift_budget_id !== null
          ? 'gift'
          : portion.gift_discretionary_budget_id !== null
            ? 'adhoc'
            : 'unassigned',
      recipientId:
        budgets.find((budget) => budget.id === portion.gift_budget_id)?.recipient_id ?? '',
      budgetId: portion.gift_budget_id ?? '',
      tagRecipientId: portion.recipient_id,
      amount: centsToDollars(portion.amount_cents),
      description: portion.description,
    })),
    discretionaryBudgetId,
  }
}

/**
 * The split form's starting point for linking a card transaction: one portion
 * for the whole, against a gift where there is one to pick, on the only
 * recipient and their only occasion where there is just one.
 */
export function linkDraftFor(
  candidate: GiftCandidate,
  choices: GiftLinkRecipient[],
  discretionaryBudgetId: string | null,
): GiftSplitDraft {
  const sole = choices.length === 1 ? choices[0] : undefined
  return {
    totalCents: candidate.amountCents,
    portions: [
      newGiftSplitPortion({
        destination: choices.length === 0 ? 'unassigned' : 'gift',
        recipientId: sole?.value ?? '',
        budgetId: sole?.occasions.length === 1 ? sole.occasions[0]!.value : '',
        amount: centsToDollars(candidate.amountCents),
        description: candidate.description,
      }),
    ],
    discretionaryBudgetId,
  }
}

/** Whether a write was refused because a card payment's portions would no longer add up. */
export function isSplitMismatch(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { message?: unknown }).message === 'gift_split_mismatch'
  )
}
