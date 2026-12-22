/**
 * The whole Summary reconciliation — the PWA Summary's on-screen "fortnightly
 * after saving" buffer and its annual companion figures — built from a
 * household's raw rows.
 *
 * Two tax estimates run over the inflows: the whole-year one, which prorates
 * each dated inflow by its FY-active share and drives every ANNUAL figure; and a
 * second over only the taxable inflows active at `now`, each at its full annual
 * rate ({@link activeNowTaxableInflows}), which drives the WEEKLY, FORTNIGHTLY and
 * MONTHLY figures — so the buffer reflects the income landing now rather than a
 * fraction of pay that has stopped or not yet started. Projected savings
 * interest feeds both. The after-tax cash is then reconciled against the budget
 * lines and temporary items by `@nest/plan`'s `summarise`.
 *
 * Budget lines are read straight, at the `amount_cents` and `frequency` the row
 * carries, and only those active on the household's local day at `now` count:
 * an item not yet started or already retired is out of the plan. A breakdown- or gift-derived line's rolled-up annual amount is the
 * caller's to resolve before calling: the PWA re-derives it from the breakdown
 * and gift tables, while the server trusts the `reconcile_derived_lines`
 * triggers to have kept the row canonical.
 */

import {
  budgetedAllowances,
  localIsoDate,
  summarise,
  type Amounts,
  type BudgetGroup,
  type BudgetSummary,
  type Frequency,
  type GroupSummary,
  type SummaryInput,
} from '@nest/plan'
import {
  configsByYear,
  financialYearInTimeZone,
  FY2027_CONFIG,
  isDateInFinancialYear,
  type HouseholdTaxEstimate,
} from '@nest/tax'
import type {
  BudgetLineRow,
  BudgetSummaryBundle,
  InflowRow,
  MemberAllowanceRow,
  TemporaryItemRow,
} from './rows.ts'
import {
  activeNowTaxableInflows,
  estimateHouseholdTaxFromRows,
  projectedInterestIncomeInputs,
} from './tax.ts'

/** The household rows a `SummaryInput` is built from, before adapting to the plan's shape. */
export interface SummarySources {
  /**
   * After-tax income for the year, in cents, from the household tax estimate, NET
   * of one-off money — the plan is a statement about the cash that recurs.
   */
  afterTaxIncomeAnnualCents: number
  /** The financial year one-off money must land in to be reported against the plan. */
  financialYear: number
  inflows: readonly InflowRow[]
  budgetLines: readonly BudgetLineRow[]
  /** The household's local day the budget lines' lifespans are read on; absent ⇒ every line counts. */
  today?: string
  memberAllowances: readonly MemberAllowanceRow[]
  temporaryItems: readonly TemporaryItemRow[]
  /** Annual income tax and levies (including the 15% super contributions tax) for the gross-basis view. */
  taxAnnualCents?: number
  /**
   * Total salary sacrifice for the year (currently the net concessional super,
   * from the tax estimate; extensible to other pre-tax sacrifices), for the
   * gross-basis view.
   */
  salarySacrificeAnnualCents?: number
}

/**
 * Adapts the household's rows to the plan's `SummaryInput`: non-taxable inflows
 * become the available-cash top-up, carrying their effective window so
 * `summarise` can gate each one in or out by whether it is active at `now`; each
 * budget line contributes its normalised amount and each temporary item its
 * dated contribution. A member's allowance carries through with the lines drawn
 * from it, which `summarise` counts against the allowance rather than on top.
 *
 * ONE-OFF money — taxable and non-taxable alike — is gathered into `oneOffCents`
 * and kept out of the available-cash top-up. A payment that lands once has no
 * fortnightly share to plan against, and a recurring frequency is the only thing
 * a non-taxable inflow's normalisation could read it as, so it would raise the
 * buffer for all 26 fortnights of the year on the strength of one. Only payments
 * landing in `financialYear` count; one paid in another year belongs to that
 * year's reading.
 */
export function toSummaryInput({
  afterTaxIncomeAnnualCents,
  financialYear,
  inflows,
  budgetLines,
  today,
  memberAllowances,
  temporaryItems,
  taxAnnualCents = 0,
  salarySacrificeAnnualCents = 0,
}: SummarySources): SummaryInput {
  return {
    ...(today !== undefined && { today }),
    afterTaxIncomeAnnualCents,
    taxAnnualCents,
    salarySacrificeAnnualCents,
    oneOffCents: inflows.reduce(
      (total, inflow) =>
        inflow.paid_on != null && isDateInFinancialYear(inflow.paid_on, financialYear)
          ? total + (inflow.amount_cents ?? 0)
          : total,
      0,
    ),
    nonTaxableInflows: inflows.flatMap((inflow) =>
      inflow.taxable || inflow.schedule == null
        ? []
        : [
            {
              amountCents: inflow.amount_cents ?? 0,
              frequency: inflow.schedule as Frequency,
              ...(inflow.interval_count != null && { interval: inflow.interval_count }),
              ...(inflow.starts_on != null && { startsOn: inflow.starts_on }),
              ...(inflow.ends_on != null && { endsOn: inflow.ends_on }),
            },
          ],
    ),
    budgetLines: budgetLines.map((line) => ({
      group: line.line_group as BudgetGroup,
      amountCents: line.amount_cents,
      frequency: line.frequency as Frequency,
      ...(line.interval_count != null && { interval: line.interval_count }),
      ...(line.allowance_member_id != null && { allowanceMemberId: line.allowance_member_id }),
      ...(line.starts_on != null && { startsOn: line.starts_on }),
      ...(line.retired_on != null && { retiredOn: line.retired_on }),
    })),
    memberAllowances: memberAllowances.map((allowance) => ({
      memberId: allowance.member_id,
      amountCents: allowance.amount_cents,
      frequency: allowance.frequency as Frequency,
      ...(allowance.interval_count != null && { interval: allowance.interval_count }),
    })),
    temporaryItems: temporaryItems.map((item) => ({
      contributionCents: item.contribution_cents,
      targetDate: item.target_date,
    })),
  }
}

