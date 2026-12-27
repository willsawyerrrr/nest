import { isBudgetLineActive, localIsoDate } from '@nest/plan'
import type { BudgetLine } from '../hooks/useBudgetLines'
import type { MemberAllowance } from '../hooks/useMemberAllowances'
import type { Member } from '../hooks/useMembers'
import { ALLOWANCE_SOLE_MEMBER, allowanceName, SOLE_MEMBER_ALLOWANCE } from './allowances'
import { BUDGET_GROUPS } from './budgetGroups'
import type { Tables } from './database.types'
import { isManagedInUp } from './managedInUp'
import {
  spendTarget,
  targetKey,
  type SpendResolutionReason,
  type SpendTarget,
  type SpendTargetColumns,
} from './spend'
import type { ReviewTransaction } from './transactionReview'

export const NOT_BUDGETED = 'Not budgeted'

/** The lines, allowances and members spend targets are named and listed from, as the signed-in member sees them. */
export interface SpendTargets {
  /** Every budget line, retired and not yet started included. */
  lines: readonly BudgetLine[]
  allowances: readonly MemberAllowance[]
  members: readonly Member[]
  currentMemberId: string | null
}

/** `Groceries`, `Your allowance`, `Ada’s allowance` or `Not budgeted`. */
export function targetName(targets: SpendTargets, target: SpendTarget): string {
  switch (target.kind) {
    case 'budget_line':
      return targets.lines.find((line) => line.id === target.id)?.name ?? 'A budget item'
    case 'allowance':
      return target.id === targets.currentMemberId
        ? 'Your allowance'
        : allowanceName(targets.members.find((m) => m.id === target.id)?.name ?? 'A member')
    case 'not_budgeted':
      return NOT_BUDGETED
  }
}

export interface SpendChoice {
  target: SpendTarget
  name: string
}

export interface SpendChoiceSection {
  title: string
  choices: SpendChoice[]
}

function isLive(line: BudgetLine, day: string): boolean {
  return isBudgetLineActive({ startsOn: line.starts_on, retiredOn: line.retired_on }, day)
}

/**
 * The targets a transaction posted on local day `day` may be sent to: each
 * group's items live that day (bar those managed in Up), the member's own allowance, and Not budgeted.
 */
export function spendChoices(targets: SpendTargets, day: string): SpendChoiceSection[] {
  const groups = BUDGET_GROUPS.flatMap(({ value, label }) => {
    const live = targets.lines
      .filter((line) => line.line_group === value && !isManagedInUp(line) && isLive(line, day))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    return live.length === 0
      ? []
      : [
          {
            title: label,
            choices: live.map((line) => ({
              target: { kind: 'budget_line', id: line.id } as const,
              name: line.name,
            })),
          },
        ]
  })
  const own = targets.currentMemberId
  const other: SpendChoice[] = []
  if (own !== null && targets.allowances.some((allowance) => allowance.member_id === own)) {
    const target: SpendTarget = { kind: 'allowance', id: own }
    other.push({ target, name: targetName(targets, target) })
  }
  other.push({ target: { kind: 'not_budgeted' }, name: NOT_BUDGETED })
  return [...groups, { title: 'Other', choices: other }]
}

/** Whether two targets are the same; null matches only null. */
export function sameTarget(a: SpendTarget | null, b: SpendTarget | null): boolean {
  return a !== null && b !== null ? targetKey(a) === targetKey(b) : a === b
}

/** One row of `spend_resolution`: where one transaction (or one part of it) counts, and why. */
export type SpendResolutionRow = SpendTargetColumns & {
  transaction_id: string
  status: string
  reason: SpendResolutionReason
}

/** What a transaction's payee prompts: a new payee, or a suggested rule. */
export type PayeePrompt =
  | { kind: 'new_payee'; payee: string }
  | { kind: 'suggest_rule'; payee: string; target: SpendTarget; name: string; count: number }

