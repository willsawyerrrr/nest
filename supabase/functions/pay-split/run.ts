/**
 * The `pay-split` flow with its I/O injected, so the shape — resolve the
 * caller's household, load the routing rows, derive each account's recommended
 * split — is unit-tested without a database. `index.ts` wires the
 * real service-role reads.
 *
 * It answers "how does my pay split": the same recommendation the PWA Splits tab
 * shows, computed by the shared `@nest/plan` routing (`assignmentsByAccount`,
 * `isRecommendedSplitAccount`, `roundCentsUpToStep`) from the household's budget
 * lines, goals, allowances, and pay account.
 */

import {
  amountIn,
  type AssignableAllowance,
  type AssignableLine,
  assignmentsByAccount,
  budgetedAllowances,
  type BudgetGroup,
  type Frequency,
  isBudgetLineActive,
  isRecommendedSplitAccount,
  nextPay,
  type PayCycle,
  type PayCycleInflow,
  type PlanPeriod,
  roundCentsUpToStep,
} from '@nest/plan'
import type { CallerError } from '../_shared/caller.ts'

/** Pay splits are typed into a bank's app in round figures, so each is rounded up to the nearest $5. */
const ROUND_STEP_CENTS = 5_00

/** The `budget_line` columns this reads. */
export interface BudgetLineRow {
  id: string
  name: string
  line_group: BudgetGroup
  amount_cents: number
  frequency: Frequency
  interval_count: number | null
  goal_id: string | null
  managed_by?: string | null
  destination_account_id: string | null
  allowance_member_id: string | null
  /** The item's first local day; absent ⇒ always started. */
  starts_on?: string | null
  /** The first local day the item no longer applies; absent ⇒ live. */
  retired_on?: string | null
}

/** The `savings_goal` columns this reads. */
export interface GoalRow {
  id: string
  linked_account_id: string | null
}

/** The `member_allowance` columns this reads. */
export interface AllowanceRow {
  member_id: string
  amount_cents: number
  frequency: Frequency
  interval_count: number | null
  destination_account_id: string | null
}

/** The `members` columns this reads. */
export interface MemberRow {
  id: string
  name: string
}

/** The `accounts` columns this reads. */
export interface AccountRow {
  id: string
  name: string
  source: string
  type: string
}

/** Everything the routing reads for one household. */
export interface PaySplitRows {
  budgetLines: readonly BudgetLineRow[]
  goals: readonly GoalRow[]
  allowances: readonly AllowanceRow[]
  members: readonly MemberRow[]
  accounts: readonly AccountRow[]
  /** The account the household's pay lands in, or `null` when none is designated. */
  payAccountId: string | null
  /** The household's local day; only budget lines active for its next pay route. Absent ⇒ every line. */
  today?: string
  /** The household's pay cycle history; none ⇒ fortnightly. */
  payCycles?: readonly PayCycle[]
  /** The household's inflows, which an unanchored cycle takes its payday from. */
  inflows?: readonly PayCycleInflow[]
}

/** One account's figures in the response. */
export interface PaySplitAccount {
  accountId: string
  /** The account's name with any leading emoji stripped. */
  name: string
  /** The fortnightly amount, rounded up to the nearest $5. */
  fortnightlyCents: number
  /** The amount for one pay cycle, rounded up to the nearest $5 on its own. */
  cycleCents: number
}

/** The `pay-split` response body. */
export interface PaySplitBody {
  /** The household's pay cycle, which every `cycleCents` is for. */
  cadence: PlanPeriod
  /** Whether the household has designated the account its pay lands in. */
  hasPayAccount: boolean
  /** The recommended transfers out of the pay account, by name. */
  splits: PaySplitAccount[]
  /** The fortnightly sum of `splits`. */
  totalCents: number
  /** The sum of `splits` for one pay cycle. */
  totalCycleCents: number
  /** Routed accounts whose amount stays put (the pay account, or spending accounts until one is designated). */
  stays: PaySplitAccount[]
  /** The fortnightly total of budget items not yet routed to an account. */
  unassignedFortnightlyCents: number
  /** The same total for one pay cycle. */
  unassignedCycleCents: number
}

/** A leading emoji (an Up account icon) with its optional joiners and modifiers. */
const LEADING_EMOJI =
  /^(?:\p{Extended_Pictographic}(?:\u{FE0F}|\u{200D}\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}])*)/u

/** An account name with any leading emoji stripped; an emoji-only name is kept whole. */
export function accountLabel(name: string): string {
  const trimmed = name.trim()
  const match = trimmed.match(LEADING_EMOJI)
  if (!match) {
    return trimmed
  }
  const label = trimmed.slice(match[0].length).trim()
  return label === '' ? trimmed : label
}

