import { z } from 'zod'
import { retiredOnAfter, type Frequency } from '@nest/plan'
import { householdToday, resolveMember, selectAll, type NestContext } from '../context.ts'
import { fixedError, LINE_MANAGED_IN_UP, ToolError, writeError } from '../errors.ts'
import { requireAccount, requireAllowances } from './shared.ts'
import { centsSchema, isoDateSchema } from './write.ts'

export const BUDGET_GROUPS = [
  'needs',
  'wants',
  'discretionary',
  'temporary',
  'savings',
  'investments',
] as const

export const FREQUENCIES = [
  'weekly',
  'fortnightly',
  'monthly',
  'quarterly',
  'biannual',
  'annual',
  'every_n_weeks',
  'every_n_months',
] as const satisfies readonly Frequency[]

const MANAGEMENT_URL_MAX_LENGTH = 2048

/** A bare web address (`netflix.com/account`): dotted host labels, then an optional path, query, or fragment. */
const BARE_DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+([/?#]\S*)?$/i

/** A storable http(s) URL from a typed link (a bare domain gains `https://`), or `null` when it is not one. */
function normaliseManagementUrl(value: string): string | null {
  const trimmed = value.trim()
  const candidate = BARE_DOMAIN.test(trimmed) ? `https://${trimmed}` : trimmed
  if (candidate.length > MANAGEMENT_URL_MAX_LENGTH || /\s/.test(candidate)) return null
  try {
    const { protocol } = new URL(candidate)
    return protocol === 'http:' || protocol === 'https:' ? candidate : null
  } catch {
    return null
  }
}

const managementUrlSchema = z
  .string()
  .refine((value) => normaliseManagementUrl(value) !== null, 'Expected an http(s) web address')

export const intervalSchema = z.number().int().min(1).max(1_000)

const currencySchema = z.string().regex(/^[A-Z]{3}$/, 'Expected a three-letter currency code')

/** An amount in hundredths of a currency's unit, whether or not the currency has a minor unit. */
const foreignAmountSchema = z.number().int().min(0)

export const addBudgetLineInput = z.object({
  name: z.string().trim().min(1),
  group: z.enum(BUDGET_GROUPS),
  amount_cents: centsSchema.optional(),
  foreign_currency: currencySchema.optional(),
  foreign_amount_cents: foreignAmountSchema.optional(),
  frequency: z.enum(FREQUENCIES),
  interval_count: intervalSchema.optional(),
  management_url: managementUrlSchema.optional(),
  goal_id: z.uuid().optional(),
  destination_account_id: z.uuid().optional(),
  allowance_member: z.string().trim().min(1).optional(),
  starts_on: isoDateSchema.optional(),
  ends_on: isoDateSchema.optional(),
})

export const updateBudgetLineInput = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1).optional(),
  group: z.enum(BUDGET_GROUPS).optional(),
  amount_cents: centsSchema.optional(),
  foreign_currency: currencySchema.nullable().optional(),
  foreign_amount_cents: foreignAmountSchema.nullable().optional(),
  frequency: z.enum(FREQUENCIES).optional(),
  interval_count: intervalSchema.optional(),
  management_url: managementUrlSchema.nullable().optional(),
  goal_id: z.uuid().nullable().optional(),
  destination_account_id: z.uuid().nullable().optional(),
  allowance_member: z.string().trim().min(1).nullable().optional(),
  starts_on: isoDateSchema.optional(),
  ends_on: isoDateSchema.optional(),
  change_from: isoDateSchema.optional(),
})

export const deleteBudgetLineInput = z.object({ id: z.uuid() })

export const keepBudgetLineInput = z.object({ id: z.uuid() })

export const retireBudgetLineInput = z.object({
  id: z.uuid(),
  retire_on: isoDateSchema.optional(),
  new_default_line_id: z.uuid().optional(),
})

const hasInterval = (frequency: string) =>
  frequency === 'every_n_weeks' || frequency === 'every_n_months'

