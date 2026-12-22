/**
 * Household tax-estimate layer over the pure per-person engine. Turns a
 * household's projection-based incomes into annual and per-period gross, tax,
 * and after-tax figures per member and for the household as a whole.
 *
 * DB-independent by design: the PWA maps database rows to these domain inputs;
 * this package imports nothing from the database or the PWA and stays pure.
 * Income and tax are projections; PAYG withheld is an optional per-member actual
 * (summed from recorded payslips) that defaults to nil, so a member's figures are
 * a bare liability until their withholding is supplied and a refund or amount
 * owing once it is.
 */

import { annualCents, periodAmountsFromAnnual, type Frequency } from '@nest/plan'
import {
  activeFractionOfFinancialYear,
  computeTax,
  familyMedicareLevySurcharge,
  isDateInFinancialYear,
  type FinancialYear,
  type Money,
  type Residency,
  type TaxBreakdown,
  type TaxInput,
  type TaxYearConfig,
} from './index.ts'
import {
  splitOneOffPayment,
  type OneOffConcession,
  type OneOffPaymentInput,
  type OneOffTaxTreatment,
} from './oneOff.ts'

/**
 * How often an income is received. Drives periods-per-year for annualisation.
 * `every_n_weeks` and `every_n_months` are arbitrary cadences — received once
 * every N weeks or N months — each carrying its interval N in `interval` rather
 * than a fixed periods/year. Structurally `@nest/plan`'s `Frequency`: an income
 * schedule and a budget-line frequency are the same set of cadences.
 */
export type IncomeSchedule = Frequency

/**
 * One projection-based income, tagged to a member. `salary` and `other` carry a
 * gross `amountCents` per period; `wage` carries an `hourlyRateCents` and the
 * `hoursPerPeriod` worked in each period.
 *
 * An income is either RECURRING — it states the `schedule` it arrives on — or
 * ONE-OFF — it states the single date it lands on in `paidOn`. A one-off has no
 * cadence, so it is never annualised, never prorated by an effective window, and
 * counts only in the financial year `paidOn` falls in.
 */
export interface IncomeInput {
  readonly memberId: string
  readonly type: 'salary' | 'wage' | 'other'
  /** The cadence a recurring income arrives on; absent for a one-off, which has none. */
  readonly schedule?: IncomeSchedule
  readonly amountCents?: Money
  readonly hourlyRateCents?: Money
  readonly hoursPerPeriod?: number
  /**
   * The interval N, required only for the `every_n_weeks`/`every_n_months`
   * schedules: received once every N weeks or N months, the unit read from
   * `schedule`.
   */
  readonly interval?: number
  /**
   * First day the income is active (ISO `YYYY-MM-DD`); absent means from the
   * start of the financial year. Prorates the assessable figure by calendar days.
   */
  readonly startsOn?: string
  /**
   * Last day the income is active (ISO `YYYY-MM-DD`); absent means through the
   * end of the financial year. Prorates the assessable figure by calendar days.
   */
  readonly endsOn?: string
  /**
   * The single date a ONE-OFF payment lands on (ISO `YYYY-MM-DD`). Its presence is
   * what makes the income a one-off: the whole `amountCents` counts in the financial
   * year the date falls in, and nothing at all in any other year.
   */
  readonly paidOn?: string
  /** How a one-off is taxed; absent reads as `ordinary`, assessable in full. */
  readonly treatment?: OneOffTaxTreatment
  /** Completed years of service behind a `genuineRedundancy` one-off. */
  readonly yearsOfService?: number
  /**
   * Whether the member was at or above the year's preservation age when the one-off
   * was paid; absent reads as false — the higher concessional rate.
   */
  readonly atPreservationAge?: boolean
}

/** A member's tax attributes: residency, private hospital cover, and HELP debt. */
export interface TaxProfileInput {
  readonly memberId: string
  readonly residency: Residency
  readonly privateHospitalCover: boolean
  readonly helpDebtCents: Money
}

