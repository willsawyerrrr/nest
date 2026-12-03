import { z } from 'zod'
import { selectAll, type NestContext } from '../context.ts'
import { fixedError, spendError, ToolError } from '../errors.ts'
import {
  describeTarget,
  loadNames,
  TARGET_KINDS,
  targetArgs,
  targetFields,
  type TargetKind,
} from './spendTargets.ts'
import { isoDateSchema } from './write.ts'

const positiveCents = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)

const conditionFields = {
  payee: z.string().trim().min(1).nullable().optional(),
  payee_match: z.enum(['contains', 'equals']).optional(),
  up_category_ids: z.array(z.string().trim().min(1)).min(1).nullable().optional(),
  account_ids: z.array(z.uuid()).min(1).nullable().optional(),
  amount_cents: positiveCents.nullable().optional(),
  amount_min_cents: positiveCents.nullable().optional(),
  amount_max_cents: positiveCents.nullable().optional(),
  note_contains: z.string().trim().min(1).nullable().optional(),
}

type ConditionInput = {
  [K in keyof typeof conditionFields]?: z.infer<(typeof conditionFields)[K]>
}

interface Conditions {
  payee: string | null
  payee_match: 'contains' | 'equals' | null
  up_category_ids: string[] | null
  account_ids: string[] | null
  amount_cents: number | null
  amount_min_cents: number | null
  amount_max_cents: number | null
  note_contains: string | null
}

const NO_CONDITIONS: Conditions = {
  payee: null,
  payee_match: null,
  up_category_ids: null,
  account_ids: null,
  amount_cents: null,
  amount_min_cents: null,
  amount_max_cents: null,
  note_contains: null,
}

/**
 * `current` with each condition `input` gives replacing it; `null` clears one.
 * `payee_match` is set only with a payee, `contains` unless given.
 */
function mergeConditions(current: Conditions, input: ConditionInput): Conditions {
  const pick = <K extends keyof Conditions>(key: K): Conditions[K] =>
    input[key] === undefined ? current[key] : (input[key] as Conditions[K])
  const payee = pick('payee')
  return {
    payee,
    payee_match: payee === null ? null : (pick('payee_match') ?? 'contains'),
    up_category_ids: pick('up_category_ids'),
    account_ids: pick('account_ids'),
    amount_cents: pick('amount_cents'),
    amount_min_cents: pick('amount_min_cents'),
    amount_max_cents: pick('amount_max_cents'),
    note_contains: pick('note_contains'),
  }
}

function conditionArgs(conditions: Conditions) {
  return {
    p_description_pattern: conditions.payee,
    p_description_match: conditions.payee_match,
    p_up_category_ids: conditions.up_category_ids,
    p_account_ids: conditions.account_ids,
    p_amount_cents: conditions.amount_cents,
    p_amount_min_cents: conditions.amount_min_cents,
    p_amount_max_cents: conditions.amount_max_cents,
    p_text_pattern: conditions.note_contains,
  }
}

interface CurrentRuleRow {
  id: string
  target_kind: TargetKind
  budget_line_id: string | null
  allowance_member_id: string | null
  created_at: string
  version: number
  valid_from: string
  first_valid_from: string
  sort_order: number
  description_pattern: string | null
  description_match: 'contains' | 'equals' | null
  up_category_ids: string[] | null
  account_ids: string[] | null
  amount_cents: number | null
  amount_min_cents: number | null
  amount_max_cents: number | null
  text_pattern: string | null
}

function rowConditions(row: CurrentRuleRow): Conditions {
  return {
    payee: row.description_pattern,
    payee_match: row.description_match,
    up_category_ids: row.up_category_ids,
    account_ids: row.account_ids,
    amount_cents: row.amount_cents,
    amount_min_cents: row.amount_min_cents,
    amount_max_cents: row.amount_max_cents,
    note_contains: row.text_pattern,
  }
}

/** The live rule `id` at its current version: `not_found`, or `retired_rule` once retired. */
async function currentRule(ctx: NestContext, id: string): Promise<CurrentRuleRow> {
  const [row] = await selectAll<CurrentRuleRow>(ctx, 'current_spend_rules', { id })
  if (row) return row
  const [rule] = await selectAll<{ id: string }>(ctx, 'spend_rule', { id })
  throw rule
    ? new ToolError('retired_rule', 'This spend rule is retired.')
    : new ToolError('not_found', 'No spend rule matches that id.')
}

