import { useRef, useState } from 'react'
import type { DeductionGroupRow } from './useDeductionGroups'

export interface DeductionGroupChoice {
  /** The chosen group, or null for a deduction on its own. */
  groupId: string | null
  /** Whether `id` is one of the groups on offer. */
  offers: (id: string | undefined) => boolean
  /** Makes the member's own choice, None (null) included. */
  pick: (id: string | null) => void
  /**
   * Chooses the group a receipt read suggested, or clears one an earlier read
   * did, unless the member has picked for themselves. Reports whether it chose
   * a group.
   */
  suggest: (id: string | undefined) => boolean
}

/**
 * Holds which of `groups` a deduction is filed under, starting on `start` when
 * it is one of them, and remembers whether the member chose it themselves.
 */
export function useDeductionGroupChoice(
  groups: DeductionGroupRow[],
  start: string | null | undefined,
): DeductionGroupChoice {
  const offers = (id: string | null | undefined) => groups.some((group) => group.id === id)
  const [groupId, setGroupId] = useState(() => (start && offers(start) ? start : null))
  const claimed = useRef(false)

  return {
    groupId,
    offers,
    pick: (id) => {
      claimed.current = true
      setGroupId(id)
    },
    suggest: (id) => {
      if (claimed.current) {
        return false
      }
      const offered = id !== undefined && offers(id) ? id : null
      setGroupId(offered)
      return offered !== null
    },
  }
}
