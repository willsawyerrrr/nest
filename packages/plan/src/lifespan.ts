/**
 * Budget item lifespans. An item is active on the local days
 * `[startsOn, retiredOn)`: its start date is its first day, its retirement date
 * (exclusive) the first day it no longer applies. Dates are ISO `YYYY-MM-DD` in
 * the household's timezone, compared as strings.
 */

import { MS_PER_DAY } from './constants.ts'

/** An item's lifespan; either side open when null or absent. */
export interface Lifespan {
  /** The first local day the item applies. */
  readonly startsOn?: string | null
  /** The first local day the item no longer applies (exclusive). */
  readonly retiredOn?: string | null
}

/** Whether an item with `lifespan` is active on the local day `today`. */
export function isBudgetLineActive(lifespan: Lifespan, today: string): boolean {
  return (
    (lifespan.startsOn == null || lifespan.startsOn <= today) &&
    (lifespan.retiredOn == null || today < lifespan.retiredOn)
  )
}

/** Whether an item has retired by the local day `today`. */
export function isBudgetLineRetired(lifespan: Lifespan, today: string): boolean {
  return lifespan.retiredOn != null && lifespan.retiredOn <= today
}

const shiftDay = (day: string, days: number): string =>
  new Date(Date.parse(day) + days * MS_PER_DAY).toISOString().slice(0, 10)

/** The last local day an item retiring on `retiredOn` applies. */
export function lastActiveDay(retiredOn: string): string {
  return shiftDay(retiredOn, -1)
}

/** The retirement date of an item whose last active day is `lastDay`. */
export function retiredOnAfter(lastDay: string): string {
  return shiftDay(lastDay, 1)
}

/** The local day (ISO `YYYY-MM-DD`) `now` falls on in `timeZone` (an IANA zone, e.g. `households.timezone`). */
export function localIsoDate(now: Date, timeZone: string): string {
  return now.toLocaleDateString('en-CA', { timeZone })
}
