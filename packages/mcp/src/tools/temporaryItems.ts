import { z } from 'zod'
import { amountsOf, lastActiveDay, retiredOnAfter, type Frequency } from '@nest/plan'
import { selectAll, type NestContext } from '../context.ts'
import { LINE_MANAGED_IN_UP, ToolError, writeError } from '../errors.ts'
import { deleteBudgetLine } from './budgetLines.ts'
import { shapeAmounts } from './shared.ts'
import { centsSchema, isoDateSchema } from './write.ts'

export const addTemporaryItemInput = z.object({
  name: z.string().trim().min(1),
  contribution_cents: centsSchema,
  target_date: isoDateSchema,
})

export const updateTemporaryItemInput = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1).optional(),
  contribution_cents: centsSchema.optional(),
  target_date: isoDateSchema.optional(),
})

export const deleteTemporaryItemInput = z.object({ id: z.uuid() })

/** The `budget_line` columns a Temporary line is listed from. */
interface TemporaryLine {
  id: string
  name: string
  amount_cents: number
  frequency: Frequency
  interval_count: number | null
  retired_on: string
  managed_by?: string | null
}

/** The household's Temporary budget lines, ended ones included, by last active day. */
export async function listTemporaryItems(ctx: NestContext) {
  const rows = await selectAll<TemporaryLine>(ctx, 'budget_line', { line_group: 'temporary' })
  const items = rows
    .map((row) => ({
      ...temporaryItem(row),
      ...perPeriod(row),
      managed_in_up: row.managed_by === 'up',
    }))
    .sort((a, b) => a.target_date.localeCompare(b.target_date) || a.name.localeCompare(b.name))
  return { items }
}

function perPeriod(row: TemporaryLine) {
  const { weekly_cents, fortnightly_cents, monthly_cents } = shapeAmounts(
    amountsOf(row.amount_cents, row.frequency, row.interval_count ?? undefined),
  )
  return { weekly_cents, fortnightly_cents, monthly_cents }
}

/** A Temporary line as the tools report it: its cost per fortnight and last active day. */
function temporaryItem(row: TemporaryLine) {
  return {
    id: row.id,
    name: row.name,
    contribution_cents: perPeriod(row).fortnightly_cents,
    target_date: lastActiveDay(row.retired_on),
  }
}

/** Adds a fortnightly Temporary line of `contribution_cents` from today through `target_date`. */
export async function addTemporaryItem(
  ctx: NestContext,
  input: z.infer<typeof addTemporaryItemInput>,
) {
  const { data, error } = await ctx.supabase
    .from('budget_line')
    .insert({
      household_id: ctx.householdId,
      line_group: 'temporary',
      name: input.name,
      amount_cents: input.contribution_cents,
      frequency: 'fortnightly',
      retired_on: retiredOnAfter(input.target_date),
    })
    .select('id')
    .single()
  if (error || !data) {
    throw writeError(error)
  }
  return { id: (data as { id: string }).id, ...input }
}

/** The Temporary line `id`. */
async function temporaryLine(ctx: NestContext, id: string): Promise<TemporaryLine> {
  const [line] = await selectAll<TemporaryLine>(ctx, 'budget_line', { id, line_group: 'temporary' })
  if (!line) {
    throw new ToolError('not_found', 'No temporary item matches that id.')
  }
  return line
}

/** Edits a Temporary line, changing only the fields given; a contribution makes it fortnightly. */
export async function updateTemporaryItem(
  ctx: NestContext,
  input: z.infer<typeof updateTemporaryItemInput>,
) {
  const line = await temporaryLine(ctx, input.id)
  if (line.managed_by === 'up') throw LINE_MANAGED_IN_UP
  const patch = {
    ...(input.name !== undefined && { name: input.name }),
    ...(input.contribution_cents !== undefined && {
      amount_cents: input.contribution_cents,
      frequency: 'fortnightly' as const,
      interval_count: null,
      foreign_currency: null,
      foreign_amount_cents: null,
    }),
    ...(input.target_date !== undefined && { retired_on: retiredOnAfter(input.target_date) }),
  }
  if (Object.keys(patch).length > 0) {
    const { data, error } = await ctx.supabase
      .from('budget_line')
      .update(patch)
      .eq('id', input.id)
      .eq('household_id', ctx.householdId)
      .select('id')
    if (error || !data || data.length === 0) {
      throw writeError(error)
    }
  }
  return temporaryItem({ ...line, ...patch })
}

/** Deletes a Temporary line no spending has counted toward. */
export async function deleteTemporaryItem(
  ctx: NestContext,
  input: z.infer<typeof deleteTemporaryItemInput>,
) {
  await temporaryLine(ctx, input.id)
  return deleteBudgetLine(ctx, input)
}