/** Where a transaction counts, why, and where else it may be sent. */
export interface CountsToward {
  /** The target's name, or `Split` across several. */
  name: string
  /** `Chosen by hand`, `By a rule`, `Matches the item’s details`, `Suggested` or `By default`. */
  reason: string
  pending: boolean
  /** Whether a member's choice placed it, so it can return to automatic. */
  isChosen: boolean
  current: SpendTarget | null
  choices: SpendChoiceSection[]
  /** The transaction's local posting day. */
  postedOn: string
  prompt: PayeePrompt | null
}

/** The copy for why a transaction counts where it does. */
export function resolutionReason(reason: SpendResolutionReason): string {
  switch (reason) {
    case 'member_choice':
      return 'Chosen by hand'
    case 'confirmed_suggestion':
      return 'Confirmed suggestion'
    case 'rule':
      return 'By a rule'
    case 'item_details':
      return 'Matches the item’s details'
    case 'suggestion':
      return 'Suggested'
    case 'default':
      return 'By default'
  }
}

/**
 * Where `transaction` counts from its resolution rows, in the household's
 * `timeZone`; null when none, as for a transfer or income, which count toward nothing.
 */
export function countsToward(
  transaction: Pick<ReviewTransaction, 'posted_at'>,
  resolution: readonly SpendResolutionRow[],
  targets: SpendTargets,
  timeZone: string,
): CountsToward | null {
  const first = resolution[0]
  if (first === undefined) {
    return null
  }
  const single = resolution.length === 1 ? spendTarget(first) : null
  const postedOn = localIsoDate(new Date(transaction.posted_at), timeZone)
  return {
    name: resolution.length > 1 ? 'Split' : single ? targetName(targets, single) : NOT_BUDGETED,
    reason: resolutionReason(first.reason),
    pending: first.status === 'pending',
    isChosen: first.reason === 'member_choice' || first.reason === 'confirmed_suggestion',
    current: single,
    choices: spendChoices(targets, postedOn),
    postedOn,
    prompt: null,
  }
}

/** `Counts toward Groceries`. */
export function countsTowardSummary(counts: CountsToward): string {
  return `Counts toward ${counts.name}`
}

/** `By a rule · Counts while pending`. */
export function countsTowardDetail(counts: CountsToward): string {
  return counts.pending ? `${counts.reason} · Counts while pending` : counts.reason
}

/** The stable code a database refusal raises as its message, or null. */
export function refusalCode(error: unknown): string | null {
  const message =
    typeof error === 'object' && error !== null && 'message' in error ? error.message : null
  return typeof message === 'string' && /^[a-z_]+$/.test(message) ? message : null
}

/** The fixed copy a refused Counts toward choice shows. */
export function countsTowardFailure(error: unknown): string {
  switch (refusalCode(error)) {
    case 'spend_target_inactive':
      return 'That item isn’t live on the day this was paid. Pick another.'
    case 'spend_target_invalid':
      return 'Spend can’t be sent there. Pick another.'
    case 'transaction_not_spend':
      return 'This transaction isn’t spend, so it counts toward nothing.'
    case ALLOWANCE_SOLE_MEMBER:
      return SOLE_MEMBER_ALLOWANCE
    default:
      return 'Could not save where this counts. Please try again.'
  }
}

/** The fixed copy a refused payee rule shows. */
export function payeeRuleFailure(error: unknown): string {
  switch (refusalCode(error)) {
    case 'spend_rule_apply_from_future':
      return 'Pick today or an earlier day.'
    case 'spend_target_invalid':
      return 'Spend cannot be sent there.'
    case 'spend_target_inactive':
      return 'This item has stopped by that day.'
    case ALLOWANCE_SOLE_MEMBER:
      return SOLE_MEMBER_ALLOWANCE
    default:
      return 'Could not save this rule. Please try again.'
  }
}

/** A transaction's payee: its description trimmed; null for an unnamed one. */
export function payeeName(description: string): string | null {
  const trimmed = description.trim()
  return trimmed === '' ? null : trimmed
}

/** The key payees group and compare by: trimmed and lower-cased, as a "Payee is" rule compares. */
export function payeeKey(description: string): string | null {
  return payeeName(description)?.toLowerCase() ?? null
}

/** A live rule as `current_spend_rules` lists it. */
export type CurrentSpendRule = Tables<'current_spend_rules'>

