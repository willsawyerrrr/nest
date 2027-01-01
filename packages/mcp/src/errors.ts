/**
 * The stable failure vocabulary the tools answer with. Every failure a tool
 * reports carries one of these codes and fixed copy of Nest's own; what a
 * dependency said (a Storage, PostgREST, or edge-function body) is never passed
 * through to the agent.
 */

export const ERROR_CODES = [
  'not_found',
  'file_unreadable',
  'file_too_large',
  'invalid_content',
  'upload_failed',
  'extraction_unavailable',
  'extraction_not_receipt',
  'extraction_unsupported_type',
  'extraction_failed',
  'extraction_not_trade_document',
  'extraction_not_payslip',
  'incomplete_details',
  'invalid_details',
  'derived_line',
  'has_counted_spend',
  'retired_line',
  'not_ending',
  'default_replacement_required',
  'retired_rule',
  'invalid_target',
  'inactive_target',
  'not_spend',
  'member_recipient',
  'private_gift',
  'split_mismatch',
  'allowance_overdrawn',
  'allowance_sole_member',
  'invalid_account',
  'unknown_currency',
  'pay_cycle_cadence_invalid',
  'pay_cycle_from_past',
  'automatic_group',
  'managed_in_up',
  'not_categorisable',
  'invalid_category',
  'up_not_connected',
  'up_auth_failed',
  'up_rejected',
  'up_rate_limited',
  'up_unavailable',
  'query_failed',
  'save_failed',
  'delete_failed',
] as const

export type ErrorCode = (typeof ERROR_CODES)[number]

/** A failure a tool reports to the agent as `{ code, message }`. */
export class ToolError extends Error {
  readonly code: ErrorCode

  constructor(code: ErrorCode, message: string) {
    super(message)
    this.name = 'ToolError'
    this.code = code
  }
}

/** The fixed copy for each code that reads the same in every context. */
export const FIXED_MESSAGES = {
  file_unreadable: 'The file could not be read from the given path.',
  file_too_large: 'That file is too large.',
  invalid_content: 'The content is not valid base64.',
  upload_failed: 'The file could not be stored.',
  query_failed: 'The data could not be read.',
  save_failed: 'The record could not be saved.',
  delete_failed: 'The record could not be deleted.',
  allowance_overdrawn: 'The allowance cannot cover what is drawn from it.',
  allowance_sole_member: 'A household with one member budgets with plain items, not an allowance.',
  invalid_account: 'That account cannot be used here.',
  managed_in_up:
    'Up manages this goal: its name, target, date, balance and saver change only in the Up app, and it is removed when its saver has no target there.',
  unknown_currency:
    'Nest holds no exchange rate for that currency, so nothing can be priced in it.',
} as const satisfies Partial<Record<ErrorCode, string>>

/** A failure with the fixed copy for `code`. */
export function fixedError(code: keyof typeof FIXED_MESSAGES): ToolError {
  return new ToolError(code, FIXED_MESSAGES[code])
}

/** The refusals the budget-line guards raise, by the token the database raises them with. */
const LINE_REFUSALS: Record<string, ToolError> = {
  budget_line_has_spend: new ToolError(
    'has_counted_spend',
    'Spending has counted toward this budget line, so it cannot be deleted; retire it with retire_budget_line instead.',
  ),
  budget_line_retired: new ToolError('retired_line', 'This budget line is already retired.'),
  budget_line_retired_on_immutable: new ToolError(
    'retired_line',
    'A budget line is retired only with retire_budget_line, and kept only with keep_budget_line before its end.',
  ),
  budget_line_not_ending: new ToolError(
    'not_ending',
    'This budget line has no end to clear; change a temporary line with ends_on in update_budget_line.',
  ),
  budget_line_retire_before_start: new ToolError(
    'invalid_details',
    'A budget line can only retire or change after the day it starts.',
  ),
  budget_line_default_replacement_required: new ToolError(
    'default_replacement_required',
    'This line is the household default; pass new_default_line_id to name the default from that day.',
  ),
  default_budget_line_invalid: new ToolError(
    'invalid_details',
    'The new default must be a live, started budget line not drawn from an allowance.',
  ),
  budget_line_lifespan: new ToolError(
    'invalid_details',
    'A budget line must start before it retires.',
  ),
  budget_line_managed: new ToolError(
    'managed_in_up',
    "Up manages this budget line, a Maybuy's instalments: it changes and ends with the Maybuy in the Up app.",
  ),
  savings_goal_funded_by_up: new ToolError(
    'managed_in_up',
    'This goal is an Up Maybuy, funded by its own instalments, so no other budget line can fund it.',
  ),
}