/** Shapes the household's rows into the splits recommended for its next pay, mirroring the Splits tab. */
export function shapePaySplit(rows: PaySplitRows): PaySplitBody {
  if (rows.today === undefined) return paySplitOn(rows, undefined, 'fortnightly')
  const { day, cadence } = nextPay(rows.payCycles ?? [], rows.inflows ?? [], rows.today)
  return paySplitOn(rows, day, cadence)
}

/** The splits the plan in force on local day `day` calls for, each `cycle` figure for one `cadence`. */
export function paySplitOn(
  rows: Omit<PaySplitRows, 'today' | 'payCycles' | 'inflows'>,
  day: string | undefined,
  cadence: PlanPeriod,
): PaySplitBody {
  const active = day === undefined
    ? rows.budgetLines
    : rows.budgetLines.filter((line) =>
      isBudgetLineActive(
        { startsOn: line.starts_on ?? null, retiredOn: line.retired_on ?? null },
        day,
      )
    )
  // Up moves a Maybuy's instalments itself, so no split funds them.
  const lines: AssignableLine[] = active.filter((line) => line.managed_by == null).map((line) => ({
    id: line.id,
    name: line.name,
    group: line.line_group,
    amountCents: line.amount_cents,
    frequency: line.frequency,
    ...(line.interval_count != null && { interval: line.interval_count }),
    goalId: line.goal_id,
    destinationAccountId: line.destination_account_id,
    allowanceMemberId: line.allowance_member_id,
  }))
  const allowances: AssignableAllowance[] = budgetedAllowances(rows.allowances, rows.members.length)
    .flatMap((row) => {
      const member = rows.members.find((candidate) => candidate.id === row.member_id)
      return member
        ? [{
          memberId: row.member_id,
          amountCents: row.amount_cents,
          frequency: row.frequency,
          ...(row.interval_count != null && { interval: row.interval_count }),
          name: `${member.name}’s allowance`,
          destinationAccountId: row.destination_account_id,
        }]
        : []
    })
  const { amountsByAccount, unassigned } = assignmentsByAccount(
    lines,
    rows.goals.map((goal) => ({ id: goal.id, linkedAccountId: goal.linked_account_id })),
    allowances,
  )

  const accountById = new Map(rows.accounts.map((account) => [account.id, account]))
  const hasPayAccount = rows.payAccountId !== null
  const splits: PaySplitAccount[] = []
  const stays: PaySplitAccount[] = []
  for (const [accountId, amounts] of Object.entries(amountsByAccount)) {
    const account = accountById.get(accountId)
    if (!account) {
      continue
    }
    const entry = {
      accountId,
      name: accountLabel(account.name),
      fortnightlyCents: roundCentsUpToStep(amounts.fortnightlyCents, ROUND_STEP_CENTS),
      cycleCents: roundCentsUpToStep(amountIn(amounts, cadence), ROUND_STEP_CENTS),
    }
    const recommended = isRecommendedSplitAccount(
      {
        isPayAccount: accountId === rows.payAccountId,
        isSaver: account.source !== 'manual' && account.type === 'savings',
      },
      hasPayAccount,
    )
    ;(recommended ? splits : stays).push(entry)
  }
  const byName = (a: PaySplitAccount, b: PaySplitAccount) => a.name.localeCompare(b.name)
  splits.sort(byName)
  stays.sort(byName)

  return {
    cadence,
    hasPayAccount,
    splits,
    totalCents: splits.reduce((total, split) => total + split.fortnightlyCents, 0),
    totalCycleCents: splits.reduce((total, split) => total + split.cycleCents, 0),
    stays,
    unassignedFortnightlyCents: unassigned.fortnightlyCents,
    unassignedCycleCents: amountIn(unassigned, cadence),
  }
}

export interface PaySplitDeps {
  /** Resolves the caller's household from their JWT, or the error to return. */
  resolveHousehold: () => Promise<{ householdId: string } | { error: CallerError }>
  /** Loads the household's routing rows. */
  loadRows: (householdId: string) => Promise<PaySplitRows>
}

export interface PaySplitResult {
  status: number
  body: unknown
}

export async function runPaySplit(deps: PaySplitDeps): Promise<PaySplitResult> {
  const resolved = await deps.resolveHousehold()
  if ('error' in resolved) {
    return { status: resolved.error.status, body: { error: resolved.error.message } }
  }
  return { status: 200, body: shapePaySplit(await deps.loadRows(resolved.householdId)) }
}
