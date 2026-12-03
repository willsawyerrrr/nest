import { z } from 'zod'
import {
  householdToday,
  listMembers,
  selectAll,
  type MemberRef,
  type NestContext,
} from '../context.ts'
import { fixedError, spendError, ToolError } from '../errors.ts'
import { requireAllowances } from './shared.ts'
import { isoDateSchema } from './write.ts'

export const TARGET_KINDS = ['budget_line', 'allowance', 'not_budgeted'] as const

export type TargetKind = (typeof TARGET_KINDS)[number]

interface NamedLine {
  id: string
  name: string
}

/** The budget lines and members a target is named from. */
export interface Names {
  lines: NamedLine[]
  members: MemberRef[]
}

export async function loadNames(ctx: NestContext): Promise<Names> {
  const [lines, members] = await Promise.all([
    selectAll<NamedLine>(ctx, 'budget_line'),
    listMembers(ctx),
  ])
  return { lines, members }
}

/** A target as the agent reads it: its kind, and the line or allowance it names. */
export function describeTarget(
  names: Names,
  kind: TargetKind,
  budgetLineId: string | null,
  allowanceMemberId: string | null,
) {
  return {
    kind,
    budget_line:
      budgetLineId === null
        ? null
        : {
            id: budgetLineId,
            name: names.lines.find((line) => line.id === budgetLineId)?.name ?? '',
          },
    allowance_member:
      allowanceMemberId === null
        ? null
        : {
            id: allowanceMemberId,
            name: names.members.find((member) => member.id === allowanceMemberId)?.name ?? '',
          },
  }
}

export const targetFields = {
  target: z.enum(TARGET_KINDS),
  budget_line_id: z.uuid().optional(),
}

/**
 * The RPC target arguments: a budget line by id, the member's own allowance, or
 * Not budgeted. A household with one member has no allowance to target.
 */
export async function targetArgs(
  ctx: NestContext,
  input: { target: TargetKind; budget_line_id?: string | undefined },
) {
  if ((input.target === 'budget_line') !== (input.budget_line_id !== undefined)) {
    throw new ToolError(
      'invalid_details',
      'budget_line_id is given with target budget_line, and only then.',
    )
  }
  if (input.target === 'allowance') await requireAllowances(ctx)
  return {
    p_target_kind: input.target,
    p_budget_line_id: input.budget_line_id ?? null,
    p_allowance_member_id: input.target === 'allowance' ? ctx.memberId : null,
  }
}

interface ResolutionRow {
  transaction_id: string
  target_kind: TargetKind
  budget_line_id: string | null
  allowance_member_id: string | null
  amount_cents: number
  reason: string
  rule_id: string | null
}

/**
 * Where each of `ids` counts, from `spend_resolution`: one entry per
 * allocation (a whole transaction is one), with the reason (`member_choice`,
 * `confirmed_suggestion`, `rule`, `item_details` (the budget item's own
 * details), `suggestion`, or `default`) and the matching rule. A transaction that is not spend has no entry. A target private to a
 * co-member reads as their allowance.
 */
export async function countsToward(ctx: NestContext, ids: string[]) {
  const counts = new Map<string, ReturnType<typeof describeResolution>[]>()
  if (ids.length === 0) return counts
  const [{ data, error }, names] = await Promise.all([
    ctx.supabase.rpc('spend_resolution', { p_transaction_ids: ids }),
    loadNames(ctx),
  ])
  if (error) throw fixedError('query_failed')
  for (const row of (Array.isArray(data) ? data : []) as ResolutionRow[]) {
    const entries = counts.get(row.transaction_id) ?? []
    entries.push(describeResolution(names, row))
    counts.set(row.transaction_id, entries)
  }
  return counts
}

function describeResolution(names: Names, row: ResolutionRow) {
  return {
    ...describeTarget(names, row.target_kind, row.budget_line_id, row.allowance_member_id),
    amount_cents: row.amount_cents,
    reason: row.reason,
    rule_id: row.rule_id,
  }
}

export const setTransactionSpendTargetInput = z.object({
  transaction_id: z.uuid(),
  ...targetFields,
})

/**
 * Sends the whole of a spend transaction to a budget line, the member's own
 * allowance, or Not budgeted, as the member's choice: it beats every rule and
 * never changes on its own. Returns where it now counts.
 */
export async function setTransactionSpendTarget(
  ctx: NestContext,
  input: z.infer<typeof setTransactionSpendTargetInput>,
) {
  const { error } = await ctx.supabase.rpc('set_transaction_spend_target', {
    p_transaction_id: input.transaction_id,
    ...(await targetArgs(ctx, input)),
  })
  if (error) throw spendError(error)
  const counts = await countsToward(ctx, [input.transaction_id])
  return {
    transaction_id: input.transaction_id,
    counts_toward: counts.get(input.transaction_id) ?? [],
  }
}