/** The count the database holds for `frequency`: required for `every_n_*`, null for every fixed one. */
export function intervalFor(frequency: string, count: number | null | undefined): number | null {
  if (!hasInterval(frequency)) {
    if (count !== undefined && count !== null) {
      throw new ToolError(
        'invalid_details',
        'interval_count applies only to every_n_weeks and every_n_months.',
      )
    }
    return null
  }
  if (count === undefined || count === null) {
    throw new ToolError('invalid_details', `${frequency} needs an interval_count.`)
  }
  return count
}

interface ForeignPrice {
  foreign_currency: string | null
  foreign_amount_cents: number | null
}

/**
 * The foreign price `input` states: both fields or neither (`undefined`), and
 * both null for an AUD price.
 */
function statedForeignPrice(input: {
  foreign_currency?: string | null | undefined
  foreign_amount_cents?: number | null | undefined
}): ForeignPrice | undefined {
  const { foreign_currency: currency, foreign_amount_cents: amount } = input
  if (currency === undefined && amount === undefined) return undefined
  if ((currency === null || currency === undefined) !== (amount === null || amount === undefined)) {
    throw new ToolError(
      'invalid_details',
      'foreign_currency and foreign_amount_cents are given together.',
    )
  }
  return { foreign_currency: currency ?? null, foreign_amount_cents: amount ?? null }
}

const BOTH_PRICES = new ToolError(
  'invalid_details',
  'Price a line either in AUD with amount_cents or in another currency with foreign_currency and foreign_amount_cents, not both.',
)

type Group = (typeof BUDGET_GROUPS)[number]

const linksGoal = (group: Group) => group === 'savings' || group === 'investments'

/**
 * The `retired_on` a line in `group` is written with: the day after `endsOn`, its
 * last active day, or `current` when none is given. Only a Temporary line has
 * one, and it always does; any other group's is left out of the write.
 */
function endFor(
  group: Group,
  endsOn: string | undefined,
  current?: string | null,
): { retired_on?: string } {
  if (group !== 'temporary') {
    if (endsOn !== undefined) {
      throw new ToolError('invalid_details', 'Only temporary lines have an ends_on.')
    }
    return {}
  }
  const retiredOn = endsOn === undefined ? current : retiredOnAfter(endsOn)
  if (!retiredOn) {
    throw new ToolError('invalid_details', 'A temporary line needs an ends_on.')
  }
  return { retired_on: retiredOn }
}

interface Links {
  goal_id: string | null
  destination_account_id: string | null
  allowance_member_id: string | null
}

/**
 * The goal, funding account, and allowance a line ends up with. A field left
 * undefined keeps `current`, except that a group which cannot carry one clears
 * it (Savings/Investments route through their goal, only Discretionary draws
 * from an allowance, and a drawn line is funded by the allowance). Fields the
 * group cannot carry are refused when given explicitly.
 */
async function resolveLinks(
  ctx: NestContext,
  group: Group,
  current: Links,
  input: {
    goal_id?: string | null | undefined
    destination_account_id?: string | null | undefined
    allowance_member?: string | null | undefined
  },
): Promise<Links> {
  let goal = input.goal_id === undefined ? current.goal_id : input.goal_id
  let destination =
    input.destination_account_id === undefined
      ? current.destination_account_id
      : input.destination_account_id
  let allowance: string | null
  if (input.allowance_member === undefined) {
    allowance = current.allowance_member_id
  } else if (input.allowance_member === null) {
    allowance = null
  } else {
    await requireAllowances(ctx)
    const member = await resolveMember(ctx, input.allowance_member)
    if (member.id !== ctx.memberId) {
      throw new ToolError('invalid_details', 'A line can be drawn only from your own allowance.')
    }
    allowance = member.id
  }

  if (input.goal_id && !linksGoal(group)) {
    throw new ToolError('invalid_details', 'Only savings and investments lines can fund a goal.')
  }
  if (input.destination_account_id && linksGoal(group)) {
    throw new ToolError(
      'invalid_details',
      'Savings and investments lines are funded through their goal, not an account.',
    )
  }
  if (input.allowance_member && group !== 'discretionary') {
    throw new ToolError(
      'invalid_details',
      'Only discretionary lines can be drawn from an allowance.',
    )
  }
  if (input.allowance_member && input.destination_account_id) {
    throw new ToolError(
      'invalid_details',
      'A line drawn from an allowance is funded by it, not by an account of its own.',
    )
  }

  if (!linksGoal(group)) goal = null
  else destination = null
  if (group !== 'discretionary') allowance = null
  if (allowance !== null) destination = null

  if (goal !== null && goal !== current.goal_id) {
    const found = await selectAll<{ id: string }>(ctx, 'savings_goal', { id: goal })
    if (found.length === 0) throw new ToolError('not_found', 'No savings goal matches that id.')
  }
  if (destination !== null && destination !== current.destination_account_id) {
    await requireAccount(ctx, destination)
  }
  return { goal_id: goal, destination_account_id: destination, allowance_member_id: allowance }
}

