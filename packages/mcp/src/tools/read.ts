import {
  summariseHouseholdFromRows,
  type BudgetSummaryBundle,
  type SaverRow,
} from '@nest/household'
import {
  amountsOf,
  isBudgetLineActive,
  isBudgetLineRetired,
  lastActiveDay,
  type Amounts,
  type Frequency,
} from '@nest/plan'
import { financialYearInTimeZone } from '@nest/tax'
import {
  householdTimeZone,
  householdToday,
  listMembers,
  selectAll,
  type NestContext,
} from '../context.ts'
import { fixedError } from '../errors.ts'
import { payCadence } from './payCycle.ts'
import { shapeAmounts } from './shared.ts'

interface BudgetLineRecord {
  id: string
  name: string
  line_group: string
  amount_cents: number
  foreign_currency: string | null
  foreign_amount_cents: number | null
  frequency: Frequency
  interval_count: number | null
  management_url: string | null
  is_gift_line: boolean
  managed_by?: string | null
  breakdown_id: string | null
  goal_id: string | null
  destination_account_id: string | null
  allowance_member_id: string | null
  starts_on: string
  retired_on: string | null
  replaces_id?: string | null
}

/** Where a line's lifespan stands on `today`: in the plan, starting later, or retired. */
function lifespanStatus(row: BudgetLineRecord, today: string): 'active' | 'upcoming' | 'retired' {
  const lifespan = { startsOn: row.starts_on, retiredOn: row.retired_on }
  if (isBudgetLineRetired(lifespan, today)) return 'retired'
  return isBudgetLineActive(lifespan, today) ? 'active' : 'upcoming'
}

/**
 * The household's budget lines, optionally narrowed to those whose name contains
 * `name` (case-insensitive), each with its amount normalised to a week, a
 * fortnight, a month, and a year, the foreign price it is converted from (null for an AUD line), its lifespan and where it stands today, and whether spending has ever
 * counted toward it (such a line can be retired but not deleted). Retired lines
 * are listed only with `include_retired`.
 */
export async function listBudgetLines(
  ctx: NestContext,
  input: { name?: string | undefined; include_retired?: boolean | undefined },
) {
  const [today, rows, counted] = await Promise.all([
    householdToday(ctx),
    selectAll<BudgetLineRecord>(ctx, 'budget_line'),
    ctx.supabase.rpc('budget_lines_with_counted_spend'),
  ])
  if (counted.error) {
    throw fixedError('query_failed')
  }
  const withSpend = new Set(Array.isArray(counted.data) ? (counted.data as string[]) : [])
  const needle = input.name?.trim().toLowerCase()
  const lines = rows
    .filter((row) => needle === undefined || row.name.toLowerCase().includes(needle))
    .filter((row) => input.include_retired === true || lifespanStatus(row, today) !== 'retired')
    .sort((a, b) => a.line_group.localeCompare(b.line_group) || a.name.localeCompare(b.name))
    .map((row) => {
      const interval = row.interval_count ?? undefined
      return {
        id: row.id,
        name: row.name,
        group: row.line_group,
        amount_cents: row.amount_cents,
        foreign_currency: row.foreign_currency ?? null,
        foreign_amount_cents: row.foreign_amount_cents ?? null,
        frequency: row.frequency,
        interval_count: row.interval_count,
        ...shapeAmounts(amountsOf(row.amount_cents, row.frequency, interval)),
        management_url: row.management_url,
        derived: row.breakdown_id !== null || row.is_gift_line,
        managed_in_up: row.managed_by === 'up',
        goal_id: row.goal_id,
        destination_account_id: row.destination_account_id,
        allowance_member_id: row.allowance_member_id,
        starts_on: row.starts_on,
        retired_on: row.retired_on,
        ends_on:
          row.line_group === 'temporary' && row.retired_on !== null
            ? lastActiveDay(row.retired_on)
            : null,
        status: lifespanStatus(row, today),
        replaces: row.replaces_id ?? null,
        has_counted_spend: withSpend.has(row.id),
      }
    })
  return { lines }
}

interface AccountRecord {
  id: string
  source: string
  type: string
  owner_member_id: string | null
  balance_cents: number | null
}

interface GoalRecord {
  id: string
  name: string
  target_amount_cents: number
  current_balance_cents: number
  target_date: string | null
  linked_account_id: string | null
  queue_position: number | null
  annual_interest_bps: number | null
  planned_contribution_cents: number | null
  managed_by: string | null
  maybuy_status?: 'active' | 'paused' | 'saved' | null
  instalment_cents?: number | null
  instalment_frequency?: string | null
}