export const clearTransactionSpendTargetInput = z.object({ transaction_id: z.uuid() })

/**
 * Clears the member's choice on a transaction, returning it to the rules and
 * the default. Returns where it now counts.
 */
export async function clearTransactionSpendTarget(
  ctx: NestContext,
  input: z.infer<typeof clearTransactionSpendTargetInput>,
) {
  const { error } = await ctx.supabase.rpc('clear_transaction_spend_target', {
    p_transaction_id: input.transaction_id,
  })
  if (error) throw spendError(error)
  const counts = await countsToward(ctx, [input.transaction_id])
  return {
    transaction_id: input.transaction_id,
    counts_toward: counts.get(input.transaction_id) ?? [],
  }
}

export const getActualSpendInput = z.object({ from: isoDateSchema, to: isoDateSchema })

interface SpendRow {
  target_kind: TargetKind
  budget_line_id: string | null
  allowance_member_id: string | null
  status: string
  spent_cents: number
  transaction_count: number
}

/**
 * Spend posted on local days `from`..`to` per target (budget line, allowance,
 * or Not budgeted), settled and pending apart, from `actual_spend_by_target`.
 * Refunds net off; transfers and uncategorised income never count.
 */
export async function getActualSpend(ctx: NestContext, input: z.infer<typeof getActualSpendInput>) {
  if (input.to < input.from) {
    throw new ToolError('invalid_details', 'to must not be before from.')
  }
  const [{ data, error }, names] = await Promise.all([
    ctx.supabase.rpc('actual_spend_by_target', { p_start: input.from, p_end: input.to }),
    loadNames(ctx),
  ])
  if (error || !Array.isArray(data)) throw fixedError('query_failed')
  const byTarget = new Map<
    string,
    ReturnType<typeof describeTarget> & {
      settled_cents: number
      pending_cents: number
      total_cents: number
      transaction_count: number
    }
  >()
  for (const row of data as SpendRow[]) {
    const key = `${row.target_kind}:${row.budget_line_id}:${row.allowance_member_id}`
    const entry = byTarget.get(key) ?? {
      ...describeTarget(names, row.target_kind, row.budget_line_id, row.allowance_member_id),
      settled_cents: 0,
      pending_cents: 0,
      total_cents: 0,
      transaction_count: 0,
    }
    if (row.status === 'pending') entry.pending_cents += row.spent_cents
    else entry.settled_cents += row.spent_cents
    entry.total_cents += row.spent_cents
    entry.transaction_count += row.transaction_count
    byTarget.set(key, entry)
  }
  const targets = [...byTarget.values()].sort((a, b) => b.total_cents - a.total_cents)
  const sum = (key: 'settled_cents' | 'pending_cents' | 'total_cents') =>
    targets.reduce((total, target) => total + target[key], 0)
  return {
    from: input.from,
    to: input.to,
    settled_cents: sum('settled_cents'),
    pending_cents: sum('pending_cents'),
    total_cents: sum('total_cents'),
    targets,
  }
}

export const setDefaultBudgetLineInput = z.object({
  budget_line_id: z.uuid().nullable(),
  from: isoDateSchema.optional(),
})

/**
 * Sets the household default item from local day `from` (default today) on,
 * superseding any later change, or with `null` counts uncaught spend as Not
 * budgeted from then.
 */
export async function setDefaultBudgetLine(
  ctx: NestContext,
  input: z.infer<typeof setDefaultBudgetLineInput>,
) {
  const from = input.from ?? (await householdToday(ctx))
  const { error } = await ctx.supabase.rpc('set_household_default_budget_line', {
    p_budget_line_id: input.budget_line_id,
    p_from: from,
  })
  if (error) throw spendError(error)
  return { budget_line_id: input.budget_line_id, from }
}

interface DefaultRow {
  valid_from: string
  budget_line_id: string | null
}

/**
 * The household default item over time, earliest first, and the one in force
 * on `today`.
 */
export async function defaultBudgetLines(ctx: NestContext, today: string) {
  const [rows, lines] = await Promise.all([
    selectAll<DefaultRow>(ctx, 'household_default_budget_line', {
      household_id: ctx.householdId,
    }),
    selectAll<NamedLine>(ctx, 'budget_line'),
  ])
  const history = rows
    .sort((a, b) => a.valid_from.localeCompare(b.valid_from))
    .map((row) => ({
      valid_from: row.valid_from,
      budget_line:
        row.budget_line_id === null
          ? null
          : {
              id: row.budget_line_id,
              name: lines.find((line) => line.id === row.budget_line_id)?.name ?? '',
            },
    }))
  const current = history.filter((row) => row.valid_from <= today).at(-1)?.budget_line ?? null
  return { current, history }
}