/**
 * Adds a manual budget line to the household, priced in AUD with `amount_cents`
 * or in another currency with `foreign_currency` and `foreign_amount_cents`,
 * which the database converts to `amount_cents` at the latest rate.
 */
export async function addBudgetLine(ctx: NestContext, input: z.infer<typeof addBudgetLineInput>) {
  const foreign = statedForeignPrice(input)
  if (foreign !== undefined && input.amount_cents !== undefined) throw BOTH_PRICES
  if (foreign === undefined && input.amount_cents === undefined) {
    throw new ToolError(
      'invalid_details',
      'Give amount_cents, or foreign_currency and foreign_amount_cents.',
    )
  }
  const intervalCount = intervalFor(input.frequency, input.interval_count)
  const managementUrl =
    input.management_url === undefined ? null : normaliseManagementUrl(input.management_url)
  const end = endFor(input.group, input.ends_on)
  const links = await resolveLinks(
    ctx,
    input.group,
    { goal_id: null, destination_account_id: null, allowance_member_id: null },
    input,
  )
  const { data, error } = await ctx.supabase
    .from('budget_line')
    .insert({
      household_id: ctx.householdId,
      name: input.name,
      line_group: input.group,
      ...(foreign === undefined ? { amount_cents: input.amount_cents } : foreign),
      frequency: input.frequency,
      interval_count: intervalCount,
      management_url: managementUrl,
      ...links,
      ...end,
      ...(input.starts_on !== undefined && { starts_on: input.starts_on }),
    })
    .select('id, starts_on, amount_cents')
    .single()
  if (error || !data) {
    throw writeError(error)
  }
  const created = data as { id: string; starts_on?: string; amount_cents?: number }
  return {
    id: created.id,
    starts_on: created.starts_on ?? input.starts_on ?? (await householdToday(ctx)),
    name: input.name,
    group: input.group,
    amount_cents: created.amount_cents ?? input.amount_cents ?? null,
    foreign_currency: foreign?.foreign_currency ?? null,
    foreign_amount_cents: foreign?.foreign_amount_cents ?? null,
    frequency: input.frequency,
    interval_count: intervalCount,
    management_url: managementUrl,
    ...links,
    ...(input.ends_on !== undefined && { ends_on: input.ends_on }),
  }
}

interface ExistingLine {
  id: string
  name: string
  line_group: (typeof BUDGET_GROUPS)[number]
  amount_cents: number
  foreign_currency?: string | null
  foreign_amount_cents?: number | null
  frequency: string
  interval_count: number | null
  management_url: string | null
  breakdown_id: string | null
  is_gift_line: boolean
  managed_by?: string | null
  goal_id: string | null
  destination_account_id: string | null
  allowance_member_id: string | null
  starts_on: string
  retired_on: string | null
}