/**
 * A single member's annual and per-period estimate, with the full breakdown.
 * `annualConcessionalContributionsCents` is the pre-tax super diverted from cash;
 * after-tax figures are gross less those contributions less tax, so they reflect
 * the cash actually available to budget. `annualNetConcessionalSuperCents` is what
 * of those contributions lands in the fund after the 15% contributions tax — the
 * beneficial amount actually saved into super.
 *
 * **The annual and per-period figures deliberately disagree about one-off money.**
 * The annual figures are whole-year truths and INCLUDE every one-off landing in the
 * year; the weekly, fortnightly and monthly figures derive from the same figures NET of one-offs,
 * so `fortnightlyGrossCents × 26` falls short of `annualGrossCents` by
 * `annualOneOffGrossCents` (and the tax and after-tax pairs by their own one-off
 * parts). This is not a rounding artefact: a fortnightly figure funds the budget,
 * and money that lands once has no fortnightly share to plan against — smearing a
 * redundancy over 26 fortnights would promise cash in 25 of them that never arrives.
 * `annualOneOffGrossCents` and `annualOneOffAfterTaxCents` report the one-off money
 * on its own so it can be shown as what it is.
 */
export interface MemberTaxEstimate {
  readonly memberId: string
  readonly annualGrossCents: Money
  readonly annualConcessionalContributionsCents: Money
  readonly annualNetConcessionalSuperCents: Money
  /** Annual work-related deductions reducing taxable income only (not after-tax cash). */
  readonly annualDeductionsCents: Money
  readonly annualTaxCents: Money
  readonly annualAfterTaxCents: Money
  /**
   * Gross one-off money landing in the financial year — the whole payment, its
   * tax-free part included. Part of `annualGrossCents` and excluded from
   * `fortnightlyGrossCents`.
   */
  readonly annualOneOffGrossCents: Money
  /**
   * What of that one-off money the member keeps: the gross less the tax the one-offs
   * themselves add, measured as the liability with them less the liability without —
   * the same compute-twice-and-diff shape as `salarySacrificeWhatIf`. The
   * family-assessed Medicare levy surcharge is held at the same figure on both sides,
   * so the difference is the one-offs' effect on income tax (net of the concession
   * offset), the Medicare levy, the HELP repayment, and Division 293.
   */
  readonly annualOneOffAfterTaxCents: Money
  /**
   * The member's net capital gain for the year — after capital losses and the CGT
   * discount — assessed as income. Part of `annualGrossCents` and excluded from the
   * fortnightly figures, as a gain realised on a sale has no fortnightly share.
   */
  readonly annualNetCapitalGainCents: Money
  /** The tax the net capital gain itself adds: the liability with it less the liability without. */
  readonly annualCapitalGainTaxCents: Money
  readonly weeklyGrossCents: Money
  readonly fortnightlyGrossCents: Money
  readonly monthlyGrossCents: Money
  readonly weeklyTaxCents: Money
  readonly fortnightlyTaxCents: Money
  readonly monthlyTaxCents: Money
  readonly weeklyAfterTaxCents: Money
  readonly fortnightlyAfterTaxCents: Money
  readonly monthlyAfterTaxCents: Money
  readonly breakdown: TaxBreakdown
  /** The engine input the breakdown was computed from, for re-running what-ifs (e.g. salary sacrifice). */
  readonly input: TaxInput
}

/**
 * The household total, with each field the sum of its members' fields — including
 * the annual/per-period asymmetry over one-off money that `MemberTaxEstimate`
 * documents.
 */
export interface HouseholdTaxEstimate {
  readonly members: readonly MemberTaxEstimate[]
  readonly annualGrossCents: Money
  readonly annualConcessionalContributionsCents: Money
  readonly annualNetConcessionalSuperCents: Money
  readonly annualDeductionsCents: Money
  readonly annualTaxCents: Money
  readonly annualAfterTaxCents: Money
  readonly annualOneOffGrossCents: Money
  readonly annualOneOffAfterTaxCents: Money
  readonly annualNetCapitalGainCents: Money
  readonly annualCapitalGainTaxCents: Money
  readonly weeklyGrossCents: Money
  readonly fortnightlyGrossCents: Money
  readonly monthlyGrossCents: Money
  readonly weeklyTaxCents: Money
  readonly fortnightlyTaxCents: Money
  readonly monthlyTaxCents: Money
  readonly weeklyAfterTaxCents: Money
  readonly fortnightlyAfterTaxCents: Money
  readonly monthlyAfterTaxCents: Money
}