/**
 * Combines two reconciliations of the same plan into the figures the Summary
 * reports: every ANNUAL figure from `wholeYear`, every WEEKLY, FORTNIGHTLY and
 * MONTHLY figure (and the group portions that divide by fortnightly available
 * cash) from `activeNow`. Budget lines, allowances, temporary items, and one-off money are identical in
 * both runs and pass straight through.
 *
 * The two bases deliberately disagree for a dated inflow exactly as they already
 * do for one-off money: an annual figure is a whole-year truth, a per-period
 * one is what the household can count on landing each period right now, so a
 * salary that ended in March feeds the annual take-home its part-year share and
 * the fortnightly buffer nothing. For such an inflow a monthly figure is therefore
 * not a twelfth of the annual one reported beside it.
 */
function reportedSummary(wholeYear: BudgetSummary, activeNow: BudgetSummary): BudgetSummary {
  const merge = (annual: Amounts, perPeriod: Amounts): Amounts => ({
    ...perPeriod,
    annualCents: annual.annualCents,
  })
  const mergeGroup = (annual: GroupSummary, perPeriod: GroupSummary): GroupSummary => ({
    ...perPeriod,
    annualCents: annual.annualCents,
  })
  const groupKeys = Object.keys(wholeYear.groups) as (keyof BudgetSummary['groups'])[]
  return {
    oneOffCents: wholeYear.oneOffCents,
    available: merge(wholeYear.available, activeNow.available),
    groups: Object.fromEntries(
      groupKeys.map((key) => [key, mergeGroup(wholeYear.groups[key], activeNow.groups[key])]),
    ) as BudgetSummary['groups'],
    allowances: activeNow.allowances,
    outgoings: merge(wholeYear.outgoings, activeNow.outgoings),
    savingsBlock: merge(wholeYear.savingsBlock, activeNow.savingsBlock),
    afterOutgoing: merge(wholeYear.afterOutgoing, activeNow.afterOutgoing),
    afterSaving: merge(wholeYear.afterSaving, activeNow.afterSaving),
    tax: merge(wholeYear.tax, activeNow.tax),
    salarySacrifice: merge(wholeYear.salarySacrifice, activeNow.salarySacrifice),
  }
}

/**
 * The whole Summary reconciliation from the household's rows, at `now`. Pure —
 * the same rows in always give the same buffer out. The financial year, its tax
 * config and the budget lines' lifespans are read from `now`'s local day in
 * `bundle.timeZone`.
 *
 * One-off money is reported beside the plan, never inside it, so the take-home
 * the ledger divides is net of it in both estimates, as are the tax and
 * salary-sacrifice slices the gross basis rebuilds Gross from. A household with
 * one member budgets with no allowance.
 */
export function summariseHouseholdFromRows(bundle: BudgetSummaryBundle, now: Date): BudgetSummary {
  const financialYear = financialYearInTimeZone(now, bundle.timeZone)
  const config = configsByYear[financialYear] ?? FY2027_CONFIG
  const today = localIsoDate(now, bundle.timeZone)

  // Projected savings interest is steady, always-active `other` income, so the
  // same inputs feed the whole-year estimate and the active-now rerun.
  const interestIncomes = projectedInterestIncomeInputs(
    bundle.savingsGoals,
    bundle.savers,
    bundle.members,
  )
  const inputFor = (estimate: HouseholdTaxEstimate): SummaryInput => {
    const oneOffTaxCents = estimate.annualOneOffGrossCents - estimate.annualOneOffAfterTaxCents
    return toSummaryInput({
      afterTaxIncomeAnnualCents: estimate.annualAfterTaxCents - estimate.annualOneOffAfterTaxCents,
      financialYear,
      inflows: bundle.inflows,
      budgetLines: bundle.budgetLines,
      today,
      memberAllowances: budgetedAllowances(bundle.memberAllowances, bundle.members.length),
      temporaryItems: bundle.temporaryItems,
      salarySacrificeAnnualCents: estimate.annualNetConcessionalSuperCents,
      taxAnnualCents:
        estimate.annualTaxCents -
        oneOffTaxCents +
        (estimate.annualConcessionalContributionsCents - estimate.annualNetConcessionalSuperCents),
    })
  }
  const estimateOver = (rows: readonly InflowRow[]): HouseholdTaxEstimate =>
    estimateHouseholdTaxFromRows(
      rows,
      bundle.taxProfiles,
      bundle.contributions,
      bundle.helpDebts,
      bundle.deductions,
      config,
      undefined,
      bundle.members,
      interestIncomes,
    )

  const wholeYear = summarise(inputFor(estimateOver(bundle.inflows)), now)
  const activeNow = summarise(
    inputFor(estimateOver(activeNowTaxableInflows(bundle.inflows, now))),
    now,
  )
  return reportedSummary(wholeYear, activeNow)
}