/** The manual line `id`, or the failure for a missing, derived, or Up-managed one (`verb` names what was refused). */
async function manualLine(ctx: NestContext, id: string, verb: string): Promise<ExistingLine> {
  const { data, error } = await ctx.supabase
    .from('budget_line')
    .select('*')
    .eq('id', id)
    .maybeSingle()
  if (error) {
    throw fixedError('query_failed')
  }
  const line = data as ExistingLine | null
  if (!line) {
    throw new ToolError('not_found', 'No budget line matches that id.')
  }
  if (line.breakdown_id !== null || line.is_gift_line) {
    throw new ToolError(
      'derived_line',
      `This line is derived from a breakdown or gifts; ${verb} it there.`,
    )
  }
  if (line.managed_by === 'up') {
    throw LINE_MANAGED_IN_UP
  }
  return line
}

/**
 * `line`'s columns with `input`'s given fields over them, held to the rules of
 * the resulting group. A stated foreign price (both null: none) sets the line's
 * currency; `amount_cents` alone prices it in AUD; with neither, its price stays
 * as it is.
 */
async function mergedFields(
  ctx: NestContext,
  line: ExistingLine,
  input: z.infer<typeof updateBudgetLineInput>,
) {
  const frequency = input.frequency ?? line.frequency
  const intervalCount = intervalFor(
    frequency,
    input.frequency === undefined && input.interval_count === undefined
      ? line.interval_count
      : input.interval_count,
  )
  const managementUrl =
    input.management_url === undefined
      ? line.management_url
      : input.management_url === null
        ? null
        : normaliseManagementUrl(input.management_url)
  const stated = statedForeignPrice(input)
  if (stated?.foreign_currency && input.amount_cents !== undefined) throw BOTH_PRICES
  const foreign: ForeignPrice =
    stated ??
    (input.amount_cents === undefined
      ? {
          foreign_currency: line.foreign_currency ?? null,
          foreign_amount_cents: line.foreign_amount_cents ?? null,
        }
      : { foreign_currency: null, foreign_amount_cents: null })
  const group = input.group ?? line.line_group
  const links = await resolveLinks(
    ctx,
    group,
    {
      goal_id: line.goal_id,
      destination_account_id: line.destination_account_id,
      allowance_member_id: line.allowance_member_id,
    },
    input,
  )
  return {
    name: input.name ?? line.name,
    line_group: group,
    amount_cents: input.amount_cents ?? line.amount_cents,
    ...foreign,
    frequency,
    interval_count: intervalCount,
    management_url: managementUrl,
    ...links,
    ...endFor(group, input.ends_on, line.line_group === 'temporary' ? line.retired_on : null),
  }
}

/**
 * Edits a manual budget line, changing only the fields given. A line derived
 * from a breakdown or gifts takes its figures from its roll-up and is refused.
 * With `change_from`, the change applies from that day instead: the line
 * retires then and a replacement carrying its rules starts with the merged
 * fields, so spending before the day stays on the old line. A line priced in
 * another currency is written without `amount_cents`, which the database
 * converts from the foreign price; the result carries the converted figure.
 */
export async function updateBudgetLine(
  ctx: NestContext,
  input: z.infer<typeof updateBudgetLineInput>,
) {
  const line = await manualLine(ctx, input.id, 'edit')
  if (input.change_from !== undefined) {
    return changeBudgetLineFrom(ctx, line, { ...input, change_from: input.change_from })
  }

  const { amount_cents: amountCents, ...merged } = await mergedFields(ctx, line, input)
  const next = {
    ...merged,
    ...(merged.foreign_currency === null && { amount_cents: amountCents }),
    ...(input.starts_on !== undefined && { starts_on: input.starts_on }),
  }

  const { data, error } = await ctx.supabase
    .from('budget_line')
    .update(next)
    .eq('id', input.id)
    .eq('household_id', ctx.householdId)
    .select('id, amount_cents')
  if (error || !data || data.length === 0) {
    throw writeError(error)
  }
  const [written] = data as { amount_cents?: number }[]
  return { id: input.id, ...next, amount_cents: written?.amount_cents ?? amountCents }
}

