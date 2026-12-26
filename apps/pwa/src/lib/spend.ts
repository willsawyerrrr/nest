import { amountIn, amountsOf, type Amounts, type PayPeriod, type PlanPeriod } from '@nest/plan'
import type { BudgetLine } from '../hooks/useBudgetLines'
import type { Enums } from './database.types'
import { formatIsoDate } from './dates'
import type { Frequency } from './domain'
import { isManagedInUp } from './managedInUp'
import { formatCents } from './money'
import { PERIOD_COPY, rangeNoun, type SpendingRange } from './viewPeriod'

/** The kind of place a transaction's spend counts toward. */
export type SpendTargetKind = Enums<'spend_target_kind'>

/** Why a transaction counts where it does. */
export type SpendResolutionReason = Enums<'spend_resolution_reason'>

/** Where spend counts: a budget item, a member's allowance, or Not budgeted. */
export type SpendTarget =
  { kind: 'budget_line'; id: string } | { kind: 'allowance'; id: string } | { kind: 'not_budgeted' }

/** A row naming a target by its kind and ids, as every spend read and write does. */
export interface SpendTargetColumns {
  target_kind: SpendTargetKind
  budget_line_id: string | null
  allowance_member_id: string | null
}

/** The target a row names; null when its id is missing. */
export function spendTarget(row: SpendTargetColumns): SpendTarget | null {
  switch (row.target_kind) {
    case 'budget_line':
      return row.budget_line_id ? { kind: 'budget_line', id: row.budget_line_id } : null
    case 'allowance':
      return row.allowance_member_id ? { kind: 'allowance', id: row.allowance_member_id } : null
    case 'not_budgeted':
      return { kind: 'not_budgeted' }
  }
}

/** A target as a stable string, for maps and equality. */
export function targetKey(target: SpendTarget): string {
  return target.kind === 'not_budgeted' ? target.kind : `${target.kind}:${target.id}`
}

/** Spend split into settled and pending. */
export interface SpendTotals {
  settledCents: number
  pendingCents: number
}

export const NO_SPEND: SpendTotals = { settledCents: 0, pendingCents: 0 }

export function totalCents(totals: SpendTotals): number {
  return totals.settledCents + totals.pendingCents
}

export function addSpend(a: SpendTotals, b: SpendTotals): SpendTotals {
  return {
    settledCents: a.settledCents + b.settledCents,
    pendingCents: a.pendingCents + b.pendingCents,
  }
}

/** One row of `actual_spend_by_target`: a target's spend of one status over a period. */
export interface TargetSpendRow extends SpendTargetColumns {
  status: Enums<'transaction_status'>
  spent_cents: number
}

/** A period's spend per target, keyed by {@link targetKey}. */
export type TargetSpend = ReadonlyMap<string, SpendTotals>

export function targetSpend(rows: readonly TargetSpendRow[]): TargetSpend {
  const totals = new Map<string, SpendTotals>()
  for (const row of rows) {
    const target = spendTarget(row)
    if (!target) continue
    const key = targetKey(target)
    const current = totals.get(key) ?? NO_SPEND
    totals.set(
      key,
      row.status === 'pending'
        ? { ...current, pendingCents: current.pendingCents + row.spent_cents }
        : { ...current, settledCents: current.settledCents + row.spent_cents },
    )
  }
  return totals
}

export function spendOf(spend: TargetSpend, target: SpendTarget): SpendTotals {
  return spend.get(targetKey(target)) ?? NO_SPEND
}

/**
 * The period an item's actual spend is compared over: the shortest of the
 * household's pay cycle, the calendar month, quarter and financial year holding
 * a whole turn of its cadence.
 */
export type SpendWindow = 'pay-cycle' | 'month' | 'quarter' | 'year'

/** The shortest pay cycle holding a whole turn of a cadence; null past a month. */
function shortestCycle(frequency: Frequency, turns: number): PlanPeriod | null {
  switch (frequency) {
    case 'weekly':
    case 'fortnightly':
    case 'monthly':
      return frequency
    case 'every_n_weeks':
      return turns === 1 ? 'weekly' : turns === 2 ? 'fortnightly' : turns <= 4 ? 'monthly' : null
    case 'every_n_months':
      return turns === 1 ? 'monthly' : null
    default:
      return null
  }
}

