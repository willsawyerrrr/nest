import { assertEquals } from '@std/assert'
import { goalsVisibleTo, goalsVisibleToAll } from './goalVisibility.ts'

const shared = { id: 'shared', owner_member_id: null }
const alex = { id: 'alex', owner_member_id: 'm-1' }
const sam = { id: 'sam', owner_member_id: 'm-2' }

Deno.test("goalsVisibleTo drops a co-member's own goals", () => {
  assertEquals(goalsVisibleTo([shared, alex, sam], 'm-1'), [shared, alex])
})

Deno.test('goalsVisibleToAll keeps an owned goal only in a household of one', () => {
  assertEquals(goalsVisibleToAll([shared, alex, sam], 2), [shared])
  assertEquals(goalsVisibleToAll([shared, alex], 1), [shared, alex])
})
