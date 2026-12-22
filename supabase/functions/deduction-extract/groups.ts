/**
 * The member's own deduction groups a receipt might belong to, as the model is
 * shown them: each with a few of the payments already filed in it.
 */

import type { SupabaseClient } from '@supabase/supabase-js'

/** The most payments listed per group: the latest of each distinct description. */
export const MAX_GROUP_PAYMENTS = 8

/** The most characters of a group name or payment description shown to the model. */
export const MAX_GROUP_TEXT = 120

/** Whose groups to consider, and for which financial year. */
export interface GroupScope {
  /** The caller's own household, resolved from their JWT. */
  householdId: string
  memberId: string
  financialYear: number
}

/** A group the receipt might belong to. */
export interface CandidateGroup {
  id: string
  name: string
  /** Payments already filed in the group, latest first. */
  payments: { description: string; date: string }[]
}

interface GroupRow {
  id: string
  name: string
}

interface PaymentRow {
  group_id: string
  description: string
  deduction_date: string
}

/** Joins payments, given latest first, to their groups, capping each group's list. */
export function toCandidates(groups: GroupRow[], payments: PaymentRow[]): CandidateGroup[] {
  return groups.map(({ id, name }) => {
    const latest = new Map<string, { description: string; date: string }>()
    for (const payment of payments) {
      if (payment.group_id !== id) continue
      const description = payment.description.trim().slice(0, MAX_GROUP_TEXT)
      const key = description.toLowerCase()
      if (!latest.has(key)) latest.set(key, { description, date: payment.deduction_date })
      if (latest.size === MAX_GROUP_PAYMENTS) break
    }
    return { id, name: name.trim().slice(0, MAX_GROUP_TEXT), payments: [...latest.values()] }
  })
}

/**
 * Loads the member's standard groups for the financial year with their recent
 * payments. `admin` bypasses RLS, so both reads are filtered by household as
 * well as member: a member of another household matches nothing. Throws when
 * either read fails.
 */
export async function loadCandidateGroups(
  admin: SupabaseClient,
  { householdId, memberId, financialYear }: GroupScope,
): Promise<CandidateGroup[]> {
  const [groups, payments] = await Promise.all([
    admin
      .from('deduction_group')
      .select('id, name')
      .eq('household_id', householdId)
      .eq('member_id', memberId)
      .eq('financial_year', financialYear)
      .eq('kind', 'standard')
      .order('created_at'),
    admin
      .from('deduction')
      .select('group_id, description, deduction_date')
      .eq('household_id', householdId)
      .eq('member_id', memberId)
      .eq('financial_year', financialYear)
      .not('group_id', 'is', null)
      .order('deduction_date', { ascending: false }),
  ])
  const error = groups.error ?? payments.error
  if (error) throw error
  return toCandidates(groups.data as GroupRow[], payments.data as PaymentRow[])
}
