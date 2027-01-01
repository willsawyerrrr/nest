import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import type { NestContext } from './context.ts'
import { fixedError, ToolError } from './errors.ts'
import { log } from './telemetry.ts'
import {
  addBudgetLine,
  addBudgetLineInput,
  updateBudgetLine,
  updateBudgetLineInput,
} from './tools/budgetLines.ts'
import {
  addGiftPurchase,
  addGiftPurchaseInput,
  deleteGiftPurchase,
  deleteGiftPurchaseInput,
  dismissGiftCandidate,
  dismissGiftCandidateInput,
  listGiftCandidates,
  restoreGiftCandidate,
  restoreGiftCandidateInput,
  splitGiftPurchase,
  splitGiftPurchaseInput,
  updateGiftPurchase,
  updateGiftPurchaseInput,
} from './tools/giftPurchases.ts'
import {
  addGiftBudget,
  addGiftBudgetInput,
  addGiftOccasion,
  addGiftOccasionInput,
  addGiftRecipient,
  addGiftRecipientInput,
  deleteGiftBudget,
  deleteGiftBudgetInput,
  deleteGiftOccasion,
  deleteGiftOccasionInput,
  deleteGiftRecipient,
  deleteGiftRecipientInput,
  listGifts,
  setGiftDiscretionaryBudget,
  setGiftDiscretionaryBudgetInput,
  updateGiftBudget,
  updateGiftBudgetInput,
  updateGiftOccasion,
  updateGiftOccasionInput,
  updateGiftRecipient,
  updateGiftRecipientInput,
} from './tools/gifts.ts'
import { registerIncomeTaxTools } from './tools/incomeTax.ts'
import {
  getHousehold,
  listAccounts,
  listCategories,
  listCategoriesInput,
  listMembers,
  listTransactions,
  listTransactionsInput,
  renameAccount,
  renameAccountInput,
  renameHousehold,
  renameHouseholdInput,
  setAccountNetWorthExclusion,
  setMemberDateOfBirth,
  setMemberDateOfBirthInput,
  setNetWorthExclusionInput,
  setPayAccount,
  setPayAccountInput,
  setTransactionNote,
  setTransactionNoteInput,
} from './tools/ledger.ts'
import { setPayCycle, setPayCycleInput } from './tools/payCycle.ts'
import { registerPlanningTools } from './tools/planningTools.ts'
import {
  getFortnightlyBuffer,
  listBudgetLines,
  listSavingsGoals,
  listWishlist,
} from './tools/read.ts'
import { registerDeductionTools } from './tools/registerDeductions.ts'
import { registerPayslipTools } from './tools/registerPayslips.ts'
import { registerSpendTools } from './tools/registerSpend.ts'
import { registerTradeTools } from './tools/registerTrades.ts'
import { registerUpCategoryTools } from './tools/upCategories.ts'
import {
  addWishlistItem,
  addWishlistItemInput,
  createDeductionFromContent,
  createDeductionFromDocument,
  createDeductionInput,
  createDeductionRemoteInput,
} from './tools/write.ts'

/** Wraps a tool's result, or its failure as `{ code, message }`, as MCP content. */
export async function respond(run: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return { content: [{ type: 'text', text: JSON.stringify(await run(), null, 2) }] }
  } catch (error) {
    const failure = error instanceof ToolError ? error : fixedError('query_failed')
    if (error instanceof ToolError) log.warn('Tool refused', { 'error.code': error.code })
    else {
      log.error('Tool failed', {
        'error.code': failure.code,
        'exception.message': error instanceof Error ? error.message : String(error),
      })
    }
    return {
      isError: true,
      content: [
        { type: 'text', text: JSON.stringify({ code: failure.code, message: failure.message }) },
      ],
    }
  }
}

/**
 * Builds the Nest MCP server. Money in and out is integer cents. Every tool
 * runs as the signed-in household member, under row-level security. Over
 * `stdio` a deduction's document is a local `file_path`; over `http` it is
 * base64 `content` with a `filename`.
 */
