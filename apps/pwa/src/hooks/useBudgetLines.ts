import { useCallback, useMemo, useState } from 'react'
import { activeBudgetLineRows } from '@nest/household'
import { localIsoDate } from '@nest/plan'
import { useHouseholdTimeZone } from '../components/HouseholdProvider'
import { usePlanningMode } from '../components/PlanningModeProvider'
import { liveBudgetLines } from '../lib/budgetLineLifespan'
import type { Tables } from '../lib/database.types'
import type { BudgetGroup, Frequency } from '../lib/domain'
import { SPEND_READS } from './useActualSpend'
import { useHouseholdCollection } from './useCollection'

export type BudgetLine = Tables<'budget_line'>

/** The budget-line fields a form supplies; identifiers and household are set by the hook. */
export interface BudgetLineInput {
  line_group: BudgetGroup
  name: string
  amount_cents: number
  frequency: Frequency
  /** Interval count for the `every_n_weeks`/`every_n_months` frequency (weeks or months, read from `frequency`); null for every fixed frequency. */
  interval_count: number | null
  goal_id: string | null
  /** The generic breakdown that owns this line (its amount, name, and group), or `null` for a gift or manual line. */
  breakdown_id: string | null
  /** Account funding this line's pay split; only non-Savings/Investments lines may set it. */
  destination_account_id: string | null
  /** On a gift line, the member whose gifts it funds; null for the external gift line, generic lines, and manual lines. */
  gift_recipient_member_id: string | null
  /** True for a gift-derived line — the per-member and external gift lines — identifying it independently of `breakdown_id`. */
  is_gift_line: boolean
  /** The member whose allowance this Discretionary line is drawn from, or null for an ordinary line. */
  allowance_member_id: string | null
  /** Optional http(s) URL of the subscription's management page, or null. */
  management_url: string | null
  /**
   * The currency a manual line is priced in, with its price in that currency's
   * hundredths; the database converts it into `amount_cents`. Both `null` price
   * the line in AUD; both absent leave its pricing as it is.
   */
  foreign_currency?: string | null
  foreign_amount_cents?: number | null
  /** The first local day the line applies, written only when stated: a new line without one starts today, an edit without one keeps its own. */
  starts_on?: string
  /** The first local day the line no longer applies: required in the Temporary group, `null` on leaving it, absent otherwise. */
  retired_on?: string | null
}

export interface UseBudgetLinesResult {
  lines: BudgetLine[] | null
  /** The lines not yet retired, including those not yet started: what the Budget and Allowance screens list. */
  liveLines: BudgetLine[] | null
  /** Every budget line, retired and not yet started included: the history spend is read against. */
  allLines: BudgetLine[] | null
  /** The household's local day (`YYYY-MM-DD`) the lifespans are read on. */
  today: string
  /** The budget lines before any planning-mode overrides — the real baseline for comparison. */
  baselineLines: BudgetLine[] | null
  /** Every budget line before any planning-mode overrides, retired and not yet started included. */
  allBaselineLines: BudgetLine[] | null
  loading: boolean
  reload: () => Promise<void>
  create: (input: BudgetLineInput) => Promise<void>
  update: (id: string, input: BudgetLineInput) => Promise<void>
  remove: (id: string) => Promise<void>
}

/**
 * Loads and mutates the household's budget lines. RLS scopes reads to the
 * household. Only the lines active on the household's local day (started and
 * not retired) are `lines`, so every figure built on them is today's plan;
 * `liveLines` adds those not yet started, for the screens that list them.
 * A write also refetches every spend read: an item's details are its implicit rule.
 */
export function useBudgetLines(): UseBudgetLinesResult {
  const { rows, baselineRows, loading, reload, create, update, remove } = useHouseholdCollection<
    'budget_line',
    BudgetLineInput,
    Omit<BudgetLineInput, 'amount_cents'> & { amount_cents?: number }
  >({
    table: 'budget_line',
    orderBy: 'name',
    alsoInvalidate: ['household_default_budget_line', ...SPEND_READS],
  })
  const { active: planning } = usePlanningMode()
  // A foreign-priced line leaves `amount_cents` to the database's conversion, so
  // a figure from a stale rate never reads as a typed Australian amount. The
  // sandbox keeps the form's conversion, which a commit replaces.
  const updateLine = useCallback(
    (id: string, input: BudgetLineInput) => {
      if (planning || input.foreign_currency == null) {
        return update(id, input)
      }
      const { amount_cents: _converted, ...foreign } = input
      return update(id, foreign)
    },
    [planning, update],
  )
  const timeZone = useHouseholdTimeZone()
  const [now] = useState(() => new Date())
  const today = localIsoDate(now, timeZone)
  const lines = useMemo(() => rows && activeBudgetLineRows(rows, today), [rows, today])
  const liveLines = useMemo(() => rows && liveBudgetLines(rows, today), [rows, today])
  const baselineLines = useMemo(
    () => baselineRows && activeBudgetLineRows(baselineRows, today),
    [baselineRows, today],
  )
  return {
    lines,
    liveLines,
    allLines: rows,
    today,
    baselineLines,
    allBaselineLines: baselineRows,
    loading,
    reload,
    create,
    update: updateLine,
    remove,
  }
}
