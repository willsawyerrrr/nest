import type { BudgetLine } from '../hooks/useBudgetLines'
import { accountLabel } from './accountName'
import { ALLOWANCE_SOLE_MEMBER, allowanceName, SOLE_MEMBER_ALLOWANCE } from './allowances'
import type { Enums } from './database.types'
import { formatIsoDate } from './dates'
import { formatCents } from './money'
import { spendTarget, targetKey, type SpendTarget, type SpendTargetColumns } from './spend'
import type { UpCategory } from './transactionReview'

/** How a rule's payee condition compares. */
export type SpendRuleTextMatch = Enums<'spend_rule_text_match'>

/** A rule's ANDed conditions, as `spend_rule_version` stores them; null leaves one unset. */
export interface SpendRuleConditions {
  description_pattern: string | null
  description_match: SpendRuleTextMatch | null
  up_category_ids: string[] | null
  account_ids: string[] | null
  amount_cents: number | null
  amount_min_cents: number | null
  amount_max_cents: number | null
  text_pattern: string | null
}

export const NO_CONDITIONS: SpendRuleConditions = {
  description_pattern: null,
  description_match: null,
  up_category_ids: null,
  account_ids: null,
  amount_cents: null,
  amount_min_cents: null,
  amount_max_cents: null,
  text_pattern: null,
}

/** One live rule at its current version, as `current_spend_rules` reads it. */
export interface CurrentSpendRule extends SpendTargetColumns, SpendRuleConditions {
  id: string
  sort_order: number
  created_at: string
  /** The earliest posting time the rule applies to. */
  first_valid_from: string | null
}

/** The columns read from `current_spend_rules`. */
export const RULE_COLUMNS =
  'id,target_kind,budget_line_id,allowance_member_id,sort_order,created_at,first_valid_from,description_pattern,description_match,up_category_ids,account_ids,amount_cents,amount_min_cents,amount_max_cents,text_pattern'

/** A budget item's implicit rule from its own details, as `item_spend_rules` reads it. */
export interface ItemSpendRule {
  budget_line_id: string
  description_pattern: string
  amount_min_cents: number
  amount_max_cents: number
  account_id: string | null
  starts_on: string | null
  retired_on: string | null
}

export const ITEM_RULE_COLUMNS =
  'budget_line_id,description_pattern,amount_min_cents,amount_max_cents,account_id,starts_on,retired_on'

/** A transaction as a rule's conditions test it. */
export interface RuleTransaction {
  id: string
  description: string
  amount_cents: number
  posted_at: string
  account_id: string
  covered_from_account_id: string | null
  external_category: string | null
  up_message: string | null
  up_note: string | null
  notes: string | null
}

export const RULE_TRANSACTION_COLUMNS =
  'id,description,amount_cents,posted_at,account_id,covered_from_account_id,external_category,up_message,up_note,notes'

/** One row of `spend_resolution`: where a transaction (or part of it) counts, and why. */
export interface SpendResolutionRow extends SpendTargetColumns {
  transaction_id: string
  reason: Enums<'spend_resolution_reason'>
  rule_id: string | null
}

/** One row of `preview_spend_rule`: a transaction a change would move, from where to where. */
export interface SpendRuleMove {
  transaction_id: string
  posted_at: string
  amount_cents: number
  from_target_kind: SpendTargetColumns['target_kind']
  from_budget_line_id: string | null
  from_allowance_member_id: string | null
  to_target_kind: SpendTargetColumns['target_kind']
  to_budget_line_id: string | null
  to_allowance_member_id: string | null
}

/** How many days back the live preview looks. */
export const PREVIEW_DAYS = 90
/** The most transactions the live preview reads. */
export const PREVIEW_LIMIT = 1000

/** The Rule order page's route. */
export const RULE_ORDER_PATH = '/budget/rules/order'

