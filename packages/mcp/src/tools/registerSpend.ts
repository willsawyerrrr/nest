import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { NestContext } from '../context.ts'
import {
  addSpendRule,
  addSpendRuleInput,
  deleteSpendRule,
  deleteSpendRuleInput,
  listSpendRules,
  previewSpendRule,
  previewSpendRuleInput,
  reorderSpendRules,
  reorderSpendRulesInput,
  updateSpendRule,
  updateSpendRuleInput,
} from './spendRules.ts'
import {
  clearTransactionSpendTarget,
  clearTransactionSpendTargetInput,
  getActualSpend,
  getActualSpendInput,
  setDefaultBudgetLine,
  setDefaultBudgetLineInput,
  setTransactionSpendTarget,
  setTransactionSpendTargetInput,
} from './spendTargets.ts'

const TARGET_NOTE =
  "target is budget_line (with budget_line_id, from list_budget_lines; not one drawn from a co-member's allowance), allowance (the member's own; refused with allowance_sole_member in a household with one member), or not_budgeted."

const CONDITION_NOTE =
  'Conditions, ANDed, at least one: payee (the description Up shows; payee_match contains, the default, or equals; case-insensitive), up_category_ids (Up child categories, from list_up_categories), account_ids, amount_cents (the exact spend) or amount_min_cents / amount_max_cents (a range), and note_contains (in the Up message, Up note or household note). Amounts are positive spend cents; a refund matches the rule its purchase did.'

const APPLY_FROM_NOTE =
  'A change applies to transactions posted from now; apply_from (YYYY-MM-DD, not in the future) backdates it to the start of that local day, re-sending earlier transactions (preview_spend_rule shows which first).'

/** Registers the spend rule, spend target, actual spend, and default item tools. */
export function registerSpendTools(
  server: McpServer,
  ctx: NestContext,
  respond: (run: () => Promise<unknown>) => Promise<CallToolResult>,
): void {
  server.registerTool(
    'list_spend_rules',
    {
      description:
        "List the spend rules. item_rules first: each budget item's implicit rule from its own details, read-only and stored nowhere (every manual Needs, Wants, Discretionary and Temporary item: payee contains its name, ignoring case; amount within 10% of its per-occurrence item_amount_cents, as amount_min_cents..amount_max_cents; on its funding account when it has one), applying from starts_on until retired_on and changing with the item; to change one, edit the item, and add no household rule duplicating it. Then rules, the household's live spend rules, first match first (position): each sends matching spend to its target (a budget line, a member's own allowance, or not_budgeted) and carries its conditions, its current version and when that took effect (valid_from), and first_valid_from, the earliest posting time it applies to. A transaction resolves to a member's choice first, then the first matching household rule in force when it was posted, then a matching item rule (the longest item name, then the amount closest to the spend, then the lowest item id), then a suggestion, then the default; so a household rule wins where both match. A co-member's allowance rules and allowance-drawn items' rules are private to them.",
      annotations: { readOnlyHint: true },
    },
    () => respond(() => listSpendRules(ctx)),
  )

  server.registerTool(
    'add_spend_rule',
    {
      description: `Add a spend rule at the end of the order. ${TARGET_NOTE} ${CONDITION_NOTE} ${APPLY_FROM_NOTE} A line retired by then is inactive_target.`,
      inputSchema: addSpendRuleInput.shape,
    },
    (input) => respond(() => addSpendRule(ctx, input)),
  )

  server.registerTool(
    'update_spend_rule',
    {
      description: `Replace a live spend rule's conditions with a new version, keeping its target and place in the order; to send its matches elsewhere, delete it and add a new one. Conditions not given keep their value and null clears one. ${CONDITION_NOTE} ${APPLY_FROM_NOTE} Transactions posted before then keep the version they matched under.`,
      inputSchema: updateSpendRuleInput.shape,
    },
    (input) => respond(() => updateSpendRule(ctx, input)),
  )

  server.registerTool(
    'delete_spend_rule',
    {
      description: `Retire a spend rule by id. ${APPLY_FROM_NOTE} Transactions posted before then keep counting where it sent them.`,
      inputSchema: deleteSpendRuleInput.shape,
      annotations: { destructiveHint: true },
    },
    (input) => respond(() => deleteSpendRule(ctx, input)),
  )

  server.registerTool(
    'reorder_spend_rules',
    {
      description:
        'Order the live spend rules as rule_ids, first match first: every id from list_spend_rules exactly once. Applies from now; earlier transactions keep the order they resolved under.',
      inputSchema: reorderSpendRulesInput.shape,
    },
    (input) => respond(() => reorderSpendRules(ctx, input)),
  )

  server.registerTool(
    'preview_spend_rule',
    {
      description: `Preview, changing nothing, which transactions a rule change backdated to apply_from would move: adding a rule (target and conditions, as add_spend_rule), updating one (rule_id and the conditions to change, as update_spend_rule), or retiring one (rule_id and retire: true). Returns each transaction posted since apply_from whose target would change, with where it counts now (from) and would count (to), each with its reason.`,
      inputSchema: previewSpendRuleInput.shape,
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => previewSpendRule(ctx, input)),
  )

  server.registerTool(
    'set_transaction_spend_target',
    {
      description: `Send the whole of a spend transaction (transaction_id from list_transactions) somewhere as the member's choice, which beats every rule and never changes on its own. ${TARGET_NOTE} A transfer or uncategorised income is not_spend; a budget line not active on the transaction's day is inactive_target. Returns where it now counts.`,
      inputSchema: setTransactionSpendTargetInput.shape,
    },
    (input) => respond(() => setTransactionSpendTarget(ctx, input)),
  )

  server.registerTool(
    'clear_transaction_spend_target',
    {
      description:
        "Clear the member's choice on a transaction, returning it to the rules and the default. Returns where it now counts.",
      inputSchema: clearTransactionSpendTargetInput.shape,
    },
    (input) => respond(() => clearTransactionSpendTarget(ctx, input)),
  )

  server.registerTool(
    'get_actual_spend',
    {
      description:
        "Actual spend posted on local days from..to (YYYY-MM-DD, inclusive) per target: each budget line (by name), allowance, and not_budgeted, with settled_cents, pending_cents (pending always counts), total_cents and transaction_count, largest first, plus the overall totals. Refunds net off the target they resolve to; transfers between the household's own accounts and uncategorised income never count. A co-member's private spending reads as their allowance. For the household's current pay cycle, use pay_cycle.current_period from get_household.",
      inputSchema: getActualSpendInput.shape,
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => getActualSpend(ctx, input)),
  )

  server.registerTool(
    'set_default_budget_line',
    {
      description:
        "Set the household default item, where spend no choice or rule places counts unless it is from a member's own account (which counts toward their allowance): budget_line_id (a live, started line not drawn from an allowance) or null for not_budgeted, from local day from (YYYY-MM-DD, default today), superseding any later change. get_household shows the default and its history.",
      inputSchema: setDefaultBudgetLineInput.shape,
    },
    (input) => respond(() => setDefaultBudgetLine(ctx, input)),
  )
}