interface ItemRuleRow {
  budget_line_id: string
  description_pattern: string
  amount_cents: number
  amount_min_cents: number
  amount_max_cents: number
  account_id: string | null
  starts_on: string
  retired_on: string | null
}

/**
 * The spend rules the member can see. `item_rules` first: each budget item's
 * implicit rule from its own details (payee contains its name, amount within
 * 10% of its amount, on its funding account if set), applying within its
 * lifespan, ordered by item name; the household's rules win where both match.
 * Then `rules`, the household's live rules first match first (a co-member's
 * allowance rules are private to them): each rule's target, conditions,
 * current version and when it took effect (`valid_from`), and the earliest
 * posting time it applies to (`first_valid_from`).
 */
export async function listSpendRules(ctx: NestContext) {
  const [rows, itemRows, names] = await Promise.all([
    selectAll<CurrentRuleRow>(ctx, 'current_spend_rules'),
    selectAll<ItemRuleRow>(ctx, 'item_spend_rules'),
    loadNames(ctx),
  ])
  const itemRules = itemRows.map((row) => ({
    target: describeTarget(names, 'budget_line', row.budget_line_id, null),
    conditions: {
      ...NO_CONDITIONS,
      payee: row.description_pattern,
      payee_match: 'contains' as const,
      account_ids: row.account_id === null ? null : [row.account_id],
      amount_min_cents: row.amount_min_cents,
      amount_max_cents: row.amount_max_cents,
    },
    item_amount_cents: row.amount_cents,
    starts_on: row.starts_on,
    retired_on: row.retired_on,
  }))
  itemRules.sort(
    (a, b) =>
      (a.target.budget_line?.name ?? '').localeCompare(b.target.budget_line?.name ?? '') ||
      (a.target.budget_line?.id ?? '').localeCompare(b.target.budget_line?.id ?? ''),
  )
  rows.sort(
    (a, b) =>
      a.sort_order - b.sort_order ||
      a.created_at.localeCompare(b.created_at) ||
      a.id.localeCompare(b.id),
  )
  return {
    item_rules: itemRules,
    rules: rows.map((row, index) => ({
      id: row.id,
      position: index + 1,
      target: describeTarget(names, row.target_kind, row.budget_line_id, row.allowance_member_id),
      conditions: rowConditions(row),
      version: row.version,
      valid_from: row.valid_from,
      first_valid_from: row.first_valid_from,
    })),
  }
}

const applyFrom = { apply_from: isoDateSchema.optional() }

export const addSpendRuleInput = z.object({ ...targetFields, ...conditionFields, ...applyFrom })

/**
 * Adds a rule at the end of the household's order, in force from now, or from
 * the start of local day `apply_from` to backdate it.
 */
export async function addSpendRule(ctx: NestContext, input: z.infer<typeof addSpendRuleInput>) {
  const target = await targetArgs(ctx, input)
  const conditions = mergeConditions(NO_CONDITIONS, input)
  const { data, error } = await ctx.supabase.rpc('create_spend_rule', {
    ...target,
    ...conditionArgs(conditions),
    p_apply_from: input.apply_from ?? null,
  })
  if (error || typeof data !== 'string') throw spendError(error)
  return { id: data, conditions, apply_from: input.apply_from ?? null }
}

export const updateSpendRuleInput = z.object({ id: z.uuid(), ...conditionFields, ...applyFrom })

/**
 * Replaces a live rule's conditions with a new version, keeping its target and
 * place in the order. Conditions not given keep their current value; `null`
 * clears one. In force from now, or from local day `apply_from`.
 */
export async function updateSpendRule(
  ctx: NestContext,
  input: z.infer<typeof updateSpendRuleInput>,
) {
  const rule = await currentRule(ctx, input.id)
  const conditions = mergeConditions(rowConditions(rule), input)
  const { data, error } = await ctx.supabase.rpc('update_spend_rule', {
    p_rule_id: rule.id,
    ...conditionArgs(conditions),
    p_apply_from: input.apply_from ?? null,
  })
  if (error || typeof data !== 'number') throw spendError(error)
  return { id: rule.id, version: data, conditions, apply_from: input.apply_from ?? null }
}

export const deleteSpendRuleInput = z.object({ id: z.uuid(), ...applyFrom })

/**
 * Retires a rule from now, or from local day `apply_from`: transactions posted
 * earlier keep counting where it sent them.
 */
export async function deleteSpendRule(
  ctx: NestContext,
  input: z.infer<typeof deleteSpendRuleInput>,
) {
  const { error } = await ctx.supabase.rpc('delete_spend_rule', {
    p_rule_id: input.id,
    p_apply_from: input.apply_from ?? null,
  })
  if (error) throw spendError(error)
  return { id: input.id, apply_from: input.apply_from ?? null }
}

