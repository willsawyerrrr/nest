/**
 * The service-role row load behind the household's fortnightly buffer — the I/O
 * glue both `notify-eval` and `intent-summary` wire in. The shaping and the
 * whole-year + active-now reconciliation itself are `@nest/household`'s
 * {@link summariseHouseholdFromRows}, shared with the PWA Summary so the Siri
 * figure and the app never disagree.
 *
 * The breakdown- and gift-derived budget lines are read straight from
 * `budget_line`: the `reconcile_derived_lines` triggers keep their annual
 * `amount_cents` canonical, so this path reads the row and touches none of the
 * breakdown or gift tables.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import type { BudgetSummaryBundle, SaverRow } from '@nest/household'
import type { PayCycle } from '@nest/plan'
import { financialYearInTimeZone } from '@nest/tax'

/** A raw `accounts` row, as much of it as the saver derivation reads. */
export interface AccountRow {
  id: string
  owner_member_id: string | null
  source: string
  type: string
}

/** A raw `account_balance` row. */
export interface BalanceRow {
  account_id: string
  balance_cents: number
}

/**
 * The interest-bearing saver rows the buffer reads: the synced Up savers
 * (`source = 'up'`, `type = 'savings'`, matching the PWA's `useSavers`), each
 * joined to its balance.
 */
export function toSaverRows(
  accounts: readonly AccountRow[],
  balances: readonly BalanceRow[],
): SaverRow[] {
  const balanceByAccount = new Map(
    balances.map((balance) => [balance.account_id, balance.balance_cents]),
  )
  return accounts
    .filter((account) => account.source === 'up' && account.type === 'savings')
    .map((account) => ({
      id: account.id,
      owner_member_id: account.owner_member_id,
      balance_cents: balanceByAccount.get(account.id) ?? 0,
    }))
}

/**
 * Reads every row of `table` for one household on a service-role `admin`
 * client, optionally narrowed to a financial year. The single point that owns
 * the `select('*')` shape both the buffer bundle and `notify-eval` read through.
 */
export async function readHouseholdTable(
  admin: SupabaseClient,
  householdId: string,
  table: string,
  financialYear?: number,
) {
  let query = admin.from(table).select('*').eq('household_id', householdId)
  if (financialYear !== undefined) {
    query = query.eq('financial_year', financialYear)
  }
  const { data, error } = await query
  if (error) {
    throw new Error(`Failed to read ${table}: ${error.message}`)
  }
  // deno-lint-ignore no-explicit-any
  return (data ?? []) as any[]
}

/**
 * The household's pay cycle history, for `payCyclePeriod`. A failed read is
 * logged and answers an empty history, which the engine takes as fortnightly:
 * the caller then states a true fortnightly figure rather than none.
 */
export async function loadPayCycles(
  admin: SupabaseClient,
  householdId: string,
): Promise<PayCycle[]> {
  try {
    return await readHouseholdTable(admin, householdId, 'household_pay_cycle')
  } catch (error) {
    console.error('Pay cycle unavailable, using fortnightly', error)
    return []
  }
}

/**
 * Loads every table {@link summariseHouseholdFromRows} reads for one household.
 * The financial-year-scoped tables are filtered to the year containing the
 * household's local day at `now`, matching how each PWA hook scopes its own read.
 */
export async function loadBudgetSummaryBundle(
  admin: SupabaseClient,
  householdId: string,
  now: Date,
): Promise<BudgetSummaryBundle> {
  const forHousehold = (table: string, fy?: number) =>
    readHouseholdTable(admin, householdId, table, fy)

  const household = await admin
    .from('households')
    .select('timezone')
    .eq('id', householdId)
    .maybeSingle()
  if (household.error) {
    throw new Error(`Failed to read households: ${household.error.message}`)
  }
  if (!household.data) {
    throw new Error(`No household ${householdId}`)
  }
  const timeZone = household.data.timezone as string
  const financialYear = financialYearInTimeZone(now, timeZone)

  const [
    inflows,
    taxProfiles,
    contributions,
    helpDebts,
    deductions,
    members,
    budgetLines,
    memberAllowances,
    temporaryItems,
    savingsGoals,
    accounts,
    accountBalances,
  ] = await Promise.all([
    forHousehold('inflows'),
    forHousehold('tax_profile', financialYear),
    forHousehold('super_contribution', financialYear),
    forHousehold('help_debt'),
    forHousehold('deduction', financialYear),
    forHousehold('members'),
    forHousehold('budget_line'),
    forHousehold('member_allowance'),
    forHousehold('temporary_item'),
    forHousehold('savings_goal'),
    forHousehold('accounts'),
    forHousehold('account_balance'),
  ])

  return {
    inflows,
    taxProfiles,
    contributions,
    helpDebts,
    deductions,
    members,
    budgetLines,
    memberAllowances,
    temporaryItems,
    savingsGoals,
    savers: toSaverRows(accounts, accountBalances),
    timeZone,
  }
}