/** The refusals the spend rule and allocation RPCs raise, by the token the database raises them with. */
const SPEND_REFUSALS: Record<string, ToolError> = {
  'transaction not found': new ToolError(
    'not_found',
    'No transaction with that id is visible to the member.',
  ),
  transaction_not_spend: new ToolError(
    'not_spend',
    'A transfer or uncategorised income is not spend, so it counts toward nothing.',
  ),
  spend_target_invalid: new ToolError(
    'invalid_target',
    "Spending counts toward a household budget line (not one managed_in_up, nor one drawn from a co-member's allowance), the member's own allowance, or not_budgeted.",
  ),
  spend_target_inactive: new ToolError(
    'inactive_target',
    'That budget line has not started, or is retired, on the day the spending applies.',
  ),
  spend_rule_not_found: new ToolError('not_found', 'No spend rule matches that id.'),
  spend_rule_retired: new ToolError('retired_rule', 'This spend rule is retired.'),
  spend_rule_condition_required: new ToolError(
    'invalid_details',
    'A spend rule needs at least one condition.',
  ),
  spend_rule_amount_invalid: new ToolError(
    'invalid_details',
    'Rule amounts are positive cents: amount_cents is an exact amount and excludes a range, and amount_min_cents is at most amount_max_cents.',
  ),
  spend_rule_account_invalid: new ToolError(
    'invalid_account',
    "A rule's accounts must be accounts the member can see.",
  ),
  spend_rule_apply_from_future: new ToolError(
    'invalid_details',
    'apply_from cannot be a future day.',
  ),
  spend_rule_order_mismatch: new ToolError(
    'invalid_details',
    'Give every live spend rule from list_spend_rules exactly once.',
  ),
}

/** The refusal of a change to a budget line Up manages. */
export const LINE_MANAGED_IN_UP = LINE_REFUSALS.budget_line_managed!

/**
 * The failure for a rejected spend rule or allocation call: the RPCs' refusals
 * by name, then what `writeError` recognises.
 */
export function spendError(error: unknown): ToolError {
  const message =
    typeof error === 'object' && error !== null && 'message' in error ? error.message : undefined
  if (typeof message === 'string' && Object.hasOwn(SPEND_REFUSALS, message))
    return SPEND_REFUSALS[message]!
  return writeError(error)
}

/**
 * The failure for a rejected write: the allowance guards' and the budget-line
 * guards' refusals by name (raised as the message, or a check constraint named
 * in it), a change to what Up manages on a goal, a currency with no exchange rate
 * (its foreign key refusing), anything else a plain save failure.
 */
export function writeError(error: unknown): ToolError {
  const message =
    typeof error === 'object' && error !== null && 'message' in error ? error.message : undefined
  if (typeof message === 'string') {
    const token = Object.keys(LINE_REFUSALS).find(
      (key) => message === key || message.includes(`"${key}"`),
    )
    if (token) return LINE_REFUSALS[token]!
  }
  if (message === 'allowance_overdrawn' || message === 'allowance_sole_member') {
    return fixedError(message)
  }
  if (message === 'savings_goal_managed') {
    return fixedError('managed_in_up')
  }
  if (typeof message === 'string' && message.includes('budget_line_foreign_currency_fkey')) {
    return fixedError('unknown_currency')
  }
  return fixedError('save_failed')
}
