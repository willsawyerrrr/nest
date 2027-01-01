import { isBudgetLineActive, isBudgetLineRetired, lastActiveDay, type PayPeriod } from '@nest/plan'
import type { BudgetLine } from '../hooks/useBudgetLines'
import { BUDGET_GROUPS } from './budgetGroups'
import { formatIsoDate } from './dates'
import { foreignPriceLabel } from './foreignPrice'
import { formatFrequency } from './frequency'
import { isManagedInUp } from './managedInUp'
import { formatCents } from './money'

/** A `household_default_budget_line` row: the default item from `valid_from` until the next row. */
export interface DefaultBudgetLineRow {
  valid_from: string
  budget_line_id: string | null
}

/** What stopping a line saves: the day it stops, and the default that takes over. */
export interface BudgetLineRetirement {
  retireOn: string
  /** The item that takes over as the default from `retireOn`, when the line is the default. */
  newDefaultLineId: string | null
}

/** The lifespan copy: start dates, stopping, and changing from a date. */
export const LIFESPAN_COPY = {
  startsDescription:
    'The first day it counts toward the plan and its spending. Backdate it to count earlier spending, or pick a later day to plan ahead.',
  changeFromLabel: 'Change from a date',
  changeFromDescription:
    'Stops this item on that day and starts a new one with these details and its rules, so earlier spending stays here. Leave it off to correct the item for every period.',
  changeBeforeStart: 'Pick a day after this item starts.',
  startAfterStop: 'Pick a day before this item stops.',
  endsDescription: 'The last day it counts toward the plan and its spending.',
  endBeforeStart: 'Pick a day on or after this item starts.',
  changeAfterEnd: 'Pick a day no later than this item ends.',
  alreadyRetired: 'This item has already stopped.',
  stopDescription:
    'It leaves the plan from that day and its rules stop there. Spending already counted toward it stays.',
  cancelChangeDescription: 'Cancelling it keeps the item as it is, with its rules.',
  keepDescription: 'It stays in the plan with no end date, and its rules carry on.',
  newDefaultDescription:
    'This is the item uncaught spending counts toward. Pick the one that takes over from that day.',
  newDefaultInvalid: 'Pick an item that is live that day to take over as the default.',
  planDeletesCountedItem:
    'An item spending has counted toward cannot be deleted. Nothing was lost; restore it, then stop budgeting for it once planning mode is off.',
} as const

/** `Starts 1 Mar 2027`. */
export function startsLabel(iso: string): string {
  return `Starts ${formatIsoDate(iso)}`
}

/** `Ends 28 Feb 2027`: the last active day of an item leaving the plan on `retiredOn`. */
export function endsLabel(retiredOn: string): string {
  return `Ends ${formatIsoDate(lastActiveDay(retiredOn))}`
}

/** `Started 29 Jan 2026`. */
export function startedLabel(iso: string): string {
  return `Started ${formatIsoDate(iso)}`
}

/** `Ended 31 Jan 2027`: the last active day of an item that left the plan on `retiredOn`. */
export function endedLabel(retiredOn: string): string {
  return `Ended ${formatIsoDate(lastActiveDay(retiredOn))}`
}

/** `Stopped 18 Nov 2026`. */
export function stoppedLabel(iso: string): string {
  return `Stopped ${formatIsoDate(iso)}`
}

/**
 * Any start or stop day a line shows on the Spending screen: today, the day a
 * line not yet started starts; viewing an earlier `period`, the day it started
 * or stopped within it, a Temporary line naming its last active day. Null with none.
 */
export function lifespanNote(
  line: Pick<BudgetLine, 'line_group' | 'starts_on' | 'retired_on'>,
  today: string,
  period: PayPeriod | null,
): string | null {
  const notes = period
    ? [
        line.starts_on > period.periodStart ? startedLabel(line.starts_on) : null,
        line.retired_on !== null && line.retired_on <= period.periodEnd
          ? (line.line_group === 'temporary' ? endedLabel : stoppedLabel)(line.retired_on)
          : null,
      ]
    : [line.starts_on > today ? startsLabel(line.starts_on) : null]
  const present = notes.filter((note) => note !== null)
  return present.length > 0 ? present.join(' · ') : null
}

/** The lines listed for today: every line not yet retired, including one not yet started. */
export function liveBudgetLines<Line extends Pick<BudgetLine, 'retired_on'>>(
  lines: readonly Line[],
  today: string,
): Line[] {
  return lines.filter((line) => !isBudgetLineRetired({ retiredOn: line.retired_on }, today))
}

/** The lines in today's plan: started and not yet retired. */
export function activeBudgetLines<Line extends Pick<BudgetLine, 'starts_on' | 'retired_on'>>(
  lines: readonly Line[],
  today: string,
): Line[] {
  return lines.filter((line) =>
    isBudgetLineActive({ startsOn: line.starts_on, retiredOn: line.retired_on }, today),
  )
}

/**
 * The lines in the plan on `today` that end before the pay on `day`, so its pay
 * splits leave them out, soonest first. One whose next version, or a namesake,
 * is in the plan that day carries on, and one drawn from an allowance or
 * managed in Up is never routed itself.
 */
