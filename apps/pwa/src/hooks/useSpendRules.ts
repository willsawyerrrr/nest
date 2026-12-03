import { useCallback, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { localIsoDate } from '@nest/plan'
import { useHouseholdId, useHouseholdTimeZone } from '../components/HouseholdProvider'
import { localDayStart } from '../lib/dates'
import { addDays, type SpendTarget } from '../lib/spend'
import type { SpendRulesWindow } from '../lib/spendRulePreview'
import {
  applyFromArgs,
  conditionArgs,
  ITEM_RULE_COLUMNS,
  orderPuttingAhead,
  PREVIEW_DAYS,
  PREVIEW_LIMIT,
  RULE_COLUMNS,
  RULE_TRANSACTION_COLUMNS,
  ruleConditions,
  sameConditions,
  SpendRuleCopy,
  spendRuleFailure,
  targetArgs,
  type CurrentSpendRule,
  type ItemSpendRule,
  type RuleTransaction,
  type RuleWords,
  type SpendResolutionRow,
  type SpendRuleConditions,
  type SpendRuleMove,
  type TargetNames,
} from '../lib/spendRules'
import { supabase } from '../lib/supabase'
import { useAccountDirectory } from './useAccountDirectory'
import { ACTUAL_SPEND_KEY } from './useActualSpend'
import { useBudgetLines } from './useBudgetLines'
import { useCurrentMember } from './useCurrentMember'
import { useMembers } from './useMembers'
import { useNow } from './useNow'
import { useUpCategories } from './useTransactionReview'

const RULES_KEY = 'current_spend_rules'
const ITEM_RULES_KEY = 'item_spend_rules'
const WINDOW_KEY = 'spend_rule_window'

/** Every rule the member can see, and the recent spend a rule's preview matches. */
export interface SpendRulesData extends SpendRulesWindow {
  itemRules: readonly ItemSpendRule[]
  words: RuleWords
  today: string
}

/** What one rule write leaves: why its reorder failed, or null. */
export type MoveFailure = string | null

export interface UseSpendRulesResult {
  /** Null until every read has landed. */
  data: SpendRulesData | null
  failed: boolean
  /** Adds a rule for `target`, last in the order or, from now, just ahead of the earliest of `aheadOf`. */
  create: (
    target: SpendTarget,
    conditions: SpendRuleConditions,
    applyFrom: string | null,
    aheadOf: ReadonlySet<string>,
  ) => Promise<MoveFailure>
  /**
   * Replaces rule `id`'s conditions, keeping its place or, from now, putting it
   * just ahead of the earliest of `aheadOf`. Unchanged conditions with no
   * backdate write only the order.
   */
  update: (
    id: string,
    conditions: SpendRuleConditions,
    applyFrom: string | null,
    aheadOf: ReadonlySet<string>,
  ) => Promise<MoveFailure>
  /** Stops rule `id`, from now or from local day `applyFrom`. */
  retire: (id: string, applyFrom: string | null) => Promise<void>
  /** What a create (`target`), an edit (`id`), or a retirement (`id`, `retire`) from `applyFrom` would move, changing nothing. */
  preview: (change: {
    id?: string | undefined
    target?: SpendTarget | undefined
    conditions?: SpendRuleConditions | undefined
    retire?: boolean
    applyFrom: string
  }) => Promise<SpendRuleMove[]>
  /** Orders every visible live rule as `order`, from now; resolves to why it failed, or null. */
  reorder: (order: readonly string[]) => Promise<MoveFailure>
}

/**
 * Loads the household's live spend rules (`current_spend_rules`, in the order
 * they are tried), each item's implicit rule, and — with `withWindow` — the
 * last {@link PREVIEW_DAYS} days of non-transfer transactions with where each
 * counts (`spend_resolution`), and writes rules through the `spend_rule` RPCs,
 * refetching the rules, the window and actual spend after each.
 */
export function useSpendRules(withWindow: boolean): UseSpendRulesResult {
  const householdId = useHouseholdId()
  const timeZone = useHouseholdTimeZone()
  const queryClient = useQueryClient()
  const today = localIsoDate(useNow(), timeZone)
  const since = addDays(today, -PREVIEW_DAYS)
  const { allLines } = useBudgetLines()
  const { members } = useMembers()
  const { member } = useCurrentMember()
  const { accounts } = useAccountDirectory()
  const { categories } = useUpCategories()

  const rules = useQuery({
    queryKey: [RULES_KEY, householdId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('current_spend_rules')
        .select(RULE_COLUMNS)
        .order('sort_order')
        .order('created_at')
      if (error) throw error
      return data as CurrentSpendRule[]
    },
  })
  const itemRules = useQuery({
    queryKey: [ITEM_RULES_KEY, householdId],
    queryFn: async () => {
      const { data, error } = await supabase.from('item_spend_rules').select(ITEM_RULE_COLUMNS)
      if (error) throw error
      return data as ItemSpendRule[]
    },
  })
  const transactions = useQuery({
    queryKey: [WINDOW_KEY, householdId, 'transactions', since],
    enabled: withWindow,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('transactions')
        .select(RULE_TRANSACTION_COLUMNS)
        .gte('posted_at', localDayStart(since))
        .neq('kind', 'transfer')
        .order('posted_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(PREVIEW_LIMIT)
      if (error) throw error
      return data as RuleTransaction[]
    },
  })
  const resolutions = useQuery({
    queryKey: [WINDOW_KEY, householdId, 'resolution', since],
    enabled: withWindow,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('spend_resolution', { p_start: since })
      if (error) throw error
      return data as SpendResolutionRow[]
    },
  })

  const data = useMemo((): SpendRulesData | null => {
    const window = withWindow ? transactions.data && resolutions.data : true
    if (!rules.data || !itemRules.data || !allLines || !members || !accounts || !categories) {
      return null
    }
    if (!window) return null
    const names: TargetNames = { lines: allLines, members, currentMemberId: member?.id ?? null }
    return {
      rules: rules.data,
      itemRules: itemRules.data,
      lines: allLines,
      transactions: transactions.data ?? [],
      resolutions: resolutions.data ?? [],
      names,
      words: { categories, accounts },
      today,
      localDay: (postedAt) => localIsoDate(new Date(postedAt), timeZone),
    }
  }, [
    withWindow,
    rules.data,
    itemRules.data,
    transactions.data,
    resolutions.data,
    allLines,
    members,
    member,
    accounts,
    categories,
    today,
    timeZone,
  ])

  const invalidate = useCallback(async () => {
    await Promise.all(
      [RULES_KEY, WINDOW_KEY, ACTUAL_SPEND_KEY].map((key) =>
        queryClient.invalidateQueries({ queryKey: [key, householdId] }),
      ),
    )
  }, [queryClient, householdId])

  const writeOrder = useCallback(async (order: readonly string[]): Promise<MoveFailure> => {
    const { error } = await supabase.rpc('reorder_spend_rules', { p_rule_ids: [...order] })
    return error ? spendRuleFailure(error, SpendRuleCopy.moveFailed) : null
  }, [])

  const reorder = useCallback(
    async (order: readonly string[]) => {
      const failure = await writeOrder(order)
      await invalidate()
      return failure
    },
    [writeOrder, invalidate],
  )

  const putAhead = useCallback(
    async (order: readonly string[], id: string, aheadOf: ReadonlySet<string>) => {
      const moved = orderPuttingAhead(order, id, aheadOf)
      return moved ? writeOrder(moved) : null
    },
    [writeOrder],
  )

  const order = useMemo(() => (rules.data ?? []).map((rule) => rule.id), [rules.data])

  const create = useCallback<UseSpendRulesResult['create']>(
    async (target, conditions, applyFrom, aheadOf) => {
      const { data: id, error } = await supabase.rpc('create_spend_rule', {
        ...targetArgs(target),
        ...conditionArgs(conditions),
        ...applyFromArgs(applyFrom),
      })
      if (error) throw error
      const failure = await putAhead([...order, id], id, aheadOf)
      await invalidate()
      return failure
    },
    [order, putAhead, invalidate],
  )

  const update = useCallback<UseSpendRulesResult['update']>(
    async (id, conditions, applyFrom, aheadOf) => {
      const current = rules.data?.find((rule) => rule.id === id)
      if (applyFrom !== null || !current || !sameConditions(ruleConditions(current), conditions)) {
        const { error } = await supabase.rpc('update_spend_rule', {
          p_rule_id: id,
          ...conditionArgs(conditions),
          ...applyFromArgs(applyFrom),
        })
        if (error) throw error
      }
      const failure = await putAhead(order, id, aheadOf)
      await invalidate()
      return failure
    },
    [rules.data, order, putAhead, invalidate],
  )

  const retire = useCallback<UseSpendRulesResult['retire']>(
    async (id, applyFrom) => {
      const { error } = await supabase.rpc('delete_spend_rule', {
        p_rule_id: id,
        ...applyFromArgs(applyFrom),
      })
      if (error) throw error
      await invalidate()
    },
    [invalidate],
  )

  const preview = useCallback<UseSpendRulesResult['preview']>(async (change) => {
    const { data: moves, error } = await supabase.rpc('preview_spend_rule', {
      ...(change.id ? { p_rule_id: change.id } : change.target ? targetArgs(change.target) : {}),
      ...(change.conditions ? conditionArgs(change.conditions) : {}),
      ...(change.retire ? { p_retire: true } : {}),
      p_apply_from: change.applyFrom,
    })
    if (error) throw error
    return moves as SpendRuleMove[]
  }, [])

  return {
    data,
    failed: [rules, itemRules, transactions, resolutions].some((query) => query.isError),
    create,
    update,
    retire,
    preview,
    reorder,
  }
}

/** Moves rules into an order through `reorder`, keeping why the last move failed. */
export function useRuleMove(reorder: UseSpendRulesResult['reorder']) {
  const [failure, setFailure] = useState<string | null>(null)
  const move = async (order: string[] | null) => {
    if (!order) return
    setFailure(null)
    setFailure(await reorder(order))
  }
  return { failure, setFailure, move }
}