/**
 * The household's savings goals with progress. A goal's saved amount is its
 * linked saver's synced balance where that saver is visible to the member, else
 * the balance entered on the goal. A goal with a linked Savings/Investments
 * budget line active today is active, as is a Maybuy, which its own instalments
 * fund; any other is reached when its balance covers its target, else queued.
 */
export async function listSavingsGoals(ctx: NestContext) {
  const [goals, accounts, lines, today] = await Promise.all([
    selectAll<GoalRecord>(ctx, 'savings_goal'),
    selectAll<AccountRecord>(ctx, 'accounts_with_balance'),
    selectAll<BudgetLineRecord>(ctx, 'budget_line'),
    householdToday(ctx),
  ])
  const balanceByAccount = new Map(accounts.map((a) => [a.id, a.balance_cents ?? 0]))
  const fundedGoalIds = new Set(
    lines.flatMap((line) =>
      line.goal_id === null || lifespanStatus(line, today) !== 'active' ? [] : [line.goal_id],
    ),
  )

  const shaped = goals
    .map((goal) => {
      const saved =
        goal.linked_account_id !== null && balanceByAccount.has(goal.linked_account_id)
          ? balanceByAccount.get(goal.linked_account_id)!
          : goal.current_balance_cents
      return {
        id: goal.id,
        name: goal.name,
        saved_cents: saved,
        target_cents: goal.target_amount_cents,
        remaining_cents: Math.max(goal.target_amount_cents - saved, 0),
        progress_percent:
          goal.target_amount_cents > 0
            ? Math.round((saved / goal.target_amount_cents) * 1000) / 10
            : null,
        target_date: goal.target_date,
        status:
          fundedGoalIds.has(goal.id) || goal.maybuy_status
            ? ('active' as const)
            : saved >= goal.target_amount_cents
              ? ('reached' as const)
              : ('queued' as const),
        queue_position: goal.queue_position,
        annual_interest_bps: goal.annual_interest_bps,
        planned_contribution_cents: goal.planned_contribution_cents,
        managed_in_up: goal.managed_by === 'up',
        maybuy: goal.maybuy_status
          ? {
              status: goal.maybuy_status,
              instalment_cents: goal.instalment_cents ?? null,
              instalment_frequency: goal.instalment_frequency ?? null,
            }
          : null,
      }
    })
    .sort((a, b) => {
      if (a.target_date !== null && b.target_date !== null) {
        return a.target_date.localeCompare(b.target_date) || a.name.localeCompare(b.name)
      }
      if (a.target_date !== null) return -1
      if (b.target_date !== null) return 1
      return a.name.localeCompare(b.name)
    })

  return {
    goals: shaped,
    total_saved_cents: shaped.reduce((sum, goal) => sum + goal.saved_cents, 0),
    total_target_cents: shaped.reduce((sum, goal) => sum + goal.target_cents, 0),
  }
}

interface WishlistRecord {
  id: string
  name: string
  amount_cents: number
  member_id: string | null
  note: string | null
}