/** Profile applied to a member who has income but no explicit tax profile. */
const DEFAULT_PROFILE: Omit<TaxProfileInput, 'memberId'> = {
  residency: 'resident',
  privateHospitalCover: false,
  helpDebtCents: 0,
}

/**
 * Annualises one income to whole cents. The per-period gross is `amountCents`
 * for `salary` and `other`, or `hourlyRateCents × hoursPerPeriod` rounded to
 * whole cents for `wage`. That per-period figure is then annualised by its
 * schedule through `@nest/plan`'s `annualCents` — fixed schedules multiply by
 * their periods per year, `every_n_weeks` / `every_n_months` are
 * `round(perPeriod × 52 or 12 / interval)`, and an absent or non-positive-integer
 * interval defensively annualises to zero. Missing amounts are treated as zero,
 * as is an absent schedule on a recurring income (which has nothing to annualise
 * by).
 *
 * A ONE-OFF — an income carrying `paidOn` — is not annualised at all: it yields its
 * whole amount, since that amount is already the year's figure. `financialYear`, when
 * given, is the year the payment must land in to count: a one-off paid outside it
 * yields nothing. Omit `financialYear` to ask for the payment's own figure whatever
 * year it lands in, which is what a per-inflow display reads.
 */
export function annualGrossCents(income: IncomeInput, financialYear?: FinancialYear): Money {
  const perPeriod =
    income.type === 'wage'
      ? Math.round((income.hourlyRateCents ?? 0) * (income.hoursPerPeriod ?? 0))
      : (income.amountCents ?? 0)
  if (income.paidOn !== undefined) {
    const landsInYear =
      financialYear === undefined || isDateInFinancialYear(income.paidOn, financialYear)
    return landsInYear ? perPeriod : 0
  }
  if (income.schedule === undefined) {
    return 0
  }
  return annualCents(perPeriod, income.schedule, income.interval)
}

/** Members' income streams split into the engine's salary/wages and other buckets. */
interface MemberIncome {
  salaryOrWagesCents: Money
  otherCents: Money
  /**
   * The member's one-off payments, in the order they were supplied. They are split
   * only once the member's whole recurring income is known, because the
   * whole-of-income cap on a non-excluded termination payment is measured net of it.
   */
  oneOffs: IncomeInput[]
}

/** One member's one-off payments, split and summed for the engine input. */
interface SplitOneOffs {
  /** The assessable part of every one-off, summed. */
  assessableCents: Money
  /** Gross one-off money landing in the year, each payment's tax-free part included. */
  grossCents: Money
  /** Each payment's concessional amount and capped rate, in payment order. */
  concessions: OneOffConcession[]
}

/**
 * Splits a member's one-off payments against the recurring taxable income sitting
 * under them. Payments are split in order, each one's assessable part lifting the
 * other-taxable-income figure the next is measured against, so two termination
 * payments in one year share the whole-of-income headroom rather than each claiming
 * all of it.
 */
function splitOneOffsForMember(
  oneOffs: readonly IncomeInput[],
  recurringTaxableIncomeCents: Money,
  config: TaxYearConfig,
): SplitOneOffs {
  let otherTaxableIncomeCents = recurringTaxableIncomeCents
  const split: SplitOneOffs = { assessableCents: 0, grossCents: 0, concessions: [] }
  for (const oneOff of oneOffs) {
    const amountCents = annualGrossCents(oneOff, config.financialYear)
    const payment: OneOffPaymentInput = {
      treatment: oneOff.treatment ?? 'ordinary',
      amountCents,
      ...(oneOff.yearsOfService !== undefined && { yearsOfService: oneOff.yearsOfService }),
      ...(oneOff.atPreservationAge !== undefined && {
        atPreservationAge: oneOff.atPreservationAge,
      }),
    }
    const { assessableCents, concessionalCents, concessionalRate } = splitOneOffPayment(
      payment,
      otherTaxableIncomeCents,
      config,
    )
    split.assessableCents += assessableCents
    split.grossCents += amountCents
    split.concessions.push({ concessionalCents, rate: concessionalRate })
    otherTaxableIncomeCents += assessableCents
  }
  return split
}

