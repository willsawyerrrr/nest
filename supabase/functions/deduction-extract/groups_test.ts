import { assertEquals, assertRejects } from '@std/assert'
import type { SupabaseClient } from '@supabase/supabase-js'
import { loadCandidateGroups, MAX_GROUP_PAYMENTS, MAX_GROUP_TEXT, toCandidates } from './groups.ts'

const SCOPE = { householdId: 'hh-1', memberId: 'm-1', financialYear: 2026 }

/** A client answering each table from `results`, recording every filter by table. */
function fakeAdmin(results: Record<string, { data?: unknown; error?: unknown }>) {
  const filters: Record<string, unknown[][]> = {}
  const admin = {
    from: (table: string) => {
      const record = (...filter: unknown[]) => {
        ;(filters[table] ??= []).push(filter)
        return builder
      }
      const builder = {
        select: () => builder,
        order: () => builder,
        eq: record,
        not: record,
        then: (resolve: (value: unknown) => unknown) =>
          resolve({ data: null, error: null, ...results[table] }),
      }
      return builder
    },
  } as unknown as SupabaseClient
  return { admin, filters }
}

Deno.test('loadCandidateGroups filters both reads by household, member, and year', async () => {
  const { admin, filters } = fakeAdmin({
    deduction_group: { data: [{ id: 'g1', name: 'Adobe' }] },
    deduction: {
      data: [{ group_id: 'g1', description: 'Creative Cloud', deduction_date: '2026-05-01' }],
    },
  })

  assertEquals(await loadCandidateGroups(admin, SCOPE), [{
    id: 'g1',
    name: 'Adobe',
    payments: [{ description: 'Creative Cloud', date: '2026-05-01' }],
  }])
  const scoped = [['household_id', 'hh-1'], ['member_id', 'm-1'], ['financial_year', 2026]]
  assertEquals(filters.deduction_group, [...scoped, ['kind', 'standard']])
  assertEquals(filters.deduction, [...scoped, ['group_id', 'is', null]])
})

Deno.test('loadCandidateGroups throws when either read fails', async () => {
  for (const table of ['deduction_group', 'deduction']) {
    const { admin } = fakeAdmin({
      deduction_group: { data: [] },
      deduction: { data: [] },
      [table]: { error: new Error('down') },
    })
    await assertRejects(() => loadCandidateGroups(admin, SCOPE), Error, 'down')
  }
})

Deno.test('toCandidates lists each distinct description once, latest first, up to the cap', () => {
  const payment = (description: string, deduction_date: string, group_id = 'g1') => ({
    group_id,
    description,
    deduction_date,
  })
  const many = Array.from({ length: 20 }, (_, i) => payment(`Item ${i}`, '2026-01-01', 'g2'))
  const [first, second] = toCandidates(
    [{ id: 'g1', name: 'Adobe' }, { id: 'g2', name: 'x'.repeat(500) }],
    [payment('Adobe', '2026-05-01'), payment('adobe ', '2026-04-01'), ...many],
  )

  assertEquals(first.payments, [{ description: 'Adobe', date: '2026-05-01' }])
  assertEquals(second.payments.length, MAX_GROUP_PAYMENTS)
  assertEquals(second.name.length, MAX_GROUP_TEXT)
})
