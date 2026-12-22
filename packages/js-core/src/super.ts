import {
  assessableByMemberFromInflows,
  grossByMemberFromInflows,
  netAnnualSuperContributionByMember,
  superCapSummaryByMember,
  type InflowRow,
  type MemberIdRow,
  type SuperCapSummary,
  type SuperContributionRow,
  type SuperProfileRow,
} from '@nest/household'
import {
  accruedBalanceCents,
  ageOn,
  DEFAULT_ASSUMPTIONS,
  projectSuperBalance,
  toProjectionInput,
  yearsToRetirement,
  type RetirementAssumptions,
} from '@nest/plan'
import { configsByYear, financialYearInTimeZone, FY2027_CONFIG } from '@nest/tax'

/** A member's super balance as last confirmed, from their linked account. */
export interface SuperBaseline {
  memberId: string
  baselineCents: number
  /** The `YYYY-MM-DD` date the baseline was confirmed; null when it is current. */
  balanceAsOf: string | null
}

/** The input of {@link summariseSuper}. */
export interface SuperInput {
  inflows: InflowRow[]
  profiles: SuperProfileRow[]
  contributions: SuperContributionRow[]
  members: MemberIdRow[]
  baselines: SuperBaseline[]
  /** ISO 8601 instant; it picks the financial year's config and the balances' accrual. */
  now: string
  /** The household's IANA timezone (`households.timezone`), whose local day picks the financial year. */
  timeZone: string
}

/** One member's super figures. */
export interface MemberSuper {
  memberId: string
  /** Cap usage; null for a member with neither a contribution nor a profile. */
  caps: SuperCapSummary | null
  netAnnualContributionCents: number
  /** The baseline plus the contributions accrued since it was confirmed. */
  effectiveBalanceCents: number
}

/**
 * Each member's cap summary, net annual contribution and effective balance at
 * `input.now`, with the preservation age and default assumptions of the
 * financial year containing the household's day.
 */
export function summariseSuper(input: SuperInput) {
  const now = new Date(input.now)
  const config = configsByYear[financialYearInTimeZone(now, input.timeZone)] ?? FY2027_CONFIG
  const memberIds = input.members.map((member) => member.id)
  const gross = grossByMemberFromInflows(input.inflows, config, memberIds)
  const assessable = assessableByMemberFromInflows(input.inflows, config, memberIds)
  const caps = superCapSummaryByMember(
    input.contributions,
    input.profiles,
    gross,
    assessable,
    config,
  )
  const net = netAnnualSuperContributionByMember(input.contributions, gross, assessable, config)
  const members: MemberSuper[] = input.members.map(({ id }) => {
    const baseline = input.baselines.find((candidate) => candidate.memberId === id)
    const netAnnualContributionCents = net.get(id) ?? 0
    return {
      memberId: id,
      caps: caps.get(id) ?? null,
      netAnnualContributionCents,
      effectiveBalanceCents: accruedBalanceCents(
        baseline?.baselineCents ?? 0,
        baseline?.balanceAsOf ?? null,
        netAnnualContributionCents,
        now,
      ),
    }
  })
  return {
    preservationAge: config.super.preservationAge,
    defaultAssumptions: DEFAULT_ASSUMPTIONS,
    members,
  }
}

/** The input of {@link projectSuper}: each member's balance, contribution and date of birth. */
export interface SuperProjectionsInput {
  entries: {
    currentBalanceCents: number
    netAnnualContributionCents: number
    /** ISO `YYYY-MM-DD`; null when not recorded. */
    dateOfBirth: string | null
  }[]
  /** The household's local day (ISO `YYYY-MM-DD`), on which the members' ages are taken. */
  today: string
  assumptions: RetirementAssumptions
}

/**
 * Each entry's balance at retirement (nominal and today's dollars) and years to
 * retirement, in input order; null for an entry without a date of birth.
 */
export function projectSuper(input: SuperProjectionsInput) {
  return input.entries.map((entry) => {
    if (entry.dateOfBirth === null) {
      return null
    }
    const age = ageOn(entry.dateOfBirth, input.today)
    const projection = projectSuperBalance(
      toProjectionInput(
        entry.currentBalanceCents,
        entry.netAnnualContributionCents,
        age,
        input.assumptions,
      ),
    )
    return {
      ...projection,
      yearsToRetirement: yearsToRetirement(age, input.assumptions.retirementAge),
    }
  })
}
