import type { GiftPurchase } from '../hooks/useGifts'
import { isSplitMismatch } from '../lib/giftSplit'
import type { ConfirmDeleteTarget } from './ConfirmDeleteModal'

/** The copy shown when deleting one portion of a split card payment is refused. */
export const SPLIT_DELETE_REFUSED =
  'This purchase is one portion of a split card payment. Split it instead to change how the payment is divided.'

/**
 * The delete confirmation for a purchase, naming why the delete was refused
 * when it is one portion of a split card payment, whose portions must still add
 * up to the payment.
 */
export function giftPurchaseDeleteTarget(
  purchase: GiftPurchase,
  onDelete: (id: string) => Promise<void>,
): ConfirmDeleteTarget {
  return {
    title: 'Delete purchase?',
    itemLabel: purchase.description || 'Purchase',
    onConfirm: () => onDelete(purchase.id),
    errorMessage: (error) =>
      isSplitMismatch(error)
        ? SPLIT_DELETE_REFUSED
        : 'Could not delete this purchase. Please try again.',
  }
}