/** The window for a cadence in a household paid every `payCycle`. */
export function spendWindow(
  frequency: Frequency,
  interval: number | null,
  payCycle: PlanPeriod,
): SpendWindow {
  const turns = Math.max(1, interval ?? 1)
  const shortest = shortestCycle(frequency, turns)
  if (shortest) {
    return PERIOD_COPY[shortest].perYear >= PERIOD_COPY[payCycle].perYear ? 'pay-cycle' : 'month'
  }
  switch (frequency) {
    case 'quarterly':
      return 'quarter'
    case 'every_n_weeks':
      return turns <= 13 ? 'quarter' : 'year'
    case 'every_n_months':
      return turns <= 3 ? 'quarter' : 'year'
    default:
      return 'year'
  }
}

/** `window` over `range`: a pay cycle's items are compared over the month when Spending shows a calendar month. */
export function windowWithin(window: SpendWindow, range: SpendingRange): SpendWindow {
  return window === 'pay-cycle' && range === 'calendar-month' ? 'month' : window
}

/** What an item planned at `amounts` expects over its `window` of `periods`. */
export function plannedCents(
  window: SpendWindow,
  amounts: Amounts,
  periods: BudgetSpendPeriods,
): number {
  switch (window) {
    case 'pay-cycle':
      return ofTurn(periods, amountIn(amounts, periods.cadence))
    case 'month':
      return Math.round(amounts.annualCents / 12)
    case 'quarter':
      return Math.round(amounts.annualCents / 4)
    case 'year':
      return amounts.annualCents
  }
}

function parts(iso: string): [number, number, number] {
  return iso.split('-').map(Number) as [number, number, number]
}