/**
 * Estimates the household's tax. Incomes are grouped by member and annualised —
 * `salary` and `wage` feed the salary/wages assessable component, `other` the
 * "other" component — each prorated by the fraction of `config.financialYear`
 * its effective `startsOn`/`endsOn` window is active, then run through the
 * per-person engine. A member with income but no profile is
 * treated as a cover-less resident with no HELP debt; a member with a profile but
 * no income yields a zero estimate. Household fields are the sum of members'.
 *
 * A ONE-OFF income — one carrying `paidOn` — takes none of that: it is neither
 * annualised nor prorated, and counts its whole amount when the date falls inside
 * `config.financialYear` and nothing at all otherwise. Each is split by its
 * treatment (`splitOneOffPayment`) against the recurring taxable income under it,
 * its assessable part joining `employmentTerminationCents` and its concessional part
 * becoming the offset. One-off money lands in the annual figures and is kept out of
 * the fortnightly ones — see `MemberTaxEstimate` for why the two disagree.
 * `concessionalByMember`, when supplied, gives each member's annual concessional
 * super contributions — reducing taxable income and the after-tax cash available.
 * `deductionsByMember`, when supplied, gives each member's annual work-related
 * deductions — reducing taxable income only, so tax falls and after-tax cash
 * rises; the diverted cash of a concessional contribution has no counterpart here.
 * `paygWithheldByMember`, when supplied, gives each member's actual tax withheld
 * for the year — summed from their payslips, each slip's tax total including any
 * STSL study-loan component — which the engine nets against their liability as
 * `breakdown.balanceCents` (positive owing, negative a refund); a
 * member absent from the map is taken as having nil withheld, leaving their
 * liability unoffset. It changes no tax calculation: liability, after-tax cash,
 * and every household total are the same with or without it.
 *
 * The Medicare levy surcharge is assessed across the household, not per person: a
 * first pass computes each member's surcharge income, the family assessment picks
 * the tier rate from combined income against the family thresholds, and a second
 * pass injects each member's own-income-at-that-rate surcharge (nil for a member
 * holding cover) so the surcharge line and total liability reflect it. The live
 * estimate assumes no dependent children.
 */