/** The transaction fields a rule's conditions read. */
export type RuleMatchable = Pick<
  ReviewTransaction,
  | 'description'
  | 'amount_cents'
  | 'external_category'
  | 'account_id'
  | 'covered_from_account_id'
  | 'up_message'
  | 'up_note'
  | 'notes'
>

/**
 * Whether `transaction` meets every condition `rule` sets, as `spend_resolution`
 * tests it: text ignoring case, amounts against the absolute amount, and
 * accounts against the saver Up covered it from, else its own account.
 */
export function ruleMatches(rule: CurrentSpendRule, transaction: RuleMatchable): boolean {
  const amount = Math.abs(transaction.amount_cents)
  if (rule.description_pattern !== null) {
    const description = transaction.description.toLowerCase()
    const pattern = rule.description_pattern.toLowerCase()
    const hit =
      rule.description_match === 'equals'
        ? description.trim() === pattern
        : description.includes(pattern)
    if (!hit) {
      return false
    }
  }
  if (
    rule.up_category_ids !== null &&
    !rule.up_category_ids.includes(transaction.external_category ?? '')
  ) {
    return false
  }
  if (
    rule.account_ids !== null &&
    !rule.account_ids.includes(transaction.covered_from_account_id ?? transaction.account_id)
  ) {
    return false
  }
  if (rule.amount_cents !== null && amount !== rule.amount_cents) {
    return false
  }
  if (rule.amount_min_cents !== null && amount < rule.amount_min_cents) {
    return false
  }
  if (rule.amount_max_cents !== null && amount > rule.amount_max_cents) {
    return false
  }
  if (rule.text_pattern !== null) {
    const pattern = rule.text_pattern.toLowerCase()
    const texts = [transaction.up_message, transaction.up_note, transaction.notes]
    if (!texts.some((text) => text?.toLowerCase().includes(pattern))) {
      return false
    }
  }
  return true
}

/** One row of `payee_spend_choices`: how many of a payee's transactions members sent to one target. */
export type PayeeChoiceRow = SpendTargetColumns & { payee: string; choice_count: number }

/** A suggested rule: members keep sending a payee to one target. */
export interface RuleSuggestion {
  target: SpendTarget
  name: string
  count: number
}

/** The member choices made per payee, the live rules and the suggestions set aside. */
export interface PayeeHistory {
  choices: readonly PayeeChoiceRow[]
  rules: readonly CurrentSpendRule[]
  dismissed: ReadonlySet<string>
}

/** How many consistent choices for a payee suggest making it a rule. */
export const SUGGEST_AFTER = 3

/** How a set-aside suggestion is remembered: the payee key and its target. */
export function dismissalKey(key: string, target: SpendTarget): string {
  return `${key}|${target.kind}:${target.kind === 'not_budgeted' ? '' : target.id}`
}

/**
 * The rule members' choices suggest for the payee `key`, or null: every choice
 * for it went to one target, at least {@link SUGGEST_AFTER} times, not set
 * aside, and that target live on local day `today`.
 */
export function ruleSuggestion(
  history: PayeeHistory,
  key: string,
  targets: SpendTargets,
  today: string,
): RuleSuggestion | null {
  const mine = history.choices.filter((choice) => choice.payee === key)
  const targetsChosen = mine.map(spendTarget)
  const target = targetsChosen[0] ?? null
  if (target === null || !targetsChosen.every((chosen) => sameTarget(chosen, target))) {
    return null
  }
  const count = mine.reduce((sum, choice) => sum + choice.choice_count, 0)
  if (count < SUGGEST_AFTER || history.dismissed.has(dismissalKey(key, target))) {
    return null
  }
  if (target.kind === 'budget_line') {
    const line = targets.lines.find((candidate) => candidate.id === target.id)
    if (!line || !isLive(line, today)) {
      return null
    }
  }
  return { target, name: targetName(targets, target), count }
}

/**
 * The prompt `transaction` raises, resolved for `reason`, or null: a payee no
 * rule catches that no member has placed before is new (while it still counts
 * automatically), and one members keep sending to one target suggests a rule.
 */