export const SpendRuleCopy = {
  conditionRequired: 'Set at least one condition.',
  amountInvalid: 'Enter an amount greater than $0.',
  rangeReversed: 'The lowest amount must not be more than the highest.',
  backdateLabel: 'Also apply to earlier transactions',
  backdateDescription:
    'Re-checks everything paid from that day on. Otherwise the change applies to transactions from now.',
  saveFailed: 'Could not save this rule. Please try again.',
  moveFailed: 'Could not reorder the rules. Please try again.',
  orderTitle: 'Rule order',
  orderIntro:
    'Every rule, in the order they’re tried: the first match wins, and a choice made on a transaction beats every rule. A change applies to transactions from now.',
  putAheadLabel: 'Put this rule ahead of them',
  putAheadDescription: 'From now. Earlier transactions keep where they counted.',
  itemRuleTitle: 'From the item’s details',
  householdRulesTitle: 'The household’s rules',
  itemRuleFooter:
    'Built from this item’s name, amount and funding account, so there’s no need to add it as a rule. The household’s rules below win where both match.',
  futureDay: 'Pick today or an earlier day.',
} as const

const REFUSALS: Record<string, string> = {
  spend_rule_condition_required: SpendRuleCopy.conditionRequired,
  spend_rule_amount_invalid: SpendRuleCopy.amountInvalid,
  spend_rule_account_invalid: 'Pick accounts you can see.',
  spend_rule_apply_from_future: SpendRuleCopy.futureDay,
  spend_rule_retired: 'This rule has stopped. Add a new one instead.',
  spend_rule_order_mismatch: 'The rules changed elsewhere. Reload and try again.',
  spend_target_invalid: 'Spend cannot be sent there.',
  spend_target_inactive: 'This item has stopped by that day.',
  [ALLOWANCE_SOLE_MEMBER]: SOLE_MEMBER_ALLOWANCE,
}

/** What a failed rule write says: the fixed copy for a refusal, else `fallback`. */
export function spendRuleFailure(error: unknown, fallback: string = SpendRuleCopy.saveFailed) {
  const { message, code } = (error ?? {}) as { message?: unknown; code?: unknown }
  if (typeof message === 'string' && message in REFUSALS) return REFUSALS[message]!
  return code === 'P0002' ? 'This rule no longer exists.' : fallback
}

/** The conditions a live rule states. */
export function ruleConditions(rule: SpendRuleConditions): SpendRuleConditions {
  return {
    description_pattern: rule.description_pattern,
    description_match: rule.description_match,
    up_category_ids: rule.up_category_ids,
    account_ids: rule.account_ids,
    amount_cents: rule.amount_cents,
    amount_min_cents: rule.amount_min_cents,
    amount_max_cents: rule.amount_max_cents,
    text_pattern: rule.text_pattern,
  }
}

/** An item's implicit rule as an explicit rule states its conditions. */
export function itemRuleConditions(rule: ItemSpendRule): SpendRuleConditions {
  return {
    ...NO_CONDITIONS,
    description_pattern: rule.description_pattern,
    description_match: 'contains',
    account_ids: rule.account_id === null ? null : [rule.account_id],
    amount_min_cents: rule.amount_min_cents,
    amount_max_cents: rule.amount_max_cents,
  }
}

export function sameConditions(a: SpendRuleConditions, b: SpendRuleConditions): boolean {
  return JSON.stringify(ruleConditions(a)) === JSON.stringify(ruleConditions(b))
}

/**
 * Whether `transaction` meets every condition set, as `spend_resolution` tests
 * it: text ignoring case, amounts against the absolute amount, and accounts
 * against the saver Up covered it from, else its own account.
 */
export function conditionsMatch(
  conditions: SpendRuleConditions,
  transaction: RuleTransaction,
): boolean {
  const amount = Math.abs(transaction.amount_cents)
  const pattern = conditions.description_pattern?.toLowerCase()
  if (pattern != null) {
    const description = transaction.description.toLowerCase()
    const hit =
      conditions.description_match === 'equals'
        ? description.trim() === pattern
        : description.includes(pattern)
    if (!hit) return false
  }
  if (
    conditions.up_category_ids &&
    !conditions.up_category_ids.includes(transaction.external_category ?? '')
  ) {
    return false
  }
  if (
    conditions.account_ids &&
    !conditions.account_ids.includes(transaction.covered_from_account_id ?? transaction.account_id)
  ) {
    return false
  }
  if (conditions.amount_cents !== null && amount !== conditions.amount_cents) return false
  if (conditions.amount_min_cents !== null && amount < conditions.amount_min_cents) return false
  if (conditions.amount_max_cents !== null && amount > conditions.amount_max_cents) return false
  const text = conditions.text_pattern?.toLowerCase()
  if (text != null) {
    const texts = [transaction.up_message, transaction.up_note, transaction.notes]
    if (!texts.some((value) => value?.toLowerCase().includes(text))) return false
  }
  return true
}

