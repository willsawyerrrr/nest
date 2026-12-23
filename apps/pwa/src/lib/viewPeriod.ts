import type { PlanPeriod } from '@nest/plan'

/** How a period reads in the plan's copy. */
interface PeriodCopy {
  /** `Week`, as the switch offers it. */
  label: string
  /** `Weekly`, leading a heading. */
  title: string
  /** `weekly`, within a sentence. */
  adjective: string
  /** `week`, as in "$10.00 a week". */
  noun: string
  /** `/ wk`, after a figure. */
  suffix: string
  /** How many of the period make a year. */
  perYear: number
}

export const PERIOD_COPY: Record<PlanPeriod, PeriodCopy> = {
  weekly: {
    label: 'Week',
    title: 'Weekly',
    adjective: 'weekly',
    noun: 'week',
    suffix: '/ wk',
    perYear: 52,
  },
  fortnightly: {
    label: 'Fortnight',
    title: 'Fortnightly',
    adjective: 'fortnightly',
    noun: 'fortnight',
    suffix: '/ fn',
    perYear: 26,
  },
  monthly: {
    label: 'Month',
    title: 'Monthly',
    adjective: 'monthly',
    noun: 'month',
    suffix: '/ mo',
    perYear: 12,
  },
}

/**
 * The span Spending reconciles: the household's pay cycle, payday to payday, or a
 * calendar month, first day to last.
 */
export type SpendingRange = 'pay-cycle' | 'calendar-month'

export const RANGE_LABEL: Record<SpendingRange, string> = {
  'pay-cycle': 'Pay cycle',
  'calendar-month': 'Calendar month',
}

/**
 * One span of `range`, on a pay cycle of `cadence`: `week`, `fortnight`, `pay month`
 * or `calendar month`.
 */
export function rangeNoun(range: SpendingRange, cadence: PlanPeriod): string {
  if (range === 'calendar-month') return 'calendar month'
  return cadence === 'monthly' ? 'pay month' : PERIOD_COPY[cadence].noun
}

/** How long an absence returns the member to the pay cycle. */
export const AWAY_LIMIT_MS = 30 * 60_000

/**
 * The period this member views the plan by and the range they view Spending over.
 * Both live in memory only, starting on the household's pay cycle.
 */
export class ViewPeriodStore {
  private chosen: PlanPeriod | null = null
  private range: SpendingRange = 'pay-cycle'
  private lastPresent: number | null = null
  private readonly listeners = new Set<() => void>()

  private payCycle: () => PlanPeriod = () => 'fortnightly'

  /** The period the plan's figures show in: the member's choice, else the pay cycle. */
  readonly period = (): PlanPeriod => this.chosen ?? this.payCycle()

  readonly spendingRange = (): SpendingRange => this.range

  /**
   * Starts the period on the household's pay cycle, which `payCycle` reads each time
   * it is needed. Returns a function that goes back to fortnightly.
   */
  follow(payCycle: () => PlanPeriod): () => void {
    this.payCycle = payCycle
    this.notify()
    return () => {
      this.payCycle = () => 'fortnightly'
      this.notify()
    }
  }

  readonly setPeriod = (period: PlanPeriod): void => {
    this.chosen = period
    this.notify()
  }

  readonly setSpendingRange = (range: SpendingRange): void => {
    this.range = range
    this.notify()
  }

  /** Returns both choices to the pay cycle. */
  readonly reset = (): void => {
    this.chosen = null
    this.range = 'pay-cycle'
    this.notify()
  }

  /** Notes that the member is here at `at`, resetting when they were last here `AWAY_LIMIT_MS` or longer ago. */
  present(at: number): void {
    const away = this.lastPresent === null ? 0 : at - this.lastPresent
    this.lastPresent = at
    if (away >= AWAY_LIMIT_MS) this.reset()
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private notify(): void {
    this.listeners.forEach((listener) => listener())
  }
}

export const viewPeriod = new ViewPeriodStore()

/** How often a visible page notes that the member is here. */
const HEARTBEAT_MS = 60_000

/**
 * Tells `store` when the member is here: on hiding, showing or focusing the page
 * (a back-forward cache restore included), and every minute while it is visible,
 * so a gap left by a sleeping computer counts as time away. Returns a function
 * that stops.
 */
export function trackPresence(
  store: ViewPeriodStore = viewPeriod,
  now: () => number = Date.now,
): () => void {
  const note = () => store.present(now())
  const beat = () => {
    if (document.visibilityState === 'visible') note()
  }
  note()
  document.addEventListener('visibilitychange', note)
  window.addEventListener('pageshow', note)
  window.addEventListener('focus', note)
  const heartbeat = setInterval(beat, HEARTBEAT_MS)
  return () => {
    document.removeEventListener('visibilitychange', note)
    window.removeEventListener('pageshow', note)
    window.removeEventListener('focus', note)
    clearInterval(heartbeat)
  }
}
