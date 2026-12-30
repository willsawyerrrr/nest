import { assertEquals } from '@std/assert'
import { type PayeeCategoryRow, suggestCategories } from './categorySuggestions.ts'

const CATEGORIES = ['fuel', 'groceries', 'takeaway', 'booze', 'pets']
  .map((id) => ({ id, name: id.toUpperCase() }))

/** `category` used `uses` times for `payee`, last on `day` of November. */
function used(category: string, uses: number, day = 1, payee = 'bp'): PayeeCategoryRow {
  return {
    payee,
    account_id: 'a-1',
    external_category: category,
    uses,
    last_used_at: new Date(Date.UTC(2026, 10, day)).toISOString(),
  }
}

function suggest(external_category: string | null, history: PayeeCategoryRow[]): string[] {
  return suggestCategories({ description: ' BP ', external_category }, history, CATEGORIES)
    .map(({ id }) => id)
}

Deno.test('suggests the payee’s other categories, most used first', () => {
  const history = [used('groceries', 2), used('fuel', 20), used('takeaway', 5)]
  assertEquals(suggest('fuel', history), ['takeaway', 'groceries'])
  assertEquals(suggest('groceries', history), ['fuel', 'takeaway'])
  assertEquals(suggest(null, history), ['fuel', 'takeaway', 'groceries'])
  assertEquals(
    suggestCategories({ description: 'BP', external_category: 'fuel' }, history, CATEGORIES)[0],
    { id: 'takeaway', name: 'TAKEAWAY' },
  )
})

Deno.test('suggests nothing for a payee only ever filed under the current category', () => {
  assertEquals(suggest('fuel', []), [])
  assertEquals(suggest('fuel', [used('fuel', 20)]), [])
  assertEquals(suggest('fuel', [used('groceries', 9, 1, 'elsewhere')]), [])
})

Deno.test('sums uses over accounts, breaks a tie by recency, and stops at three', () => {
  assertEquals(
    suggest('fuel', [
      used('booze', 2, 3),
      used('takeaway', 2, 9),
      used('pets', 2),
      { ...used('pets', 1), account_id: 'a-2' },
      used('groceries', 1),
    ]),
    ['pets', 'takeaway', 'booze'],
  )
})

Deno.test('never suggests a category Up does not list', () => {
  assertEquals(suggest('fuel', [used('retired', 5), used('pets', 1)]), ['pets'])
})