/** The household's wishlist, each item tagged with the member's name where one is set. */
export async function listWishlist(ctx: NestContext) {
  const [items, members] = await Promise.all([
    selectAll<WishlistRecord>(ctx, 'wishlist_item'),
    listMembers(ctx),
  ])
  const nameById = new Map(members.map((member) => [member.id, member.name]))
  const shaped = items
    .map((item) => ({
      id: item.id,
      name: item.name,
      amount_cents: item.amount_cents,
      member_id: item.member_id,
      member: item.member_id === null ? null : (nameById.get(item.member_id) ?? null),
      note: item.note,
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
  return {
    items: shaped,
    total_cents: shaped.reduce((sum, item) => sum + item.amount_cents, 0),
  }
}

type PeriodKey = 'weekly_cents' | 'fortnightly_cents' | 'monthly_cents'

/** `amounts` as `<name>_weekly_cents`, `_fortnightly_cents`, and `_monthly_cents`; each null where the figure is private. */
function inEachPeriod<Name extends string, Value extends Amounts | null>(
  name: Name,
  amounts: Value,
) {
  return {
    [`${name}_weekly_cents`]: amounts?.weeklyCents ?? null,
    [`${name}_fortnightly_cents`]: amounts?.fortnightlyCents ?? null,
    [`${name}_monthly_cents`]: amounts?.monthlyCents ?? null,
  } as Record<`${Name}_${PeriodKey}`, Value extends null ? number | null : number>
}

function mapGroups(
  groups: Readonly<Record<string, Amounts>>,
  period: 'weeklyCents' | 'fortnightlyCents' | 'monthlyCents',
): Record<string, number> {
  return Object.fromEntries(
    Object.entries(groups).map(([group, amounts]) => [group, amounts[period]]),
  )
}

/**
 * The household's buffer over a week, a fortnight, a month, and a year, with the
 * cadence of its pay cycle, computed with the same
 * `summariseHouseholdFromRows` the PWA Summary and the Siri figure use, over
 * rows read under the member's own row-level security. A co-member's saver
 * balances are hidden from the member, so interest projected on a goal linked
 * to one is left out of the estimate. The lines drawn from a co-member's
 * allowance are hidden too: the buffer counts the allowance itself, but only the
 * member's own allowance reports what is drawn and what remains.
 */
export async function getFortnightlyBuffer(ctx: NestContext) {
  const now = ctx.now()
  const timeZone = await householdTimeZone(ctx)
  const financialYear = financialYearInTimeZone(now, timeZone)
  const scoped = { financial_year: financialYear }
  const [
    inflows,
    taxProfiles,
    contributions,
    helpDebts,
    deductions,
    members,
    budgetLines,
    memberAllowances,
    savingsGoals,
    accounts,
    cadence,
  ] = await Promise.all([
    selectAll<BudgetSummaryBundle['inflows'][number]>(ctx, 'inflows'),
    selectAll<BudgetSummaryBundle['taxProfiles'][number]>(ctx, 'tax_profile', scoped),
    selectAll<BudgetSummaryBundle['contributions'][number]>(ctx, 'super_contribution', scoped),
    selectAll<BudgetSummaryBundle['helpDebts'][number]>(ctx, 'help_debt'),
    selectAll<BudgetSummaryBundle['deductions'][number]>(ctx, 'deduction', scoped),
    selectAll<BudgetSummaryBundle['members'][number] & { name: string }>(ctx, 'members'),
    selectAll<BudgetSummaryBundle['budgetLines'][number]>(ctx, 'budget_line'),
    selectAll<BudgetSummaryBundle['memberAllowances'][number]>(ctx, 'member_allowance'),
    selectAll<BudgetSummaryBundle['savingsGoals'][number]>(ctx, 'savings_goal'),
    selectAll<AccountRecord>(ctx, 'accounts_with_balance'),
    payCadence(ctx),
  ])
  const savers: SaverRow[] = accounts
    .filter((account) => account.source === 'up' && account.type === 'savings')
    .map((account) => ({
      id: account.id,
      owner_member_id: account.owner_member_id,
      balance_cents: account.balance_cents ?? 0,
    }))

  const summary = summariseHouseholdFromRows(
    {
      inflows,
      taxProfiles,
      contributions,
      helpDebts,
      deductions,
      members,
      budgetLines,
      memberAllowances,
      savingsGoals,
      savers,
      timeZone,
    },
    now,
  )
  return {
    financial_year: financialYear,
    pay_cadence: cadence,
    weekly_buffer_cents: summary.afterSaving.weeklyCents,
    fortnightly_buffer_cents: summary.afterSaving.fortnightlyCents,
    monthly_buffer_cents: summary.afterSaving.monthlyCents,
    annual_buffer_cents: summary.afterSaving.annualCents,
    ...inEachPeriod('available', summary.available),
    ...inEachPeriod('outgoings', summary.outgoings),
    ...inEachPeriod('savings', summary.savingsBlock),
    one_off_annual_cents: summary.oneOffCents,
    groups_weekly_cents: mapGroups(summary.groups, 'weeklyCents'),
    groups_fortnightly_cents: mapGroups(summary.groups, 'fortnightlyCents'),
    groups_monthly_cents: mapGroups(summary.groups, 'monthlyCents'),
    allowances: summary.allowances.map((allowance) => {
      const own = allowance.memberId === ctx.memberId
      return {
        member: members.find((member) => member.id === allowance.memberId)?.name ?? null,
        member_id: allowance.memberId,
        ...inEachPeriod('allowance', allowance.allowance),
        ...inEachPeriod('drawn', own ? allowance.drawn : null),
        ...inEachPeriod('remaining', own ? allowance.remaining : null),
      }
    }),
  }
}
