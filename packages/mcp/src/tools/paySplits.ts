import { z } from 'zod'
import type { PlanPeriod } from '@nest/plan'
import { selectAll, type NestContext } from '../context.ts'
import { fixedError, ToolError } from '../errors.ts'
import { PAY_CADENCES, payCadence } from './payCycle.ts'
import { requireAccount } from './shared.ts'
import { centsSchema } from './write.ts'

export const confirmPaySplitInput = z.object({
  account_id: z.uuid(),
  fortnightly_cents: centsSchema.optional(),
  cents: centsSchema.optional(),
  cadence: z.enum(PAY_CADENCES).optional(),
})

export const clearPaySplitInput = z.object({ account_id: z.uuid() })

interface SplitRow {
  account_id: string
  confirmed_fortnightly_cents: number
  confirmed_cadence: PlanPeriod
  /** Null for a fortnightly confirmation, whose amount is the fortnightly one. */
  confirmed_cents: number | null
  confirmed_at: string
}

interface AccountRow {
  id: string
  name: string
}

const shapeSplit = (split: SplitRow) => ({
  confirmed_fortnightly_cents: split.confirmed_fortnightly_cents,
  confirmed_cents: split.confirmed_cents ?? split.confirmed_fortnightly_cents,
  confirmed_cadence: split.confirmed_cadence,
  confirmed_at: split.confirmed_at,
})

/**
 * The household's pay account, the cadence of its pay cycle, and the split
 * confirmed as set in Up for each account, with the cadence it was confirmed for.
 */
export async function listPaySplits(ctx: NestContext) {
  const [splits, accounts, households, cadence] = await Promise.all([
    selectAll<SplitRow>(ctx, 'pay_split'),
    selectAll<AccountRow>(ctx, 'account_directory'),
    selectAll<{ pay_account_id: string | null }>(ctx, 'households', { id: ctx.householdId }),
    payCadence(ctx),
  ])
  const nameById = new Map(accounts.map((account) => [account.id, account.name]))
  const payAccountId = households[0]?.pay_account_id ?? null
  return {
    pay_account_id: payAccountId,
    pay_account: payAccountId === null ? null : (nameById.get(payAccountId) ?? null),
    pay_cadence: cadence,
    splits: splits
      .map((split) => ({
        account_id: split.account_id,
        account: nameById.get(split.account_id) ?? null,
        ...shapeSplit(split),
      }))
      .sort((a, b) => (a.account ?? '').localeCompare(b.account ?? '')),
  }
}

/**
 * Records the split the household has set in Up for an account, replacing any
 * earlier one: either `cents` for a pay `cadence`, or `fortnightly_cents`.
 */
export async function confirmPaySplit(
  ctx: NestContext,
  input: z.infer<typeof confirmPaySplitInput>,
) {
  const { fortnightly_cents: fortnightly, cents, cadence } = input
  if (
    fortnightly === undefined
      ? cents === undefined || cadence === undefined
      : cents !== undefined || cadence !== undefined
  ) {
    throw new ToolError(
      'invalid_details',
      'Give either cents with its cadence, or fortnightly_cents alone.',
    )
  }
  await requireAccount(ctx, input.account_id)
  if (fortnightly === undefined) {
    const { error } = await ctx.supabase.rpc('confirm_pay_split', {
      p_account_id: input.account_id,
      p_cents: cents,
      p_cadence: cadence,
    })
    if (error) throw fixedError('save_failed')
    const [saved] = await selectAll<SplitRow>(ctx, 'pay_split', { account_id: input.account_id })
    if (!saved) throw fixedError('save_failed')
    return { account_id: input.account_id, ...shapeSplit(saved) }
  }
  const confirmedAt = ctx.now().toISOString()
  const { error } = await ctx.supabase.from('pay_split').upsert(
    {
      household_id: ctx.householdId,
      account_id: input.account_id,
      confirmed_fortnightly_cents: fortnightly,
      confirmed_at: confirmedAt,
    },
    { onConflict: 'household_id,account_id' },
  )
  if (error) {
    throw fixedError('save_failed')
  }
  return {
    account_id: input.account_id,
    ...shapeSplit({
      account_id: input.account_id,
      confirmed_fortnightly_cents: fortnightly,
      confirmed_cadence: 'fortnightly',
      confirmed_cents: null,
      confirmed_at: confirmedAt,
    }),
  }
}

/** Clears an account's confirmed split, so the recommendation reads as unconfirmed again. */
export async function clearPaySplit(ctx: NestContext, input: z.infer<typeof clearPaySplitInput>) {
  const { data, error } = await ctx.supabase
    .from('pay_split')
    .delete()
    .eq('account_id', input.account_id)
    .eq('household_id', ctx.householdId)
    .select('account_id')
  if (error) {
    throw fixedError('delete_failed')
  }
  if (!data || data.length === 0) {
    throw new ToolError('not_found', 'No confirmed split matches that account.')
  }
  return { account_id: input.account_id }
}