function iso(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

const DAY_MS = 86_400_000

function dayMs(day: string): number {
  const [y, m, d] = parts(day)
  return Date.UTC(y, m - 1, d)
}

/** The last day of `month` in `year`. */
function lastDay(year: number, month: number): string {
  return iso(year, month, new Date(Date.UTC(year, month, 0)).getUTCDate())
}

/** `day` moved by `days`. */
export function addDays(day: string, days: number): string {
  return new Date(dayMs(day) + days * DAY_MS).toISOString().slice(0, 10)
}

/** How many days `from` through `through` span, both included. */
function daysBetween(from: string, through: string): number {
  return Math.round((dayMs(through) - dayMs(from)) / DAY_MS) + 1
}

/** The first day of the financial year holding local day `day`. */
export function financialYearStart(day: string): string {
  const [year, month] = parts(day)
  return iso(month >= 7 ? year : year - 1, 7, 1)
}

/**
 * The periods the Spending and Allowance screens read spend over for the
 * pay-cycle period or calendar month shown. The month, quarter and financial year are
 * the ones holding `reference`: the shown span's last day, or today within the
 * current one.
 */
export interface BudgetSpendPeriods {
  range: SpendingRange
  /** The pay-cycle period or calendar month being reconciled. */
  shown: PayPeriod
  /** The pay cycle's cadence over `shown`. */
  cadence: PlanPeriod
  /**
   * The whole turn of the pay cycle `shown` belongs to, longer than it where a
   * change of cycle cut it short.
   */
  turn: PayPeriod
  reference: string
  month: PayPeriod
  quarter: PayPeriod
  year: PayPeriod
  /** The financial year from its first day through `reference`. */
  yearToDate: PayPeriod
}

export function budgetSpendPeriods(
  range: SpendingRange,
  shown: PayPeriod,
  today: string,
  { cadence, turn }: Pick<BudgetSpendPeriods, 'cadence' | 'turn'> = {
    cadence: 'fortnightly',
    turn: shown,
  },
): BudgetSpendPeriods {
  const reference = shown.periodEnd < today ? shown.periodEnd : today
  const [y, m] = parts(reference)
  const firstMonth = Math.floor((m - 1) / 3) * 3 + 1
  const fyStart = financialYearStart(reference)
  const year = { periodStart: fyStart, periodEnd: iso(parts(fyStart)[0] + 1, 6, 30) }
  return {
    range,
    shown,
    cadence,
    turn,
    reference,
    month: { periodStart: iso(y, m, 1), periodEnd: lastDay(y, m) },
    quarter: { periodStart: iso(y, firstMonth, 1), periodEnd: lastDay(y, firstMonth + 2) },
    year,
    yearToDate: { periodStart: year.periodStart, periodEnd: reference },
  }
}

/** Whether a change of pay cycle cut the period shown short. */
export function isCut({ shown, turn }: BudgetSpendPeriods): boolean {
  return periodKey(shown) !== periodKey(turn)
}

/** The part of `cents`, planned over a whole turn, that the period shown covers. */
function ofTurn(periods: BudgetSpendPeriods, cents: number): number {
  if (!isCut(periods)) return cents
  const { shown, turn } = periods
  return Math.round(
    (cents * daysBetween(shown.periodStart, shown.periodEnd)) /
      daysBetween(turn.periodStart, turn.periodEnd),
  )
}

/** The calendar month `offset` months from the one holding local day `today`. */
export function calendarMonth(today: string, offset: number): PayPeriod {
  const [year, month] = parts(today)
  const first = new Date(Date.UTC(year, month - 1 + offset, 1))
  const [y, m] = [first.getUTCFullYear(), first.getUTCMonth() + 1]
  return { periodStart: iso(y, m, 1), periodEnd: lastDay(y, m) }
}

/** The period `window` covers in the range shown. */
function periodOf(periods: BudgetSpendPeriods, window: SpendWindow): PayPeriod {
  const within = windowWithin(window, periods.range)
  return within === 'pay-cycle' ? periods.shown : periods[within]
}

export function periodKey(period: PayPeriod): string {
  return `${period.periodStart}..${period.periodEnd}`
}

/** Every distinct period read, the one shown first. */
export function allPeriods(periods: BudgetSpendPeriods): PayPeriod[] {
  const all = [periods.shown, periods.month, periods.quarter, periods.year, periods.yearToDate]
  return all.filter(
    (period, index) => all.findIndex((other) => periodKey(other) === periodKey(period)) === index,
  )
}

/** The financial year's label: `FY2027`. */
export function yearLabel(periods: BudgetSpendPeriods): string {
  return `FY${periods.year.periodEnd.slice(0, 4)}`
}

/** The days a lifespan is in the plan within `period`: from its start to the day before it retired. */
function activeDays(
  period: PayPeriod,
  startsOn: string | null | undefined,
  retiredOn: string | null | undefined,
): number {
  const from = startsOn && startsOn > period.periodStart ? startsOn : period.periodStart
  const lastActive = retiredOn ? addDays(retiredOn, -1) : null
  const through = lastActive && lastActive < period.periodEnd ? lastActive : period.periodEnd
  return from > through ? 0 : daysBetween(from, through)
}

/**
 * What an item planned at `annualCents` should have accrued by `reference`:
 * its annual amount's share of the financial year's days it was active through
 * `reference`, from its start up to the day before it retired.
 */
export function accruedCents(
  periods: BudgetSpendPeriods,
  annualCents: number,
  startsOn: string | null,
  retiredOn: string | null,
): number {
  const total = daysBetween(periods.year.periodStart, periods.year.periodEnd)
  const run = activeDays(periods.yearToDate, startsOn, retiredOn)
  return Math.round((annualCents * run) / total)
}

/** Whether `line` is in the plan on any day of `period`. */
export function overlaps(line: Pick<BudgetLine, 'starts_on' | 'retired_on'>, period: PayPeriod) {
  return (
    line.starts_on <= period.periodEnd &&
    (line.retired_on == null || line.retired_on > period.periodStart)
  )
}

/** `cents` over `period`, scaled to the share of it `line` is in the plan. */
export function prorated(
  line: Pick<BudgetLine, 'starts_on' | 'retired_on'>,
  cents: number,
  period: PayPeriod,
): number {
  const total = daysBetween(period.periodStart, period.periodEnd)
  return Math.round((cents * activeDays(period, line.starts_on, line.retired_on)) / total)
}

/** What the bar's period is: this `noun`'s spend, or an earlier one's. */
export function spendHeading(noun: string, isCurrent: boolean): string {
  return `Spent ${isCurrent ? 'this' : 'that'} ${noun}`
}

/** What the bar says of a period shorter than a whole pay cycle. */
export const CUT_NOTE = 'Shorter than usual, from a change of pay cycle'

/** `12 Nov 2026 – 25 Nov 2026`. */
export function periodLabel(period: PayPeriod): string {
  return `${formatIsoDate(period.periodStart)} – ${formatIsoDate(period.periodEnd)}`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function monthLabel(day: string, withYear: boolean): string {
  const [year, month] = parts(day)
  const name = MONTHS[month - 1]!
  return withYear ? `${name} ${year}` : name
}

/** A window's name: `This fortnight`, `Nov 2026`, `Oct – Dec 2026`, `FY2027`. */
export function windowLabel(
  window: SpendWindow,
  periods: BudgetSpendPeriods,
  isCurrent: boolean,
): string {
  switch (window) {
    case 'pay-cycle':
      return `${isCurrent ? 'This' : 'That'} ${rangeNoun('pay-cycle', periods.cadence)}`
    case 'month':
      return monthLabel(periods.month.periodStart, true)
    case 'quarter':
      return `${monthLabel(periods.quarter.periodStart, false)} – ${monthLabel(periods.quarter.periodEnd, true)}`
    case 'year':
      return yearLabel(periods)
  }
}

/** ` (incl. $12.00 pending)`, or nothing with none pending. */
export function pendingSuffix(totals: SpendTotals): string {
  return totals.pendingCents === 0 ? '' : ` (incl. ${formatCents(totals.pendingCents)} pending)`
}

/** `$45.10 not budgeted`, with any pending part. */
export function notBudgetedLabel(totals: SpendTotals): string {
  return `${formatCents(totalCents(totals))} not budgeted${pendingSuffix(totals)}`
}

function remaining(cents: number, under: string): string {
  return cents < 0 ? `${formatCents(-cents)} over` : `${formatCents(cents)} ${under}`
}

/** A group's spend beside its planned subtotal. */
export interface GroupSpend {
  /** `$412.50 spent`, or `$412.50 of $560.44 spent` over a cut period, with any pending part. */
  spent: string
  /** `$87.50 left`, or `$12.00 over` once spend passes the plan. */
  remaining: string
  /** Planned less spent: positive while under the plan, negative once over. */
  leftCents: number
}

/** `partOfPlan` states the plan, for a period covering only part of the subtotal above. */
export function groupSpend(planned: number, spent: SpendTotals, partOfPlan: boolean): GroupSpend {
  const left = planned - totalCents(spent)
  const of = partOfPlan ? ` of ${formatCents(planned)}` : ''
  return {
    spent: `${formatCents(totalCents(spent))}${of} spent${pendingSuffix(spent)}`,
    remaining: remaining(left, 'left'),
    leftCents: left,
  }
}

/** An item's or allowance's spend over its own window, and over the year to date. */
export interface ItemSpend {
  /** `Nov 2026 · $120.00 of $150.00`, with any pending part. */
  period: string
  /** `$30.00 left` or `$12.00 over`. */
  remaining: string
  leftCents: number
  /** `FY2027 to date · $1,020.00 of $1,100.00`; null until the year to date has loaded. */
  toDate: string | null
  /** `$80.00 under` or `$20.00 over` what should have accrued. */
  toDateRemaining: string | null
  toDateLeftCents: number
}

export function itemSpend({
  window,
  spent,
  planned,
  year,
  toDate,
  accrued,
}: {
  window: string
  spent: SpendTotals
  planned: number
  year: string
  toDate: SpendTotals | null
  accrued: number
}): ItemSpend {
  const left = planned - totalCents(spent)
  const ahead = toDate ? accrued - totalCents(toDate) : null
  return {
    period: `${window} · ${formatCents(totalCents(spent))} of ${formatCents(planned)}${pendingSuffix(spent)}`,
    remaining: remaining(left, 'left'),
    leftCents: left,
    toDate: toDate
      ? `${year} to date · ${formatCents(totalCents(toDate))} of ${formatCents(accrued)}`
      : null,
    toDateRemaining: ahead === null ? null : remaining(ahead, 'under'),
    toDateLeftCents: ahead ?? 0,
  }
}

/** What the Spending and Allowance screens' spend figures read: the periods, their spend, and the local day. */
export interface BudgetSpendContext {
  periods: BudgetSpendPeriods
  byPeriod: ReadonlyMap<string, TargetSpend>
  isCurrent: boolean
  today: string
}

/** A planned row: its cadence and amount, as a budget line or an allowance stores it. */
interface Planned {
  amount_cents: number
  frequency: Frequency
  interval_count: number | null
}

function plannedAmounts(row: Planned): Amounts {
  return amountsOf(row.amount_cents, row.frequency, row.interval_count ?? undefined)
}

function spendIn(context: BudgetSpendContext, period: PayPeriod): TargetSpend | undefined {
  return context.byPeriod.get(periodKey(period))
}

function itemSpendOf(
  context: BudgetSpendContext,
  row: Planned,
  lifespan: Pick<BudgetLine, 'starts_on' | 'retired_on'> | null,
  spent: (spend: TargetSpend) => SpendTotals,
): ItemSpend | null {
  const { periods } = context
  const window = windowWithin(
    spendWindow(row.frequency, row.interval_count, periods.cadence),
    periods.range,
  )
  const period = periodOf(periods, window)
  const inWindow = spendIn(context, period)
  if (!inWindow) return null
  const amounts = plannedAmounts(row)
  const planned = plannedCents(window, amounts, periods)
  const toDate = spendIn(context, periods.yearToDate)
  return itemSpend({
    window: windowLabel(window, periods, context.isCurrent),
    spent: spent(inWindow),
    planned: lifespan && !context.isCurrent ? prorated(lifespan, planned, period) : planned,
    year: yearLabel(periods),
    toDate: toDate ? spent(toDate) : null,
    accrued: accruedCents(
      periods,
      amounts.annualCents,
      lifespan?.starts_on ?? null,
      lifespan?.retired_on ?? null,
    ),
  })
}

/**
 * A budget line's spend over its window and the year to date; null for a line
 * not yet started, one managed in Up (its transfers are never spend), or until its
 * window's spend has loaded. Viewing an earlier
 * span, the plan is the share of the window the line was in it.
 */
export function lineSpend(context: BudgetSpendContext, line: BudgetLine): ItemSpend | null {
  if (line.starts_on > context.today || isManagedInUp(line)) return null
  return itemSpendOf(context, line, line, (spend) =>
    spendOf(spend, { kind: 'budget_line', id: line.id }),
  )
}

/** What counts toward `memberId`'s allowance: the allowance itself and every line drawn from it. */
function allowanceTotals(
  spend: TargetSpend,
  memberId: string,
  lines: readonly BudgetLine[],
): SpendTotals {
  return lines
    .filter((line) => line.allowance_member_id === memberId)
    .reduce(
      (total, line) => addSpend(total, spendOf(spend, { kind: 'budget_line', id: line.id })),
      spendOf(spend, { kind: 'allowance', id: memberId }),
    )
}

/** An allowance's spend: what counts toward it plus every line drawn from it the member can see. */
export function allowanceSpend(
  context: BudgetSpendContext,
  allowance: Planned & { member_id: string },
  lines: readonly BudgetLine[],
): ItemSpend | null {
  return itemSpendOf(context, allowance, null, (spend) =>
    allowanceTotals(spend, allowance.member_id, lines),
  )
}

/**
 * A group's spend over the span shown against its planned subtotal for a whole one: its lines' (a
 * drawn line counting in its allowance) and, for Discretionary, every allowance's.
 */
export function groupSpendOf(
  context: BudgetSpendContext,
  group: BudgetLine['line_group'],
  plannedCents: number,
  lines: readonly BudgetLine[],
  allowanceMemberIds: readonly string[],
): GroupSpend | null {
  const shown = spendIn(context, context.periods.shown)
  if (!shown) return null
  let total = lines
    .filter((line) => line.line_group === group && line.allowance_member_id === null)
    .reduce(
      (sum, line) => addSpend(sum, spendOf(shown, { kind: 'budget_line', id: line.id })),
      NO_SPEND,
    )
  if (group === 'discretionary') {
    total = allowanceMemberIds.reduce(
      (sum, memberId) => addSpend(sum, allowanceTotals(shown, memberId, lines)),
      total,
    )
  }
  return groupSpend(ofTurn(context.periods, plannedCents), total, isCut(context.periods))
}

/** The Not budgeted total over the span shown; null until it has loaded. */
export function notBudgetedSpend(context: BudgetSpendContext): string | null {
  const shown = spendIn(context, context.periods.shown)
  return shown ? notBudgetedLabel(spendOf(shown, { kind: 'not_budgeted' })) : null
}

/**
 * `group`'s subtotal, planned per `planPeriod`, over an earlier `span`: each line
 * not drawn from an allowance at the share of `span` it was in the plan, and
 * every allowance in full in Discretionary.
 */
export function viewedSubtotal(
  group: BudgetLine['line_group'],
  span: PayPeriod,
  planPeriod: PlanPeriod,
  lines: readonly BudgetLine[],
  allowances: readonly Planned[],
): number {
  const planned = (row: Planned) => amountIn(plannedAmounts(row), planPeriod)
  const fromLines = lines
    .filter((line) => line.line_group === group && line.allowance_member_id === null)
    .reduce((total, line) => total + prorated(line, planned(line), span), 0)
  if (group !== 'discretionary') return fromLines
  return allowances.reduce((total, allowance) => total + planned(allowance), fromLines)
}
