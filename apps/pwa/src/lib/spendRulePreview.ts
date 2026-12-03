import { isBudgetLineActive } from '@nest/plan'
import type { BudgetLine } from '../hooks/useBudgetLines'
import { formatIsoDate } from './dates'
import { spendTarget, type SpendTarget } from './spend'
import {
  conditionsMatch,
  PREVIEW_DAYS,
  targetName,
  type CurrentSpendRule,
  type RuleTransaction,
  type SpendResolutionRow,
  type SpendRuleConditions,
  type SpendRuleMove,
  type TargetNames,
} from './spendRules'

/** A recent transaction a draft rule matches, and where it counts now. */
export interface SpendRuleMatch {
  id: string
  title: string
  /** `20 Nov 2026 · now Groceries`. */
  detail: string
  amountCents: number
}

/** `Would count 3 transactions from the last 90 days here`. */
export function matchesHeading(count: number): string {
  return `Would count ${count} transaction${count === 1 ? '' : 's'} from the last ${PREVIEW_DAYS} days here`
}

/** The rules ahead of a draft rule that take some of the spend it matches. */
export interface RulesAhead {
  rules: CurrentSpendRule[]
  /** How many of the window's transactions they take. */
  count: number
}

/** `Rules ahead take 2 transactions it matches:`. */
export function rulesAheadHeading(ahead: RulesAhead): string {
  const who = ahead.rules.length === 1 ? 'A rule ahead takes' : 'Rules ahead take'
  return `${who} ${ahead.count} transaction${ahead.count === 1 ? '' : 's'} it matches:`
}

/** What one target's rule editor reads. */
export interface SpendRulesWindow {
  /** Every live rule the member can see, in the household's order. */
  rules: readonly CurrentSpendRule[]
  /** Every budget line, retired and not yet started included. */
  lines: readonly BudgetLine[]
  /** The transactions posted since the preview window opened, newest first. */
  transactions: readonly RuleTransaction[]
  /** Where each of the window's spend transactions counts. */
  resolutions: readonly SpendResolutionRow[]
  names: TargetNames
  /** The local day a posting time falls on. */
  localDay: (postedAt: string) => string
}

type Claim = { match: SpendRuleMatch } | { ahead: string }

function isActiveOn(line: BudgetLine, day: string): boolean {
  return isBudgetLineActive({ startsOn: line.starts_on, retiredOn: line.retired_on }, day)
}

function claims(
  window: SpendRulesWindow,
  target: SpendTarget,
  conditions: SpendRuleConditions,
  editing: string | null,
  aheadOf: ReadonlySet<string>,
): Claim[] {
  const resolved = new Map<string, SpendResolutionRow[]>()
  for (const row of window.resolutions) {
    resolved.set(row.transaction_id, [...(resolved.get(row.transaction_id) ?? []), row])
  }
  const line =
    target.kind === 'budget_line' ? window.lines.find((row) => row.id === target.id) : undefined
  const current = editing === null ? -1 : window.rules.findIndex((rule) => rule.id === editing)
  const earliest = window.rules.findIndex((rule) => aheadOf.has(rule.id))
  const end = window.rules.length
  const position = Math.min(current < 0 ? end : current, earliest < 0 ? end : earliest)
  const ahead = window.rules.slice(0, position).filter((rule) => rule.id !== editing)
  const edited = current < 0 ? null : window.rules[current]!
  const takes = (rule: CurrentSpendRule, transaction: RuleTransaction, day: string) => {
    if (!conditionsMatch(rule, transaction)) return false
    const ruleLine = rule.budget_line_id
      ? window.lines.find((row) => row.id === rule.budget_line_id)
      : undefined
    return ruleLine ? isActiveOn(ruleLine, day) : true
  }
  return window.transactions.flatMap((transaction): Claim[] => {
    const resolution = resolved.get(transaction.id)
    const now = resolution?.[0]
    if (!resolution || !now || !conditionsMatch(conditions, transaction)) return []
    const day = window.localDay(transaction.posted_at)
    if (line && !isActiveOn(line, day)) return []
    if (
      resolution.some(
        (row) => row.reason === 'member_choice' || row.reason === 'confirmed_suggestion',
      )
    ) {
      return []
    }
    const taker = ahead.find((rule) => takes(rule, transaction, day))
    if (taker) return [{ ahead: taker.id }]
    // A co-member's private rule, unnamed: ahead of a new rule, and of an
    // edited one whose saved conditions it beat.
    if (
      now.reason === 'rule' &&
      now.rule_id === null &&
      (edited ? conditionsMatch(edited, transaction) : true)
    ) {
      return []
    }
    return [
      {
        match: {
          id: transaction.id,
          title: transaction.description || 'Card purchase',
          detail: `${formatIsoDate(day)} · now ${targetName(window.names, spendTarget(now))}`,
          amountCents: transaction.amount_cents,
        },
      },
    ]
  })
}

/**
 * The window's spend transactions `conditions` matches and the rule would take
 * for `target`, newest first, and where each counts now. A transaction a
 * member sent somewhere (a split included) stays put, and one a live rule
 * ahead takes is that rule's: a new rule (`editing` null) goes last in the
 * household's order, and the edited rule keeps its place, unless put just
 * ahead of the earliest of the rules `aheadOf`. A budget item's rule matches
 * only within its lifespan.
 */
export function ruleMatches(
  window: SpendRulesWindow,
  target: SpendTarget,
  conditions: SpendRuleConditions,
  editing: string | null = null,
  aheadOf: ReadonlySet<string> = new Set(),
): SpendRuleMatch[] {
  return claims(window, target, conditions, editing, aheadOf).flatMap((claim) =>
    'match' in claim ? [claim.match] : [],
  )
}

/** The rules ahead of the draft, in the household's order, that take spend `conditions` matches. */
export function rulesAhead(
  window: SpendRulesWindow,
  target: SpendTarget,
  conditions: SpendRuleConditions,
  editing: string | null = null,
): RulesAhead {
  const taken = claims(window, target, conditions, editing, new Set()).flatMap((claim) =>
    'ahead' in claim ? [claim.ahead] : [],
  )
  const ids = new Set(taken)
  return { rules: window.rules.filter((rule) => ids.has(rule.id)), count: taken.length }
}

/** A move's line in the backdate preview: `20 Nov 2026 · Groceries → Rent`. */
export function describeMove(
  names: TargetNames,
  move: SpendRuleMove,
  localDay: (postedAt: string) => string,
): string {
  const from = spendTarget({
    target_kind: move.from_target_kind,
    budget_line_id: move.from_budget_line_id,
    allowance_member_id: move.from_allowance_member_id,
  })
  const to = spendTarget({
    target_kind: move.to_target_kind,
    budget_line_id: move.to_budget_line_id,
    allowance_member_id: move.to_allowance_member_id,
  })
  return `${formatIsoDate(localDay(move.posted_at))} · ${targetName(names, from)} → ${targetName(names, to)}`
}