export function createServer(ctx: NestContext, transport: 'stdio' | 'http' = 'stdio'): McpServer {
  const server = new McpServer({ name: 'nest', version: '0.0.0' })

  server.registerTool(
    'list_budget_lines',
    {
      description:
        "List the household budget lines with amounts normalised to weekly, fortnightly, monthly, and annual cents, including any member allowance a line is drawn from. A line priced in another currency has foreign_currency and foreign_amount_cents (hundredths of its unit), with amount_cents its AUD conversion at the latest rate; both are null for an AUD line. Each line has a lifespan: starts_on (its first day) and retired_on (the first day it no longer applies, null while live), with status active, upcoming (starts later, not yet in the plan), or retired; ends_on is a temporary line's last active day (null for every other group); managed_in_up marks the instalments of an Up Maybuy, which only the Up app changes, which no spending or rule can count toward, and whose goal_id names a Maybuy goal only its owner sees; has_counted_spend says spending has counted toward it, so it can be retired but not deleted. Retired lines are left out unless include_retired is true. Optionally filter by a case-insensitive part of the name.",
      inputSchema: {
        name: z.string().trim().min(1).optional(),
        include_retired: z.boolean().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => listBudgetLines(ctx, input)),
  )

  server.registerTool(
    'add_budget_line',
    {
      description:
        'Add a manual budget line. group is needs, wants, discretionary, temporary, savings, or investments; amount_cents is a non-negative integer number of AUD cents per frequency (weekly, fortnightly, monthly, quarterly, biannual, annual, or every_n_weeks / every_n_months with interval_count). To price it in another currency instead, give foreign_currency (a three-letter code such as USD) and foreign_amount_cents (hundredths of its unit, even for a currency without cents: US$27.50 is 2750, ¥1500 is 150000) in place of amount_cents; Nest converts it to amount_cents at the latest rate, keeps it current as rates move, and returns the converted figure. A currency Nest holds no rate for is refused (unknown_currency). management_url optionally links the page for managing the subscription it pays for. goal_id (savings or investments lines) funds a savings goal; destination_account_id (other groups) is the account funding the line in the pay splits; allowance_member (discretionary lines, your own name) draws the line from your spending allowance, which it cannot overdraw (a household with one member has no allowance: allowance_sole_member). starts_on (YYYY-MM-DD, default today) is the first day the line is in the plan and counts spending; it may be backdated or in the future. ends_on (YYYY-MM-DD) is required for a temporary line, the last day it is in the plan and counts spending, and refused for any other group.',
      inputSchema: addBudgetLineInput.shape,
    },
    (input) => respond(() => addBudgetLine(ctx, input)),
  )

  server.registerTool(
    'update_budget_line',
    {
      description:
        "Edit a manual budget line by id (from list_budget_lines); only the fields given change. Pass management_url null to clear it. Lines derived from a breakdown or gifts cannot be edited here, and a managed_in_up line is refused with managed_in_up. A line drawn from your allowance cannot be raised past what the allowance has left. Pass null for goal_id, destination_account_id, or allowance_member to clear it; changing the group clears what the new group cannot carry. Give foreign_currency and foreign_amount_cents together to price the line in another currency (both null to price it in AUD at its current converted figure); amount_cents alone prices it in AUD; amount_cents cannot be given with a foreign price. The result carries the converted amount_cents. starts_on corrects the day the line starts, and ends_on a temporary line's last active day. Moving a line into temporary needs ends_on; moving one out before its end leaves it open-ended. Editing in place rewrites the line for every period, so use it to correct mistakes; to change any field from a date instead (a rent rise, a new gym price, a new funding account), pass change_from (YYYY-MM-DD) without starts_on: the line retires that day and a replacement starts with the merged fields and copies of its rules, so spending before the day stays on the old line. Returns the new line id, with replaces naming the old one.",
      inputSchema: updateBudgetLineInput.shape,
    },
    (input) => respond(() => updateBudgetLine(ctx, input)),
  )

  server.registerTool(
    'list_gifts',
    {
      description:
        "The gift tracker: recipients (household members are permanent recipients), occasions, per-recipient budgets with spent and remaining cents, the ad hoc gifts buffer, unassigned spend, and purchases. Purchases sharing a transaction_id are the portions of one split card payment, each counting against its own budget. Purchases against the signed-in member's own gifts are private: those budgets report private true and null spent and remaining.",
      annotations: { readOnlyHint: true },
    },
    () => respond(() => listGifts(ctx)),
  )

  server.registerTool(
    'list_gift_candidates',
    {
      description:
        'The "From your card" inbox: synced Up gift-category card transactions not yet logged as a purchase or set aside, plus those set aside as not a gift (with their dismissal_id). A transaction any purchase links is claimed in full; any part not yet for a gift is left as an unassigned portion of its split.',
      annotations: { readOnlyHint: true },
    },
    () => respond(() => listGiftCandidates(ctx)),
  )

  server.registerTool(
    'add_gift_recipient',
    {
      description:
        'Add an external person to buy gifts for. Household members are already permanent recipients.',
      inputSchema: addGiftRecipientInput.shape,
    },
    (input) => respond(() => addGiftRecipient(ctx, input)),
  )

  server.registerTool(
    'update_gift_recipient',
    {
      description:
        "Rename an external gift recipient by id. A household member's recipient cannot be edited.",
      inputSchema: updateGiftRecipientInput.shape,
    },
    (input) => respond(() => updateGiftRecipient(ctx, input)),
  )

  server.registerTool(
    'delete_gift_recipient',
    {
      description:
        "Delete an external gift recipient by id, with their budgets and those budgets' purchases. A household member's recipient cannot be deleted.",
      inputSchema: deleteGiftRecipientInput.shape,
    },
    (input) => respond(() => deleteGiftRecipient(ctx, input)),
  )

  server.registerTool(
    'add_gift_occasion',
    {
      description:
        'Add a gifting occasion (Christmas, a birthday) with an optional occasion_date (YYYY-MM-DD).',
      inputSchema: addGiftOccasionInput.shape,
    },
    (input) => respond(() => addGiftOccasion(ctx, input)),
  )

  server.registerTool(
    'update_gift_occasion',
    {
      description:
        'Edit a gift occasion by id; only the fields given change. occasion_date null clears the date.',
      inputSchema: updateGiftOccasionInput.shape,
    },
    (input) => respond(() => updateGiftOccasion(ctx, input)),
  )

  server.registerTool(
    'delete_gift_occasion',
    {
      description: 'Delete a gift occasion by id, with its budgets and their purchases.',
      inputSchema: deleteGiftOccasionInput.shape,
    },
    (input) => respond(() => deleteGiftOccasion(ctx, input)),
  )

  server.registerTool(
    'add_gift_budget',
    {
      description:
        "Plan a gift spend (budgeted_amount_cents, non-negative) for a recipient on an occasion, one budget per pair. event_date optionally overrides the occasion's date for this recipient.",
      inputSchema: addGiftBudgetInput.shape,
    },
    (input) => respond(() => addGiftBudget(ctx, input)),
  )

  server.registerTool(
    'update_gift_budget',
    {
      description:
        "Edit a gift budget by id; only the fields given change. event_date null falls back to the occasion's date.",
      inputSchema: updateGiftBudgetInput.shape,
    },
    (input) => respond(() => updateGiftBudget(ctx, input)),
  )

  server.registerTool(
    'delete_gift_budget',
    {
      description: 'Delete a gift budget by id, with its purchases.',
      inputSchema: deleteGiftBudgetInput.shape,
    },
    (input) => respond(() => deleteGiftBudget(ctx, input)),
  )

  server.registerTool(
    'set_gift_discretionary_budget',
    {
      description:
        "Set the household's single ad hoc gifts buffer amount in cents, creating it the first time.",
      inputSchema: setGiftDiscretionaryBudgetInput.shape,
    },
    (input) => respond(() => setGiftDiscretionaryBudget(ctx, input)),
  )

  server.registerTool(
    'add_gift_purchase',
    {
      description:
        "Log a gift purchase with amount_cents, purchased_on (YYYY-MM-DD), and a description. Give gift_budget_id to count it against that budget, ad_hoc true to count it against the ad hoc buffer (recipient_id optionally tags who it was for), or neither to leave it unassigned. transaction_id (from list_gift_candidates) links a card transaction and takes its amount and date; split_gift_purchase then divides it across several gifts. Purchases for the signed-in member's own gifts are refused (private_gift).",
      inputSchema: addGiftPurchaseInput.shape,
    },
    (input) => respond(() => addGiftPurchase(ctx, input)),
  )

  server.registerTool(
    'update_gift_purchase',
    {
      description:
        'Edit a gift purchase by id; only the fields given change. Move it with gift_budget_id, ad_hoc true, or unassigned true; recipient_id (null clears) tags an ad hoc one. A purchase linked to a card transaction keeps its amount and date.',
      inputSchema: updateGiftPurchaseInput.shape,
    },
    (input) => respond(() => updateGiftPurchase(ctx, input)),
  )

  server.registerTool(
    'delete_gift_purchase',
    {
      description:
        'Delete a gift purchase by id. A portion of a split card transaction is refused (split_mismatch); re-split it with split_gift_purchase instead.',
      inputSchema: deleteGiftPurchaseInput.shape,
    },
    (input) => respond(() => deleteGiftPurchase(ctx, input)),
  )

  server.registerTool(
    'split_gift_purchase',
    {
      description:
        "Split a gift purchase by id into portions, each counting against its own gift_budget_id, the ad hoc buffer (ad_hoc true, recipient_id optionally tagging who it was for), or neither (unassigned). A purchase linked to a card transaction splits that whole transaction: its split is every purchase sharing the transaction_id, so one card payment can cover several gifts. The portions replace the split: a portion with the id of one of its purchases updates it, one without adds a purchase on the same transaction and date, and any purchase of the split left out is deleted. Portions must add up to the split's total amount_cents (split_mismatch), and a portion for the signed-in member's own gift is refused (private_gift). Returns the split's purchases.",
      inputSchema: splitGiftPurchaseInput.shape,
    },
    (input) => respond(() => splitGiftPurchase(ctx, input)),
  )

  server.registerTool(
    'dismiss_gift_candidate',
    {
      description:
        "Set a card transaction from list_gift_candidates aside as not a gift (Up's category also covers charity).",
      inputSchema: dismissGiftCandidateInput.shape,
    },
    (input) => respond(() => dismissGiftCandidate(ctx, input)),
  )

  server.registerTool(
    'restore_gift_candidate',
    {
      description: 'Undo a dismissal by dismissal_id, returning its transaction to the inbox.',
      inputSchema: restoreGiftCandidateInput.shape,
    },
    (input) => respond(() => restoreGiftCandidate(ctx, input)),
  )

  server.registerTool(
    'get_fortnightly_buffer',
    {
      description:
        'The household buffer in cents, per week, fortnight, and month: after-tax income less budget outgoings and savings, as shown on the Summary, with each spending allowance, what is drawn from it, and what remains. pay_cadence is the household pay cycle, the period to answer in unless another is asked for. A monthly figure averages the year, so it is not two fortnights.',
      annotations: { readOnlyHint: true },
    },
    () => respond(() => getFortnightlyBuffer(ctx)),
  )

  server.registerTool(
    'list_savings_goals',
    {
      description:
        'List savings goals with saved and target cents, progress percent, target date, whether each is active (funded by a budget line), queued, or reached (at its target with no budget line funding it), and whether it is managed_in_up (made from an Up saver with a target or a Maybuy, whose name, target, date and balance change only in the Up app). A Maybuy has maybuy: its status (active, paused, or saved: fully saved, not yet bought) and its instalment_cents each instalment_frequency (daily, weekly, fortnightly, or monthly); its target_date is its last instalment, its own instalments are its only funding, and it is always active, never queued or reached.',
      annotations: { readOnlyHint: true },
    },
    () => respond(() => listSavingsGoals(ctx)),
  )

  server.registerTool(
    'list_wishlist',
    {
      description: 'List the household wishlist items with their rough cost in cents.',
      annotations: { readOnlyHint: true },
    },
    () => respond(() => listWishlist(ctx)),
  )

  server.registerTool(
    'add_wishlist_item',
    {
      description:
        'Add an item to the household wishlist. amount_cents is a positive integer number of cents; member (a name) optionally tags whose wish it is.',
      inputSchema: addWishlistItemInput.shape,
    },
    (input) => respond(() => addWishlistItem(ctx, input)),
  )

  server.registerTool(
    'list_accounts',
    {
      description:
        "List the accounts the member can see with balance_cents, type, owner (null for a joint account), whether each is excluded from net worth, bank_name, the bank's own name for an openfeed account (name differs when the member renamed it), and institution, the bank an openfeed account comes from. A co-member's spending account shows by name only (balance_visible false, null balance); their savers are not listed.",
      annotations: { readOnlyHint: true },
    },
    () => respond(() => listAccounts(ctx)),
  )

  server.registerTool(
    'set_account_net_worth_exclusion',
    {
      description:
        'Include or exclude an account (by id or name) in net-worth totals. The flag is household-wide and leaves retirement projection and budgeting unchanged.',
      inputSchema: setNetWorthExclusionInput.shape,
    },
    (input) => respond(() => setAccountNetWorthExclusion(ctx, input)),
  )

  server.registerTool(
    'rename_account',
    {
      description:
        "Name one of the member's own openfeed accounts (by id or current name), up to 60 characters, as every screen then shows it; null restores the bank's name. Up accounts take their names from Up.",
      inputSchema: renameAccountInput.shape,
    },
    (input) => respond(() => renameAccount(ctx, input)),
  )

  server.registerTool(
    'list_members',
    {
      description:
        'List the household members with their id, name, and date of birth where recorded.',
      annotations: { readOnlyHint: true },
    },
    () => respond(() => listMembers(ctx)),
  )

  server.registerTool(
    'set_member_date_of_birth',
    {
      description:
        "Record any household member's date of birth (member by name or id, date as YYYY-MM-DD), or clear it with null. It sets their age for the retirement projection and the rate a one-off termination payment is taxed at.",
      inputSchema: setMemberDateOfBirthInput.shape,
    },
    (input) => respond(() => setMemberDateOfBirth(ctx, input)),
  )

  server.registerTool(
    'get_household',
    {
      description:
        "The household name, timezone, the account its pay lands in, its pay_cycle, and its default item. pay_cycle has the cadence in force, the payday it steps from (null: taken from the inflows), current_period (payday to payday, both ends inclusive), and any pending change. default_budget_line is the default in force today (null: not_budgeted), and default_budget_line_history, each change's valid_from and line, earliest first. Uncaught spend not from a member's own account counts toward the default in force on its posting day.",
      annotations: { readOnlyHint: true },
    },
    () => respond(() => getHousehold(ctx)),
  )

  server.registerTool(
    'rename_household',
    {
      description:
        'Rename the household (1 to 100 characters, trimmed). Every member sees the new name.',
      inputSchema: renameHouseholdInput.shape,
    },
    (input) => respond(() => renameHousehold(ctx, input)),
  )

  server.registerTool(
    'set_pay_cycle',
    {
      description:
        "Set how often the household is paid: weekly, fortnightly, or monthly. It is shared by every member and moves the Spending periods and pay splits, so only call it when the member asks for it or accepts a pay_cycle_offer. payday (YYYY-MM-DD) is any payday the cycle steps from; null takes the inflows' paydays. The change starts from from (default payday when it is still to come, else today), replacing any pending change; setting the cycle already in force only cancels a pending one. Refused with pay_cycle_from_past for a from before today.",
      inputSchema: setPayCycleInput.shape,
    },
    (input) => respond(() => setPayCycle(ctx, input)),
  )

  server.registerTool(
    'set_pay_account',
    {
      description:
        'Designate the account (by id or name) the household pay lands in, or clear it with null. Pay splits are recommended for every other routed account.',
      inputSchema: setPayAccountInput.shape,
    },
    (input) => respond(() => setPayAccount(ctx, input)),
  )

  server.registerTool(
    'list_categories',
    {
      description:
        'List the household income and expense categories; archived ones only with include_archived.',
      inputSchema: listCategoriesInput.shape,
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => listCategories(ctx, input)),
  )

  server.registerTool(
    'list_transactions',
    {
      description:
        "List ledger transactions visible to the member, newest first by posted_at, when the payment was made (limit default 50, max 200), with signed amount_cents (negative is an outflow), Up's transaction_type, is_categorizable, message and note (up_message, up_note), the household's own notes, and review state (reviewed_at, reviewed_by_member_id), and category_flagged_wrong_at (when a member flagged its Up category wrong; such a transaction stays unreviewed, and the flag clears once it is reviewed or its category changes). Filter by account (id or name), kind, from / to (YYYY-MM-DD, on the payment date), external_category (the Up category, e.g. gifts-and-charity for the synced gift-spend candidates), unreviewed: true (those awaiting review: not yet reviewed and categorisable; pay, interest and transfers arrive reviewed), or note (text the household's note contains, ignoring case). Each transaction's counts_toward says where its spend counts: the target (budget_line with its name, allowance with its member, or not_budgeted), amount_cents (positive spend; a refund is negative), reason (member_choice, confirmed_suggestion, rule with rule_id, item_details when the budget item's own name, amount and funding account caught it, suggestion, or default); empty for a transfer or uncategorised income. covered_from names the saver Up covered a purchase from (account_id, and name when the member can see the saver; null when uncovered): a spend rule's account condition matches the purchase as though it came from that saver, while the default still follows its own account.",
      inputSchema: listTransactionsInput.shape,
      annotations: { readOnlyHint: true },
    },
    (input) => respond(() => listTransactions(ctx, input)),
  )

  server.registerTool(
    'set_transaction_note',
    {
      description:
        "Set the household's note on a transaction (by id from list_transactions; null or blank clears it) and mark it reviewed by the member. A joint-account transaction's note is shared with both members.",
      inputSchema: setTransactionNoteInput.shape,
    },
    (input) => respond(() => setTransactionNote(ctx, input)),
  )

  const readingNote =
    'is stored as the deduction receipt and, if readable (PDF, JPEG, PNG, GIF, WebP), read by AI to fill any of description, amount_cents (integer cents) and deduction_date (YYYY-MM-DD) that are not given. Given values override read ones; read values should be checked against the document. A read also files the deduction in the existing group it clearly belongs to, if any, returned as group_id and group; change it with update_deduction.'
  if (transport === 'stdio') {
    server.registerTool(
      'create_deduction_from_document',
      {
        description: `Create a tax deduction from a local receipt, invoice, or donation receipt. The file at file_path (any type, up to 25 MB) ${readingNote}`,
        inputSchema: createDeductionInput.shape,
      },
      (input) => respond(() => createDeductionFromDocument(ctx, input)),
    )
  } else {
    server.registerTool(
      'create_deduction_from_document',
      {
        description: `Create a tax deduction from a receipt, invoice, or donation receipt sent as base64 content with its filename (any type, up to 3 MB decoded). The file ${readingNote}`,
        inputSchema: createDeductionRemoteInput.shape,
      },
      (input) => respond(() => createDeductionFromContent(ctx, input)),
    )
  }

  registerPlanningTools(server, ctx, respond)
  registerIncomeTaxTools(server, ctx, respond)
  registerDeductionTools(server, ctx, transport, respond)
  registerTradeTools(server, ctx, transport, respond)
  registerPayslipTools(server, ctx, transport, respond)
  registerUpCategoryTools(server, ctx, respond)
  registerSpendTools(server, ctx, respond)

  return server
}
