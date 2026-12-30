/**
 * The Up categories a transaction-review prompt suggests beside the current
 * one: the others the payee's past transactions hold. Up's own category stays
 * the starting point; a payee always filed under it suggests nothing.
 */

/** The most categories suggested beside the current one. */
export const MAX_SUGGESTIONS = 3

/** How many of a payee's transactions on one account hold a category (`payee_categories`). */
export interface PayeeCategoryRow {
  /** The trimmed, lower-cased description. */
  payee: string
  account_id: string
  external_category: string
  uses: number
  last_used_at: string
}

/** A category offered on the notification. */
export interface SuggestedCategory {
  id: string
  name: string
}

/**
 * Up to {@link MAX_SUGGESTIONS} categories the transaction's payee has had
 * other than its current one, most used first, then most recently used.
 *
 * `history` must hold only accounts the prompt's recipient can see, so a
 * suggestion never tells them of a co-member's private spending.
 */
export function suggestCategories(
  transaction: { description: string; external_category: string | null },
  history: readonly PayeeCategoryRow[],
  categories: readonly SuggestedCategory[],
): SuggestedCategory[] {
  const payee = transaction.description.trim().toLowerCase()
  const totals = new Map<string, { uses: number; last: number }>()
  for (const row of history) {
    if (row.payee !== payee || row.external_category === transaction.external_category) continue
    const total = totals.get(row.external_category) ?? { uses: 0, last: 0 }
    totals.set(row.external_category, {
      uses: total.uses + row.uses,
      last: Math.max(total.last, Date.parse(row.last_used_at)),
    })
  }
  const names = new Map(categories.map(({ id, name }) => [id, name]))
  return [...totals]
    .sort(([, a], [, b]) => b.uses - a.uses || b.last - a.last)
    .flatMap(([id]) => {
      const name = names.get(id)
      return name === undefined ? [] : [{ id, name }]
    })
    .slice(0, MAX_SUGGESTIONS)
}
