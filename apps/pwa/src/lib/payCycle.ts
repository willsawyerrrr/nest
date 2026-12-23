import {
  payCycleOffer,
  payCyclePeriod,
  type PayCadenceInflow,
  type PayCycle,
  type PayCycleInflow,
  type PlanPeriod,
} from '@nest/plan'
import { formatIsoDate } from './dates'
import { addDays } from './spend'
import { PERIOD_COPY } from './viewPeriod'

/** `cycles`, earliest first. */
function inOrder(cycles: readonly PayCycle[]): PayCycle[] {
  return [...cycles].sort((a, b) => a.valid_from.localeCompare(b.valid_from))
}

/** The cycle in force on local day `day`; the earliest also covers every day before it. */
export function cycleOn(cycles: readonly PayCycle[], day: string): PayCycle | null {
  const history = inOrder(cycles)
  return history.findLast((cycle) => cycle.valid_from <= day) ?? history[0] ?? null
}

/** The change still to come after local day `day`. */
export function pendingCycle(cycles: readonly PayCycle[], day: string): PayCycle | null {
  return inOrder(cycles).find((cycle) => cycle.valid_from > day) ?? null
}

/** The cadence in force on local day `day`; fortnightly until the cycle is known. */
export function cadenceOn(cycles: readonly PayCycle[], day: string): PlanPeriod {
  return cycleOn(cycles, day)?.cadence ?? 'fortnightly'
}

/**
 * The first payday after `today`; null while neither the cycle nor a recurring
 * salary or wage says when the household is paid.
 */
export function nextPayday(
  cycles: readonly PayCycle[],
  inflows: readonly PayCycleInflow[],
  today: string,
): string | null {
  const known =
    cycleOn(cycles, today)?.payday_anchor != null ||
    inflows.some(
      (inflow) =>
        (inflow.type === 'salary' || inflow.type === 'wage') &&
        inflow.paid_on == null &&
        inflow.pay_anchor_date != null,
    )
  return known ? payCyclePeriod(cycles, inflows, today, 1).periodStart : null
}

/** The inflow fields a switch of pay cycle is offered from. */
export interface OfferInflow extends PayCadenceInflow {
  readonly name: string
  readonly starts_on: string | null
  readonly ends_on: string | null
  readonly pay_anchor_date: string | null
}

/** A saved inflow, and the one it replaced when it was edited. */
export interface InflowChange {
  inflow: OfferInflow
  previous?: OfferInflow | undefined
}

/** An offer to move the household to the cadence a salary or wage arrives on. */
export interface PayCycleSwitch {
  inflowName: string
  /** The cadence offered. */
  cadence: PlanPeriod
  /** The cadence the household is on, or is due to change to. */
  current: PlanPeriod
  /** The inflow's first payday, when it is known. */
  firstPayday: string | null
}

/** How often an inflow's pay arrives, every spelling of a cadence made one; null for a one-off. */
function payCadence(inflow: OfferInflow): string | null {
  if (inflow.paid_on != null) return null
  const [frequency, interval] =
    inflow.pay_schedule == null
      ? [inflow.schedule, inflow.interval_count]
      : [inflow.pay_schedule, inflow.pay_interval_count]
  switch (frequency) {
    case 'every_n_weeks':
      return interval === 1 ? 'weekly' : interval === 2 ? 'fortnightly' : `${interval} weeks`
    case 'every_n_months':
      return interval === 1 ? 'monthly' : `${interval} months`
    default:
      return frequency
  }
}

/**
 * The first payday from `inflow`'s start: its confirmed payday, stepped on to
 * the start when that is later. With none confirmed, a start day from today on.
 */
function firstPayday(inflow: OfferInflow, cadence: PlanPeriod, today: string): string | null {
  const { pay_anchor_date: anchor, starts_on: start } = inflow
  if (anchor === null) return start !== null && start >= today ? start : null
  if (start === null || start <= anchor) return anchor
  // The turn holding the day before the start ends the day before the first payday.
  const cycle = { cadence, payday_anchor: anchor, valid_from: anchor }
  return payCyclePeriod([cycle], [], addDays(start, -1), 1).periodStart
}

/**
 * The switch the first of `changes` to call for one does. A change calls for none
 * where its cadence is unedited or matches the household's coming cycle, for
 * anything but a recurring salary or wage, and for an inflow that has ended.
 */
export function switchFor(
  changes: readonly InflowChange[],
  cycles: readonly PayCycle[],
  today: string,
): PayCycleSwitch | null {
  const current = pendingCycle(cycles, today)?.cadence ?? cadenceOn(cycles, today)
  for (const { inflow, previous } of changes) {
    if (previous && payCadence(previous) === payCadence(inflow)) continue
    if (inflow.ends_on !== null && inflow.ends_on < today) continue
    const cadence = payCycleOffer(inflow, current)
    if (cadence) {
      return {
        inflowName: inflow.name,
        cadence,
        current,
        firstPayday: firstPayday(inflow, cadence, today),
      }
    }
  }
  return null
}

/** The pay cycle setting's and the switch offer's copy. */
export const PAY_CYCLE_COPY = {
  effects:
    'Sets the dates Spending runs over, the amounts on Pay splits and the period your plan opens on, for everyone in the household.',
  change: 'Change pay cycle',
  paydayDescription:
    'A day you are paid on. The new cycle starts then, or today if that day has passed.',
  saveError: 'Your pay cycle couldn’t be changed. Please try again.',
}

/** `Next payday 7 Jan 2027`. */
export function nextPaydayLabel(day: string | null): string {
  return day === null ? 'No payday set' : `Next payday ${formatIsoDate(day)}`
}

/** `Changes to monthly on 15 Jan 2027`; a change of payday alone says so. */
export function pendingLabel(change: PayCycle, current: PlanPeriod): string {
  const day = formatIsoDate(change.valid_from)
  return change.cadence === current
    ? `Payday changes on ${day}`
    : `Changes to ${PERIOD_COPY[change.cadence].adjective} on ${day}`
}

/** `Starts on 15 Jan 2027`, or `Starts today` for a payday not still to come. */
export function startsLabel(payday: string, today: string): string {
  return payday > today ? `Starts on ${formatIsoDate(payday)}` : 'Starts today'
}

export function offerCopy(offer: PayCycleSwitch) {
  const cadence = PERIOD_COPY[offer.cadence].adjective
  const current = PERIOD_COPY[offer.current].adjective
  return {
    title: `Switch to a ${cadence} pay cycle?`,
    message: `${offer.inflowName} is saved. It is paid ${cadence}, and your household’s pay cycle is ${current}. Switching changes the dates Spending runs over, the amounts on Pay splits and the period your plan opens on.`,
    accept: `Switch to ${cadence}`,
    decline: `Stay ${current}`,
  }
}