export const reorderSpendRulesInput = z.object({ rule_ids: z.array(z.uuid()) })

/** Orders every live rule the member can see as `rule_ids`, first match first, from now. */
export async function reorderSpendRules(
  ctx: NestContext,
  input: z.infer<typeof reorderSpendRulesInput>,
) {
  const { error } = await ctx.supabase.rpc('reorder_spend_rules', { p_rule_ids: input.rule_ids })
  if (error) throw spendError(error)
  return { rule_ids: input.rule_ids }
}

export const previewSpendRuleInput = z.object({
  rule_id: z.uuid().optional(),
  retire: z.boolean().optional(),
  target: z.enum(TARGET_KINDS).optional(),
  budget_line_id: z.uuid().optional(),
  ...conditionFields,
  apply_from: isoDateSchema,
})

interface PreviewRow {
  transaction_id: string
  posted_at: string
  status: string
  amount_cents: number
  from_target_kind: TargetKind
  from_budget_line_id: string | null
  from_allowance_member_id: string | null
  from_reason: string
  to_target_kind: TargetKind
  to_budget_line_id: string | null
  to_allowance_member_id: string | null
  to_reason: string
  to_rule_id: string | null
}

/**
 * What adding (no `rule_id`), updating (`rule_id`), or retiring (`rule_id`
 * and `retire`) a rule from local day `apply_from` would move, changing
 * nothing: each transaction posted since whose target would change, from what
 * to what.
 */
export async function previewSpendRule(
  ctx: NestContext,
  input: z.infer<typeof previewSpendRuleInput>,
) {
  const hasConditions = Object.keys(conditionFields).some(
    (key) => input[key as keyof typeof conditionFields] !== undefined,
  )
  let args: Record<string, unknown>
  if (input.rule_id === undefined) {
    if (input.retire === true || input.target === undefined) {
      throw new ToolError(
        'invalid_details',
        'Give a target to preview a new rule, or rule_id to preview a change to one.',
      )
    }
    args = {
      ...(await targetArgs(ctx, { target: input.target, budget_line_id: input.budget_line_id })),
      ...conditionArgs(mergeConditions(NO_CONDITIONS, input)),
    }
  } else {
    if (input.target !== undefined || input.budget_line_id !== undefined) {
      throw new ToolError(
        'invalid_details',
        "A rule's target is fixed; preview a new rule to send its matches elsewhere.",
      )
    }
    if (input.retire === true && hasConditions) {
      throw new ToolError('invalid_details', 'Retiring a rule takes no conditions.')
    }
    const rule = await currentRule(ctx, input.rule_id)
    args = {
      p_rule_id: rule.id,
      p_retire: input.retire === true,
      ...(input.retire !== true && conditionArgs(mergeConditions(rowConditions(rule), input))),
    }
  }
  const { data, error } = await ctx.supabase.rpc('preview_spend_rule', {
    ...args,
    p_apply_from: input.apply_from,
  })
  if (error || !Array.isArray(data)) throw spendError(error)
  const rows = data as PreviewRow[]
  const [names, descriptions] = await Promise.all([
    loadNames(ctx),
    transactionDescriptions(
      ctx,
      rows.map((row) => row.transaction_id),
    ),
  ])
  return {
    apply_from: input.apply_from,
    moves: rows.map((row) => ({
      transaction_id: row.transaction_id,
      description: descriptions.get(row.transaction_id) ?? null,
      posted_at: row.posted_at,
      status: row.status,
      amount_cents: row.amount_cents,
      from: {
        ...describeTarget(
          names,
          row.from_target_kind,
          row.from_budget_line_id,
          row.from_allowance_member_id,
        ),
        reason: row.from_reason,
      },
      to: {
        ...describeTarget(
          names,
          row.to_target_kind,
          row.to_budget_line_id,
          row.to_allowance_member_id,
        ),
        reason: row.to_reason,
        rule_id: row.to_rule_id,
      },
    })),
  }
}

async function transactionDescriptions(
  ctx: NestContext,
  ids: string[],
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map()
  const { data, error } = await ctx.supabase
    .from('transactions')
    .select('id, description')
    .in('id', ids)
  if (error) throw fixedError('query_failed')
  return new Map(
    ((data ?? []) as { id: string; description: string }[]).map((row) => [row.id, row.description]),
  )
}