export function payeePrompt(
  history: PayeeHistory,
  transaction: RuleMatchable,
  reason: SpendResolutionReason,
  targets: SpendTargets,
  today: string,
): PayeePrompt | null {
  const payee = payeeName(transaction.description)
  if (payee === null || history.rules.some((rule) => ruleMatches(rule, transaction))) {
    return null
  }
  const key = payee.toLowerCase()
  if (!history.choices.some((choice) => choice.payee === key)) {
    return reason === 'default' || reason === 'suggestion' ? { kind: 'new_payee', payee } : null
  }
  const suggestion = ruleSuggestion(history, key, targets, today)
  return suggestion && { kind: 'suggest_rule', payee, ...suggestion }
}

/**
 * Where each of `transactions` counts, keyed by transaction id, from
 * `resolutions`, each with the prompt its payee's `history` raises on local day
 * `today`; no prompts without a history.
 */
export function countsTowardById(
  transactions: readonly ReviewTransaction[],
  resolutions: readonly SpendResolutionRow[],
  targets: SpendTargets,
  timeZone: string,
  history: PayeeHistory | null,
  today: string,
): Map<string, CountsToward> {
  const result = new Map<string, CountsToward>()
  for (const transaction of transactions) {
    const rows = resolutions.filter((row) => row.transaction_id === transaction.id)
    const counts = countsToward(transaction, rows, targets, timeZone)
    if (counts === null) {
      continue
    }
    if (history !== null) {
      counts.prompt = payeePrompt(history, transaction, rows[0]!.reason, targets, today)
    }
    result.set(transaction.id, counts)
  }
  return result
}

/** `You’ve sent Woolworths to Groceries 3 times. Always send it there?` */
export function suggestionText(payee: string, name: string, count: number): string {
  return `You’ve sent ${payee} to ${name} ${count} times. Always send it there?`
}

/** What a member does from a Counts toward picker. */
export type SpendChoiceAction =
  /** Sends the transaction to the target as their choice; null returns it to automatic. */
  | { kind: 'choose'; target: SpendTarget | null }
  /** Makes a rule sending `payee` to `target`, from now or local day `applyFrom`. */
  | { kind: 'make_rule'; payee: string; target: SpendTarget; applyFrom: string | null }
  /** Sets aside the suggestion to send `payee` to `target`. */
  | { kind: 'dismiss_suggestion'; payee: string; target: SpendTarget }

/** Where a set-aside suggestion is kept in this browser. */
const DISMISSALS_KEY = 'dismissedRuleSuggestions'

/** The rule suggestions set aside in this browser; none when storage is unavailable. */
export function readDismissals(): Set<string> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(DISMISSALS_KEY) ?? '[]')
    return new Set(
      Array.isArray(stored) ? stored.filter((key): key is string => typeof key === 'string') : [],
    )
  } catch {
    return new Set()
  }
}

/** Sets aside the suggestion to send `payee` to `target` in this browser. */
export function dismissSuggestion(payee: string, target: SpendTarget): void {
  const key = payeeKey(payee)
  if (key === null) {
    return
  }
  const all = readDismissals().add(dismissalKey(key, target))
  try {
    localStorage.setItem(DISMISSALS_KEY, JSON.stringify([...all].sort()))
  } catch {
    // Storage can be blocked; the suggestion then returns on the next load.
  }
}

/** The arguments `create_spend_rule` takes for a rule catching exactly `payee`. */
export function payeeRuleParams(payee: string, target: SpendTarget, applyFrom: string | null) {
  return {
    p_target_kind: target.kind,
    ...(target.kind === 'budget_line' && { p_budget_line_id: target.id }),
    ...(target.kind === 'allowance' && { p_allowance_member_id: target.id }),
    p_description_pattern: payee,
    p_description_match: 'equals' as const,
    ...(applyFrom !== null && { p_apply_from: applyFrom }),
  }
}

/** The arguments `set_transaction_spend_target` takes. */
export function spendTargetParams(transactionId: string, target: SpendTarget) {
  return {
    p_transaction_id: transactionId,
    p_target_kind: target.kind,
    ...(target.kind === 'budget_line' && { p_budget_line_id: target.id }),
    ...(target.kind === 'allowance' && { p_allowance_member_id: target.id }),
  }
}