/** Retires `line` from `change_from` and starts its replacement with the merged fields. */
async function changeBudgetLineFrom(
  ctx: NestContext,
  line: ExistingLine,
  input: z.infer<typeof updateBudgetLineInput> & { change_from: string },
) {
  if (input.starts_on !== undefined) {
    throw new ToolError(
      'invalid_details',
      "change_from sets the replacement's start; starts_on cannot be given with it.",
    )
  }
  const next = await mergedFields(ctx, line, input)
  const { data, error } = await ctx.supabase.rpc('change_budget_line_from', {
    p_budget_line_id: line.id,
    p_change_on: input.change_from,
    p_line_group: next.line_group,
    p_name: next.name,
    p_amount_cents: next.amount_cents,
    p_frequency: next.frequency,
    ...(next.interval_count !== null && { p_interval_count: next.interval_count }),
    p_details: {
      goal_id: next.goal_id,
      destination_account_id: next.destination_account_id,
      allowance_member_id: next.allowance_member_id,
      management_url: next.management_url,
      foreign_currency: next.foreign_currency,
      foreign_amount_cents: next.foreign_amount_cents,
      ...(next.retired_on !== undefined && { retired_on: next.retired_on }),
    },
  })
  if (error || typeof data !== 'string') {
    throw writeError(error)
  }
  const amountCents =
    next.foreign_currency === null ? next.amount_cents : await convertedAmount(ctx, data)
  return {
    id: data,
    replaces: line.id,
    starts_on: input.change_from,
    ...next,
    amount_cents: amountCents ?? next.amount_cents,
  }
}

/** The AUD figure the database holds for line `id`, or `null` when it cannot be read. */
async function convertedAmount(ctx: NestContext, id: string): Promise<number | null> {
  const { data } = await ctx.supabase
    .from('budget_line')
    .select('amount_cents')
    .eq('id', id)
    .maybeSingle()
  return (data as { amount_cents?: number } | null)?.amount_cents ?? null
}

/**
 * Deletes a manual budget line no spending has ever counted toward. A line with
 * counted spending is refused (`has_counted_spend`): retire it instead, so its
 * history stays. A line derived from a breakdown or gifts is owned by its
 * roll-up and is refused.
 */
export async function deleteBudgetLine(
  ctx: NestContext,
  input: z.infer<typeof deleteBudgetLineInput>,
) {
  await manualLine(ctx, input.id, 'remove')
  const { data, error } = await ctx.supabase
    .from('budget_line')
    .delete()
    .eq('id', input.id)
    .eq('household_id', ctx.householdId)
    .select('id')
  if (error) {
    const refusal = writeError(error)
    throw refusal.code === 'has_counted_spend' ? refusal : fixedError('delete_failed')
  }
  if (!data || data.length === 0) {
    throw new ToolError('not_found', 'No budget line matches that id.')
  }
  return { id: input.id }
}

/**
 * Stops budgeting for a manual line from `retire_on` (default today): it leaves
 * the plan from that day, its rules stop there, and the spending already
 * counted toward it stays. Retiring the household default needs
 * `new_default_line_id`, the default from that day.
 * `keepBudgetLine` undoes it until that day comes.
 */
export async function retireBudgetLine(
  ctx: NestContext,
  input: z.infer<typeof retireBudgetLineInput>,
) {
  await manualLine(ctx, input.id, 'remove')
  const retiredOn = input.retire_on ?? (await householdToday(ctx))
  const { error } = await ctx.supabase.rpc('retire_budget_line', {
    p_budget_line_id: input.id,
    p_retire_on: retiredOn,
    ...(input.new_default_line_id !== undefined && {
      p_new_default_budget_line_id: input.new_default_line_id,
    }),
  })
  if (error) {
    throw writeError(error)
  }
  return { id: input.id, retired_on: retiredOn }
}

/** Cancels the change, or clears the end, still to come of a manual line, so it and its rules carry on. */
export async function keepBudgetLine(ctx: NestContext, input: z.infer<typeof keepBudgetLineInput>) {
  await manualLine(ctx, input.id, 'change')
  const { error } = await ctx.supabase.rpc('keep_budget_line', { p_budget_line_id: input.id })
  if (error) {
    throw writeError(error)
  }
  return { id: input.id, retired_on: null }
}