export function estimateHouseholdTax(
  incomes: readonly IncomeInput[],
  profiles: readonly TaxProfileInput[],
  config: TaxYearConfig,
  concessionalByMember?: ReadonlyMap<string, Money>,
  deductionsByMember?: ReadonlyMap<string, Money>,
  paygWithheldByMember?: ReadonlyMap<string, Money>,
  capitalGainsByMember?: ReadonlyMap<string, Money>,
): HouseholdTaxEstimate {
  const incomeByMember = new Map<string, MemberIncome>()
  const memberOrder: string[] = []
  const seen = new Set<string>()
  const note = (memberId: string): MemberIncome => {
    if (!seen.has(memberId)) {
      seen.add(memberId)
      memberOrder.push(memberId)
    }
    let bucket = incomeByMember.get(memberId)
    if (!bucket) {
      bucket = { salaryOrWagesCents: 0, otherCents: 0, oneOffs: [] }
      incomeByMember.set(memberId, bucket)
    }
    return bucket
  }

  for (const income of incomes) {
    const bucket = note(income.memberId)
    // A one-off has no cadence and no effective window: it is held back for the
    // split, which needs the member's whole recurring income to measure the
    // whole-of-income cap against.
    if (income.paidOn !== undefined) {
      bucket.oneOffs.push(income)
      continue
    }
    // Prorate the steady-rate annual gross by the share of the financial year the
    // income is active, so income that starts, ends, or changes mid-year (a pay
    // rise modelled as two dated inflows) contributes only its part-year amount.
    const activeFraction = activeFractionOfFinancialYear(
      income.startsOn,
      income.endsOn,
      config.financialYear,
    )
    const annual = Math.round(annualGrossCents(income) * activeFraction)
    if (income.type === 'other') {
      bucket.otherCents += annual
    } else {
      bucket.salaryOrWagesCents += annual
    }
  }

  const profileByMember = new Map(profiles.map((profile) => [profile.memberId, profile]))
  for (const profile of profiles) note(profile.memberId)

  // Pass 1: build each member's input and a first-pass breakdown, so every
  // member's surcharge income is known before the household surcharge is assessed.
  const contexts = memberOrder.map((memberId) => {
    // Every id in `memberOrder` was appended by `note()`, which always writes an
    // `incomeByMember` bucket in the same call, so the fallback is unreachable.
    /* v8 ignore next */
    const bucket = incomeByMember.get(memberId) ?? {
      salaryOrWagesCents: 0,
      otherCents: 0,
      oneOffs: [],
    }
    const profile = profileByMember.get(memberId) ?? { memberId, ...DEFAULT_PROFILE }
    const concessionalCents = concessionalByMember?.get(memberId) ?? 0
    const deductionsCents = deductionsByMember?.get(memberId) ?? 0
    const capitalGainCents = capitalGainsByMember?.get(memberId) ?? 0
    // The whole-of-income cap is measured against the member's other TAXABLE income,
    // so the recurring gross is taken net of their deductions and concessional super
    // exactly as `taxableIncome` takes it.
    const recurringTaxableIncomeCents = Math.max(
      0,
      bucket.salaryOrWagesCents + bucket.otherCents - deductionsCents - concessionalCents,
    )
    const oneOffs = splitOneOffsForMember(bucket.oneOffs, recurringTaxableIncomeCents, config)
    const input: TaxInput = {
      assessableIncome: {
        salaryOrWagesCents: bucket.salaryOrWagesCents,
        businessCents: 0,
        investmentCents: 0,
        otherCents: bucket.otherCents,
        employmentTerminationCents: oneOffs.assessableCents,
        netCapitalGainCents: capitalGainCents,
      },
      deductionsCents,
      residency: profile.residency,
      privateHospitalCover: profile.privateHospitalCover,
      helpDebtCents: profile.helpDebtCents,
      paygWithheldCents: paygWithheldByMember?.get(memberId) ?? 0,
      concessionalContributionsCents: concessionalCents,
      oneOffConcessions: oneOffs.concessions,
    }
    return {
      memberId,
      bucket,
      profile,
      concessionalCents,
      deductionsCents,
      capitalGainCents,
      oneOffs,
      input,
      firstPass: computeTax(input, config),
    }
  })

  // The Medicare levy surcharge is a household assessment: the tier rate is chosen
  // by combined surcharge income against the family thresholds, and each member
  // pays their own income at that rate unless they hold private hospital cover. The
  // live estimate assumes no dependent children (there is no persisted field); the
  // Tax tab's what-if panel explores other counts.
  const familySurcharge = familyMedicareLevySurcharge(
    contexts.map((context) => ({
      incomeForSurchargeCents: context.firstPass.incomeForSurchargeCents,
      hasPrivateHospitalCover: context.profile.privateHospitalCover,
    })),
    0,
    config,
  )

  // Pass 2: re-run each member with the family-assessed surcharge injected, so the
  // surcharge line and total liability reflect the combined-income assessment.
  const members = contexts.map((context, index) => {
    const {
      memberId,
      bucket,
      concessionalCents,
      deductionsCents,
      capitalGainCents,
      oneOffs,
      input,
    } = context
    const perMemberSurchargeCents = familySurcharge.perMemberSurchargeCents[index]
    const assessedInput: TaxInput = {
      ...input,
      ...(perMemberSurchargeCents !== undefined && {
        medicareLevySurchargeCentsOverride: perMemberSurchargeCents,
      }),
    }
    const breakdown = computeTax(assessedInput, config)
    // The same member without their net capital gain, then without their one-offs
    // as well, so the tax each adds is a difference of liabilities rather than a
    // marginal rate guessed at. The family-assessed surcharge is carried on every
    // side, holding it constant across them. The gain is stripped first, so the
    // one-offs' tax is measured on the recurring-plus-one-off base and the three
    // liabilities telescope: recurring + one-offs + gain = the full liability.
    const withoutGain = computeTax(
      {
        ...assessedInput,
        assessableIncome: { ...input.assessableIncome, netCapitalGainCents: 0 },
      },
      config,
    )
    const withoutOneOffs = computeTax(
      {
        ...assessedInput,
        assessableIncome: {
          ...input.assessableIncome,
          employmentTerminationCents: 0,
          netCapitalGainCents: 0,
        },
        oneOffConcessions: [],
      },
      config,
    )
    const annualGross =
      bucket.salaryOrWagesCents + bucket.otherCents + oneOffs.grossCents + capitalGainCents
    const annualTax = breakdown.totalLiabilityCents
    // After-tax cash excludes concessional super (diverted from cash to the fund).
    const annualAfterTax = annualGross - concessionalCents - annualTax
    // What of the concessional super lands in the fund after the 15% contributions
    // tax — the amount actually saved, not the pre-tax amount diverted from cash.
    const netConcessionalCents = Math.round(
      concessionalCents * (1 - config.super.contributionsTaxRate),
    )
    const capitalGainTax = annualTax - withoutGain.totalLiabilityCents
    const oneOffTax = withoutGain.totalLiabilityCents - withoutOneOffs.totalLiabilityCents
    const annualOneOffAfterTax = oneOffs.grossCents - oneOffTax
    const capitalGainAfterTax = capitalGainCents - capitalGainTax
    // The per-period figures fund the budget, so they are derived from the year NET
    // of one-off money: what lands once has no recurring share to plan against.
    const gross = periodAmountsFromAnnual(annualGross - oneOffs.grossCents - capitalGainCents)
    const tax = periodAmountsFromAnnual(annualTax - oneOffTax - capitalGainTax)
    const afterTax = periodAmountsFromAnnual(
      annualAfterTax - annualOneOffAfterTax - capitalGainAfterTax,
    )
    return {
      memberId,
      annualGrossCents: annualGross,
      annualConcessionalContributionsCents: concessionalCents,
      annualNetConcessionalSuperCents: netConcessionalCents,
      annualDeductionsCents: deductionsCents,
      annualTaxCents: annualTax,
      annualAfterTaxCents: annualAfterTax,
      annualOneOffGrossCents: oneOffs.grossCents,
      annualOneOffAfterTaxCents: annualOneOffAfterTax,
      annualNetCapitalGainCents: capitalGainCents,
      annualCapitalGainTaxCents: capitalGainTax,
      weeklyGrossCents: gross.weeklyCents,
      weeklyTaxCents: tax.weeklyCents,
      weeklyAfterTaxCents: afterTax.weeklyCents,
      fortnightlyGrossCents: gross.fortnightlyCents,
      fortnightlyTaxCents: tax.fortnightlyCents,
      fortnightlyAfterTaxCents: afterTax.fortnightlyCents,
      monthlyGrossCents: gross.monthlyCents,
      monthlyTaxCents: tax.monthlyCents,
      monthlyAfterTaxCents: afterTax.monthlyCents,
      breakdown,
      input,
    } satisfies MemberTaxEstimate
  })

  const sum = (pick: (member: MemberTaxEstimate) => Money): Money =>
    members.reduce((total, member) => total + pick(member), 0)

  return {
    members,
    annualGrossCents: sum((member) => member.annualGrossCents),
    annualConcessionalContributionsCents: sum(
      (member) => member.annualConcessionalContributionsCents,
    ),
    annualNetConcessionalSuperCents: sum((member) => member.annualNetConcessionalSuperCents),
    annualDeductionsCents: sum((member) => member.annualDeductionsCents),
    annualTaxCents: sum((member) => member.annualTaxCents),
    annualAfterTaxCents: sum((member) => member.annualAfterTaxCents),
    annualOneOffGrossCents: sum((member) => member.annualOneOffGrossCents),
    annualOneOffAfterTaxCents: sum((member) => member.annualOneOffAfterTaxCents),
    annualNetCapitalGainCents: sum((member) => member.annualNetCapitalGainCents),
    annualCapitalGainTaxCents: sum((member) => member.annualCapitalGainTaxCents),
    weeklyGrossCents: sum((member) => member.weeklyGrossCents),
    fortnightlyGrossCents: sum((member) => member.fortnightlyGrossCents),
    monthlyGrossCents: sum((member) => member.monthlyGrossCents),
    weeklyTaxCents: sum((member) => member.weeklyTaxCents),
    fortnightlyTaxCents: sum((member) => member.fortnightlyTaxCents),
    monthlyTaxCents: sum((member) => member.monthlyTaxCents),
    weeklyAfterTaxCents: sum((member) => member.weeklyAfterTaxCents),
    fortnightlyAfterTaxCents: sum((member) => member.fortnightlyAfterTaxCents),
    monthlyAfterTaxCents: sum((member) => member.monthlyAfterTaxCents),
  }
}