export function linesEndingBefore(
  lines: readonly BudgetLine[],
  day: string,
  today: string,
): BudgetLine[] {
  const carriedOn = new Set(
    activeBudgetLines(lines, day).flatMap((line) => [line.name, line.replaces_id]),
  )
  return activeBudgetLines(lines, today)
    .filter(
      (line) =>
        isBudgetLineRetired({ retiredOn: line.retired_on }, day) &&
        !carriedOn.has(line.name) &&
        !carriedOn.has(line.id) &&
        line.allowance_member_id == null &&
        !isManagedInUp(line),
    )
    .sort((a, b) => `${a.retired_on} ${a.name}`.localeCompare(`${b.retired_on} ${b.name}`))
}

/** Whether a line can still be stopped or changed from a date: open-ended, or a Temporary one yet to end. */
export function isBudgetLineOpen(
  line: Pick<BudgetLine, 'line_group' | 'retired_on'>,
  today: string,
): boolean {
  return line.retired_on == null || (line.line_group === 'temporary' && today < line.retired_on)
}

/** The version due to take over from `line` on a day still to come, or undefined with none. */
export function upcomingChange(
  line: Pick<BudgetLine, 'id'>,
  lines: readonly BudgetLine[],
  today: string,
): BudgetLine | undefined {
  return lines
    .filter((other) => other.replaces_id === line.id && other.starts_on > today)
    .sort((a, b) => a.starts_on.localeCompare(b.starts_on))[0]
}

/**
 * `lines` without the versions still to take over from one of them: each is its
 * item's coming change, shown on that item's row, never an item of its own.
 */
export function withoutUpcomingChanges(lines: readonly BudgetLine[], today: string): BudgetLine[] {
  const live = new Set(liveBudgetLines(lines, today).map((line) => line.id))
  return lines.filter(
    (line) => !(line.starts_on > today && line.replaces_id !== null && live.has(line.replaces_id)),
  )
}

/** Whether a line's coming end can be cleared. A Temporary line's is edited instead. */
export function canKeepBudgetLine(line: BudgetLine, today: string): boolean {
  return (
    line.retired_on !== null &&
    line.line_group !== 'temporary' &&
    !isManagedInUp(line) &&
    today < line.retired_on
  )
}

/**
 * What `change` makes of `line` and from when, naming only what differs:
 * `From 10 Jan 2027: $149.99 annually`. `routeOf` labels where a line sends its money.
 */
export function changeLabel(
  line: BudgetLine,
  change: BudgetLine,
  routeOf: (line: BudgetLine) => string | undefined,
): string {
  const price = (of: BudgetLine) =>
    `${foreignPriceLabel(of) ?? formatCents(of.amount_cents)} ${formatFrequency(of.frequency, of.interval_count).toLowerCase()}`
  const group = BUDGET_GROUPS.find(({ value }) => value === change.line_group)?.label
  const differences = [
    change.name !== line.name ? change.name : null,
    price(change) !== price(line) ? price(change) : null,
    change.line_group !== line.line_group ? `in ${group}` : null,
    routeOf(change) !== routeOf(line)
      ? routeOf(change)
        ? `from ${routeOf(change)}`
        : 'not routed'
      : null,
  ].filter((difference) => difference !== null)
  return `From ${formatIsoDate(change.starts_on)}: ${differences.join(', ') || 'new details'}`
}

/** The day a line not yet started starts, or undefined once it is in the plan. */
export function upcomingStart(
  line: Pick<BudgetLine, 'starts_on'>,
  today: string,
): string | undefined {
  return line.starts_on > today ? line.starts_on : undefined
}

/** Whether the line `id` is the household default on the local day `day` or later. */
export function isDefaultBudgetLineFrom(
  history: readonly DefaultBudgetLineRow[],
  id: string,
  day: string,
): boolean {
  const ordered = [...history].sort((a, b) => a.valid_from.localeCompare(b.valid_from))
  const inForce = ordered.filter((row) => row.valid_from <= day).at(-1)
  return (
    inForce?.budget_line_id === id ||
    ordered.some((row) => row.valid_from > day && row.budget_line_id === id)
  )
}

/**
 * The lines that may take over from `id` as the default on `day`: open
 * and started that day, not drawn from an allowance, managed in Up or `id` itself, by name.
 */
export function defaultCandidates(
  lines: readonly BudgetLine[],
  id: string,
  day: string,
): { id: string; name: string }[] {
  return lines
    .filter(
      (line) =>
        line.id !== id &&
        line.allowance_member_id == null &&
        !isManagedInUp(line) &&
        isBudgetLineOpen(line, day) &&
        line.starts_on <= day,
    )
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(({ id: lineId, name }) => ({ id: lineId, name }))
}

/** The database refusal token an error carries, e.g. `budget_line_retired`. */
export function refusal(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'message' in error
    ? String(error.message)
    : undefined
}

/** The copy a failed Keep budgeting shows. */
export function keepFailureMessage(error: unknown): string {
  switch (refusal(error)) {
    case 'budget_line_retired':
      return LIFESPAN_COPY.alreadyRetired
    case 'allowance_overdrawn':
      return 'Your allowance no longer has room for this item.'
    default:
      return 'Could not keep budgeting for this item. Please try again.'
  }
}

/** The copy a failed Stop budgeting shows. */
export function retireFailureMessage(error: unknown): string {
  switch (refusal(error)) {
    case 'budget_line_retire_before_start':
      return LIFESPAN_COPY.changeBeforeStart
    case 'budget_line_retired':
      return LIFESPAN_COPY.alreadyRetired
    case 'budget_line_default_replacement_required':
    case 'default_budget_line_invalid':
      return LIFESPAN_COPY.newDefaultInvalid
    default:
      return 'Could not stop budgeting for this item. Please try again.'
  }
}
