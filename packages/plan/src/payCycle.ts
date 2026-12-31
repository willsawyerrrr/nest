/**
 * The household's payday-to-payday periods, over a pay cycle that changes on
 * dated days, and whether a new salary or wage calls for changing it.
 */

import type { PlanPeriod } from './amounts.ts'
import { MS_PER_DAY } from './constants.ts'
import type { Frequency } from './index.ts'
import { addMonths, isoDateMs, type PayPeriod } from './payPeriod.ts'

/**
 * The pay cycle's anchor where the household has confirmed no payday: the epoch
 * the calendar feed steps an unanchored cadence from.
 */
export const PAY_CYCLE_EPOCH = '2020-07-01'

/** The inflow fields that place the household's pay cycle. */
export interface PayCycleInflow {
  readonly type: string
  readonly paid_on?: string | null
  readonly pay_anchor_date?: string | null
}

/** The confirmed paydays of the household's recurring salaries and wages, earliest first. */
function confirmedPaydays(inflows: readonly PayCycleInflow[]): string[] {
  return inflows
    .filter(
      (inflow) =>
        (inflow.type === 'salary' || inflow.type === 'wage') &&
        inflow.paid_on == null &&
        inflow.pay_anchor_date != null,
    )
    .map((inflow) => inflow.pay_anchor_date as string)
    .sort()
}

/**
 * The date a pay cycle with no payday of its own steps from: the earliest
 * confirmed payday (`pay_anchor_date`) among the household's recurring salary
 * and wage inflows, so a period opens on a payday; {@link PAY_CYCLE_EPOCH} where
 * none is confirmed. A field left out reads as null.
 */
export function payCycleAnchor(inflows: readonly PayCycleInflow[]): string {
  return confirmedPaydays(inflows)[0] ?? PAY_CYCLE_EPOCH
}

/** One row of the household's pay cycle history, in force from `valid_from` until the next. */
export interface PayCycle {
  readonly valid_from: string
  readonly cadence: PlanPeriod
  /**
   * A payday the periods step from, both ways. Null takes
   * {@link payCycleAnchor}'s: the earliest payday the inflows confirm, else its
   * epoch, which puts an unanchored monthly cycle on the 1st.
   */
  readonly payday_anchor: string | null
}

/** One payday-to-payday period, both ends inclusive. */
export interface PayCyclePeriod extends PayPeriod {
  /** The cadence in force over the period. */
  readonly cadence: PlanPeriod
  /**
   * The whole turn of the cycle the period belongs to. The two differ only
   * where a change of cycle cuts the period short.
   */
  readonly turn: PayPeriod
}

/** The days a cycle is in force over, both ends inclusive. */
interface Reign {
  readonly cadence: PlanPeriod
  readonly anchorMs: number
  readonly fromMs: number
  readonly throughMs: number
}

function isoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

function monthIndex(ms: number): number {
  const date = new Date(ms)
  return date.getUTCFullYear() * 12 + date.getUTCMonth()
}

/** The first and last day of the turn of the cycle holding `dayMs`. */
function turnHolding({ cadence, anchorMs }: Reign, dayMs: number): [number, number] {
  if (cadence === 'monthly') {
    // Every payday is measured from the anchor itself, so one on the 31st
    // returns to it after a shorter month.
    const months = monthIndex(dayMs) - monthIndex(anchorMs)
    const turn = addMonths(anchorMs, months) <= dayMs ? months : months - 1
    return [addMonths(anchorMs, turn), addMonths(anchorMs, turn + 1) - MS_PER_DAY]
  }
  const lengthMs = (cadence === 'weekly' ? 7 : 14) * MS_PER_DAY
  const startMs = anchorMs + Math.floor((dayMs - anchorMs) / lengthMs) * lengthMs
  return [startMs, startMs + lengthMs - MS_PER_DAY]
}

/** The history as consecutive reigns, the first open backwards and the last forwards. */
function reigns(cycles: readonly PayCycle[], inflows: readonly PayCycleInflow[]): Reign[] {
  const history = [...cycles].sort((a, b) => (a.valid_from < b.valid_from ? -1 : 1))
  if (history.length === 0) {
    history.push({ valid_from: '', cadence: 'fortnightly', payday_anchor: null })
  }
  return history.map((cycle, index) => {
    const next = history[index + 1]
    return {
      cadence: cycle.cadence,
      anchorMs: isoDateMs(cycle.payday_anchor ?? payCycleAnchor(inflows)),
      fromMs: index === 0 ? -Infinity : isoDateMs(cycle.valid_from),
      throughMs: next === undefined ? Infinity : isoDateMs(next.valid_from) - MS_PER_DAY,
    }
  })
}