/** The condition arguments the `spend_rule` RPCs take. */
export interface ConditionArgs {
  p_description_pattern?: string
  p_description_match?: SpendRuleTextMatch
  p_up_category_ids?: string[]
  p_account_ids?: string[]
  p_amount_cents?: number
  p_amount_min_cents?: number
  p_amount_max_cents?: number
  p_text_pattern?: string
}

/** The arguments the `spend_rule` RPCs take for `conditions`; an unset one is left out. */
export function conditionArgs(conditions: SpendRuleConditions): ConditionArgs {
  const args: Record<string, unknown> = {
    p_description_pattern: conditions.description_pattern,
    p_description_match: conditions.description_match,
    p_up_category_ids: conditions.up_category_ids,
    p_account_ids: conditions.account_ids,
    p_amount_cents: conditions.amount_cents,
    p_amount_min_cents: conditions.amount_min_cents,
    p_amount_max_cents: conditions.amount_max_cents,
    p_text_pattern: conditions.text_pattern,
  }
  return Object.fromEntries(Object.entries(args).filter(([, value]) => value !== null))
}

/** The arguments naming `target` on a create or a new rule's preview. */
export function targetArgs(target: SpendTarget): {
  p_target_kind: SpendTarget['kind']
  p_budget_line_id?: string
  p_allowance_member_id?: string
} {
  switch (target.kind) {
    case 'budget_line':
      return { p_target_kind: target.kind, p_budget_line_id: target.id }
    case 'allowance':
      return { p_target_kind: target.kind, p_allowance_member_id: target.id }
    case 'not_budgeted':
      return { p_target_kind: target.kind }
  }
}

/** The backdate argument: `p_apply_from` from local day `applyFrom`, or nothing to apply from now. */
export function applyFromArgs(applyFrom: string | null): { p_apply_from?: string } {
  return applyFrom === null ? {} : { p_apply_from: applyFrom }
}

export const NOT_BUDGETED_NAME = 'Not budgeted'

/** Who can be named: the lines, members and the signed-in member. */
export interface TargetNames {
  lines: readonly Pick<BudgetLine, 'id' | 'name'>[]
  members: readonly { id: string; name: string }[]
  currentMemberId: string | null
}

/** `Groceries`, `Your allowance`, `Ada’s allowance` or `Not budgeted`. */
export function targetName(names: TargetNames, target: SpendTarget | null): string {
  if (target === null) return NOT_BUDGETED_NAME
  switch (target.kind) {
    case 'budget_line':
      return names.lines.find((line) => line.id === target.id)?.name ?? 'A budget item'
    case 'allowance':
      return target.id === names.currentMemberId
        ? 'Your allowance'
        : allowanceName(names.members.find((member) => member.id === target.id)?.name ?? 'A member')
    case 'not_budgeted':
      return NOT_BUDGETED_NAME
  }
}

/** Turns a rule's conditions into words, naming its categories and accounts. */
export interface RuleWords {
  categories: readonly UpCategory[]
  accounts: readonly { id: string | null; name: string | null }[]
}

/** Each account the member can see, by its label. */
export function accountOptions(words: RuleWords): { value: string; label: string }[] {
  return words.accounts.flatMap((account) =>
    account.id && account.name ? [{ value: account.id, label: accountLabel(account.name) }] : [],
  )
}

