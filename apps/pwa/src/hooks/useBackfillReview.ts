import { useCallback } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useHouseholdId } from '../components/HouseholdProvider'
import type { BackfillOffer, BackfillRange } from '../lib/backfillReview'
import { supabase } from '../lib/supabase'
import { useHouseholdQuery } from './useCollection'

const EVERYTHING: BackfillRange = { from: null, to: null }

/** The range as RPC arguments, an open end left out. */
function rangeArgs({ from, to }: BackfillRange) {
  return { ...(from && { p_from: from }), ...(to && { p_to: to }) }
}

/**
 * The backfilled transactions a range holds, or null when it holds none or they
 * could not be read. Keyed under `transaction_review`, so a saved review
 * refreshes it.
 */
function useOffer(range: BackfillRange) {
  const householdId = useHouseholdId()
  return useHouseholdQuery(
    ['transaction_review', householdId, 'backfill', range.from ?? '', range.to ?? ''],
    async (): Promise<BackfillOffer | null> => {
      const { data, error } = await supabase
        .rpc('backfill_review_offer', rangeArgs(range))
        .maybeSingle()
      if (error) {
        throw error
      }
      return data && data.transactions > 0
        ? { transactions: data.transactions, firstOn: data.first_on, lastOn: data.last_on }
        : null
    },
  )
}

export interface UseBackfillReviewResult {
  /** Everything the member can mark reviewed; null while loading or with nothing to offer. */
  offer: BackfillOffer | null
  /** How many of them `range` holds; null while loading. */
  selected: number | null
  /**
   * Closes the offer, marking what `range` holds reviewed, or nothing when null.
   * Resolves with how many it marked, and rejects when the answer did not save.
   */
  answer: (range: BackfillRange | null) => Promise<number>
}

/**
 * The offer to mark a synced history reviewed in one go, once all of it has been
 * read, and the signed-in member's answer to it.
 */
export function useBackfillReview(range: BackfillRange): UseBackfillReviewResult {
  const householdId = useHouseholdId()
  const queryClient = useQueryClient()
  const offer = useOffer(EVERYTHING)
  const selected = useOffer(range)

  const answer = useCallback(
    async (chosen: BackfillRange | null) => {
      const { data, error } = await supabase.rpc('answer_backfill_review', {
        p_mark_reviewed: chosen !== null,
        ...(chosen && rangeArgs(chosen)),
      })
      if (error) {
        throw error
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['transaction_review', householdId] }),
        queryClient.invalidateQueries({ queryKey: ['transactions', householdId] }),
      ])
      return data
    },
    [queryClient, householdId],
  )

  return {
    offer: offer.data ?? null,
    selected: selected.data === undefined ? null : (selected.data?.transactions ?? 0),
    answer,
  }
}