/**
 * The payday-to-payday period holding `today`, moved `offset` whole periods
 * (negative is earlier), over the household's dated pay cycles.
 *
 * Weekly and fortnightly cycles step in days. A monthly one pays on its anchor's
 * day of the month, or the month's last day where it has no such day. A change
 * of cycle ends the outgoing cycle's period the day before and opens the
 * incoming one's that day, so every day falls in exactly one period. The
 * earliest cycle also covers every day before it; with no cycles at all the
 * household is on fortnightly.
 */
export function payCyclePeriod(
  cycles: readonly PayCycle[],
  inflows: readonly PayCycleInflow[],
  today: string,
  offset = 0,
): PayCyclePeriod {
  const history = reigns(cycles, inflows)
  const spanOf = (dayMs: number) => {
    const reign = history.find(({ throughMs }) => dayMs <= throughMs)!
    const [turnStartMs, turnEndMs] = turnHolding(reign, dayMs)
    return {
      cadence: reign.cadence,
      turnStartMs,
      turnEndMs,
      startMs: Math.max(turnStartMs, reign.fromMs),
      endMs: Math.min(turnEndMs, reign.throughMs),
    }
  }
  let span = spanOf(isoDateMs(today))
  for (let step = 0; step < Math.abs(offset); step += 1) {
    span = spanOf(offset < 0 ? span.startMs - MS_PER_DAY : span.endMs + MS_PER_DAY)
  }
  return {
    periodStart: isoDate(span.startMs),
    periodEnd: isoDate(span.endMs),
    cadence: span.cadence,
    turn: { periodStart: isoDate(span.turnStartMs), periodEnd: isoDate(span.turnEndMs) },
  }
}

/** The next pay the household can still set its pay splits for. */
export interface NextPay {
  /** The day whose plan the pay funds: its payday, or today where none is confirmed. */
  readonly day: string
  /** The cadence in force on `day`. */
  readonly cadence: PlanPeriod
  /** The payday, or null while neither the cycle nor a salary or wage confirms one. */
  readonly payday: string | null
}

/**
 * The household's next pay from `today`, a payday being its own next pay until
 * the day is over. With no payday confirmed there is no telling when pay lands,
 * so `day` is today.
 */
export function nextPay(
  cycles: readonly PayCycle[],
  inflows: readonly PayCycleInflow[],
  today: string,
): NextPay {
  const current = payCyclePeriod(cycles, inflows, today)
  const history = [...cycles].sort((a, b) => (a.valid_from < b.valid_from ? -1 : 1))
  const inForce = history.findLast((cycle) => cycle.valid_from <= today) ?? history[0]
  if (inForce?.payday_anchor == null && confirmedPaydays(inflows).length === 0) {
    return { day: today, cadence: current.cadence, payday: null }
  }
  const { cadence, periodStart } =
    current.turn.periodStart === today
      ? { ...current, periodStart: today }
      : payCyclePeriod(cycles, inflows, today, 1)
  return { day: periodStart, cadence, payday: periodStart }
}

/** The inflow fields that say how often its money arrives. */
export interface PayCadenceInflow {
  readonly type: string
  readonly paid_on: string | null
  readonly schedule: Frequency | null
  readonly interval_count: number | null
  readonly pay_schedule: Frequency | null
  readonly pay_interval_count: number | null
}

/** The pay cycle a cadence amounts to, or null for one no cycle matches. */
function cycleCadence(frequency: Frequency | null, interval: number | null): PlanPeriod | null {
  switch (frequency) {
    case 'weekly':
    case 'fortnightly':
    case 'monthly':
      return frequency
    case 'every_n_weeks':
      return interval === 1 ? 'weekly' : interval === 2 ? 'fortnightly' : null
    case 'every_n_months':
      return interval === 1 ? 'monthly' : null
    default:
      return null
  }
}

/**
 * The pay cycle to offer a household on `cadence` for `inflow`: the one its pay
 * arrives on, where that differs. Null where they match, for anything but a
 * recurring salary or wage, and for pay arriving on a cadence no cycle matches,
 * such as an annual amount stating no pay cadence.
 */
export function payCycleOffer(inflow: PayCadenceInflow, cadence: PlanPeriod): PlanPeriod | null {
  if ((inflow.type !== 'salary' && inflow.type !== 'wage') || inflow.paid_on != null) {
    return null
  }
  const paid =
    inflow.pay_schedule == null
      ? cycleCadence(inflow.schedule, inflow.interval_count)
      : cycleCadence(inflow.pay_schedule, inflow.pay_interval_count)
  return paid === cadence ? null : paid
}