/** Each condition in words: `Payee contains “Woolworths”`. */
export function describeConditions(words: RuleWords, conditions: SpendRuleConditions): string[] {
  const lines: string[] = []
  if (conditions.description_pattern !== null) {
    const verb = conditions.description_match === 'equals' ? 'is' : 'contains'
    lines.push(`Payee ${verb} “${conditions.description_pattern}”`)
  }
  if (conditions.up_category_ids) {
    const names = conditions.up_category_ids.map(
      (id) => words.categories.find((category) => category.id === id)?.name ?? id,
    )
    lines.push(`Category is ${names.join(', ')}`)
  }
  if (conditions.account_ids) {
    const options = new Map(accountOptions(words).map((option) => [option.value, option.label]))
    lines.push(
      `Account is ${conditions.account_ids.map((id) => options.get(id) ?? 'an account').join(', ')}`,
    )
  }
  const { amount_cents: exact, amount_min_cents: min, amount_max_cents: max } = conditions
  if (exact !== null) lines.push(`Amount is ${formatCents(exact)}`)
  else if (min !== null && max !== null)
    lines.push(`Amount is ${formatCents(min)} to ${formatCents(max)}`)
  else if (min !== null) lines.push(`Amount is at least ${formatCents(min)}`)
  else if (max !== null) lines.push(`Amount is at most ${formatCents(max)}`)
  if (conditions.text_pattern !== null) {
    lines.push(`A note or message contains “${conditions.text_pattern}”`)
  }
  return lines
}

export function sameTarget(a: SpendTarget | null, b: SpendTarget): boolean {
  return a !== null && targetKey(a) === targetKey(b)
}

/** `target`'s rules in the order they are tried. */
export function rulesFor(rules: readonly CurrentSpendRule[], target: SpendTarget) {
  return rules.filter((rule) => sameTarget(spendTarget(rule), target))
}

/**
 * Every visible live rule's id after moving `target`'s rule `id` by `step`
 * among `target`'s own rules; the other rules keep their places. Null when it
 * cannot move that way.
 */
export function reorderedWithin(
  rules: readonly CurrentSpendRule[],
  id: string,
  step: number,
  target: SpendTarget,
): string[] | null {
  const own = rulesFor(rules, target).map((rule) => rule.id)
  const from = own.indexOf(id)
  const to = from + step
  if (from < 0 || to < 0 || to >= own.length) return null
  const moved = [...own]
  ;[moved[from], moved[to]] = [moved[to]!, moved[from]!]
  let next = 0
  return rules.map((rule) => (own.includes(rule.id) ? moved[next++]! : rule.id))
}

/** Every visible live rule's id after moving the rule `id` by `step` among them all. */
export function reordered(
  rules: readonly CurrentSpendRule[],
  id: string,
  step: number,
): string[] | null {
  const order = rules.map((rule) => rule.id)
  const from = order.indexOf(id)
  const to = from + step
  if (from < 0 || to < 0 || to >= order.length) return null
  ;[order[from], order[to]] = [order[to]!, order[from]!]
  return order
}

/** `order` with `id` moved just ahead of the earliest of `ahead`; null when it is ahead of them all already. */
export function orderPuttingAhead(
  order: readonly string[],
  id: string,
  ahead: ReadonlySet<string>,
): string[] | null {
  const from = order.indexOf(id)
  const to = order.findIndex((candidate) => ahead.has(candidate))
  if (from < 0 || to < 0 || to >= from) return null
  const moved = order.filter((candidate) => candidate !== id)
  moved.splice(to, 0, id)
  return moved
}

/** `Starts 1 Dec 2026` or `Until 1 July 2026`, outside the item's open lifespan. */
export function itemRuleLifespan(rule: ItemSpendRule, today: string): string | null {
  if (rule.starts_on && rule.starts_on > today) return `Starts ${formatIsoDate(rule.starts_on)}`
  if (rule.retired_on) return `Until ${formatIsoDate(rule.retired_on)}`
  return null
}

/** `Applies from 1 July 2026`. */
export function appliesFrom(
  rule: CurrentSpendRule,
  localDay: (postedAt: string) => string,
): string | null {
  return rule.first_valid_from
    ? `Applies from ${formatIsoDate(localDay(rule.first_valid_from))}`
    : null
}
