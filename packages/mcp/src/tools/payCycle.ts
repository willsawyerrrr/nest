import { z } from 'zod'
import {
  MS_PER_DAY,
  payCycleOffer,
  payCyclePeriod,
  type PayCadenceInflow,
  type PayCycle,
  type PayCycleInflow,
  type PlanPeriod,
} from '@nest/plan'
import { householdToday, selectAll, type NestContext } from '../context.ts'
import { fixedError, ToolError } from '../errors.ts'
import { isoDateSchema } from './write.ts'

export const PAY_CADENCES = [
  'weekly',
  'fortnightly',
  'monthly',
] as const satisfies readonly PlanPeriod[]

export const setPayCycleInput = z.object({
  cadence: z.enum(PAY_CADENCES),
  payday: isoDateSchema.nullable().optional(),
  from: isoDateSchema.optional(),
})

/** The household's pay cycle history, earliest first. */
async function payCycles(ctx: NestContext): Promise<PayCycle[]> {
  const rows = await selectAll<PayCycle>(ctx, 'household_pay_cycle', {
    household_id: ctx.householdId,
  })
  return rows.sort((a, b) => a.valid_from.localeCompare(b.valid_from))
}

const inForce = (cycles: readonly PayCycle[], today: string) =>
  cycles.filter((cycle) => cycle.valid_from <= today).at(-1)

const pending = (cycles: readonly PayCycle[], today: string) =>
  cycles.find((cycle) => cycle.valid_from > today)

/** The cadence of the pay cycle the household is on today. */
export async function payCadence(ctx: NestContext): Promise<PlanPeriod> {
  const [cycles, today] = await Promise.all([payCycles(ctx), householdToday(ctx)])
  return payCyclePeriod(cycles, [], today).cadence
}

/**
 * The household's pay cycle on local day `today`: its cadence, the payday it
 * steps from where one is stored, the payday-to-payday period holding today, and
 * any change still to come.
 */
export async function describePayCycle(ctx: NestContext, today: string) {
  const [cycles, inflows] = await Promise.all([
    payCycles(ctx),
    selectAll<PayCycleInflow>(ctx, 'inflows'),
  ])
  const period = payCyclePeriod(cycles, inflows, today)
  const next = pending(cycles, today)
  return {
    cadence: period.cadence,
    payday: inForce(cycles, today)?.payday_anchor ?? null,
    current_period: { from: period.periodStart, to: period.periodEnd },
    pending: next
      ? { from: next.valid_from, cadence: next.cadence, payday: next.payday_anchor }
      : null,
  }
}

/**
 * Moves the household to a pay cycle from `from` on: by default the payday given
 * when it is still to come, else today. An omitted `payday` keeps the stored one
 * where the cadence is already in force, so setting the cycle in force only
 * cancels a pending change.
 */
export async function setPayCycle(ctx: NestContext, input: z.infer<typeof setPayCycleInput>) {
  const [cycles, today] = await Promise.all([payCycles(ctx), householdToday(ctx)])
  const current = inForce(cycles, today)
  const payday =
    input.payday === undefined
      ? current?.cadence === input.cadence
        ? current.payday_anchor
        : null
      : input.payday
  const from = input.from ?? (input.payday && input.payday > today ? input.payday : null)
  const { error } = await ctx.supabase.rpc('set_household_pay_cycle', {
    p_cadence: input.cadence,
    p_payday_anchor: payday,
    p_from: from,
  })
  if (error) {
    if (error.message === 'pay_cycle_from_past') {
      throw new ToolError('pay_cycle_from_past', 'A pay cycle can only change from today on.')
    }
    if (error.message === 'pay_cycle_cadence_invalid') {
      throw new ToolError(
        'pay_cycle_cadence_invalid',
        'A pay cycle is weekly, fortnightly, or monthly.',
      )
    }
    throw fixedError('save_failed')
  }
  return { pay_cycle: await describePayCycle(ctx, today) }
}

/** An inflow as far as offering its pay cycle needs it. */
interface OfferInflow extends PayCadenceInflow {
  readonly starts_on: string | null
  readonly ends_on: string | null
  readonly pay_anchor_date: string | null
}

/**
 * The first payday from the inflow's start: its confirmed payday, stepped on to
 * the start when that is later. With none confirmed, a start day from today on.
 */
function firstPayday(inflow: OfferInflow, cadence: PlanPeriod, today: string): string | null {
  const { pay_anchor_date: anchor, starts_on: startsOn } = inflow
  if (anchor === null) return startsOn !== null && startsOn >= today ? startsOn : null
  if (startsOn === null || startsOn <= anchor) return anchor
  const dayBefore = new Date(Date.parse(startsOn) - MS_PER_DAY).toISOString().slice(0, 10)
  const cycle = { valid_from: anchor, cadence, payday_anchor: anchor }
  return payCyclePeriod([cycle], [], dayBefore, 1).periodStart
}

/**
 * The pay cycle switch to offer for `inflow`, saved over `previous` (null for a
 * new one), against the cycle the household is on or due to change to. Null where
 * the pay cadence matches or is unchanged, for anything but a recurring salary or
 * wage, and for one that has already ended. Offering changes nothing.
 */
export async function offerPayCycle(
  ctx: NestContext,
  inflow: OfferInflow,
  previous: OfferInflow | null,
) {
  if ((inflow.type !== 'salary' && inflow.type !== 'wage') || inflow.paid_on !== null) return null
  const [cycles, today] = await Promise.all([payCycles(ctx), householdToday(ctx)])
  if (inflow.ends_on !== null && inflow.ends_on < today) return null
  const current = pending(cycles, today)?.cadence ?? payCyclePeriod(cycles, [], today).cadence
  const cadence = payCycleOffer(inflow, current)
  if (cadence === null) return null
  if (previous !== null && payCycleOffer(previous, current) === cadence) return null
  return {
    cadence,
    current_cadence: current,
    payday: firstPayday(inflow, cadence, today),
  }
}
