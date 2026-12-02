import { useCallback, useMemo } from 'react'
import { useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query'
import { useHouseholdId } from '../components/HouseholdProvider'
import { usePlanningMode } from '../components/PlanningModeProvider'
import type { Database } from '../lib/database.types'
import {
  applyOverrides,
  isPlanningTable,
  type PlanningRow,
  type PlanningTable,
} from '../lib/planningMode'
import { supabase } from '../lib/supabase'

/** A public table whose rows a household owns. */
type HouseholdTable = keyof Database['public']['Tables']
type Row<T extends HouseholdTable> = Database['public']['Tables'][T]['Row']

/** Equality filters and injected insert fields; a foreign key or a financial year. */
type ScopeValue = string | number

/**
 * A table-agnostic view of a PostgREST query builder. A generic table name
 * defeats supabase-js's per-table typing, so the query mechanics run through
 * this loose view; the row and input types stay exact at each hook's boundary.
 */
interface QueryBuilder extends PromiseLike<{ data: unknown; error: unknown }> {
  select(columns: string): QueryBuilder
  insert(values: unknown): QueryBuilder
  upsert(values: unknown, options: { onConflict: string }): QueryBuilder
  update(values: unknown): QueryBuilder
  delete(): QueryBuilder
  eq(column: string, value: ScopeValue): QueryBuilder
  order(column: string, options: { ascending: boolean }): QueryBuilder
}

const from = supabase.from.bind(supabase) as unknown as (table: HouseholdTable) => QueryBuilder

/** Describes how a household collection loads, creates, updates, and removes its rows. */
export interface CollectionConfig<T extends HouseholdTable> {
  /** The table the collection reads and mutates. */
  table: T
  /** Columns to order the load by, applied in the order given. */
  orderBy?: string | readonly string[]
  /** Orders every `orderBy` column descending instead of ascending (e.g. newest first). */
  descending?: boolean
  /** Equality filters narrowing the load (e.g. a parent id or the financial year). */
  match?: Readonly<Record<string, ScopeValue>>
  /** Fields merged into every insert alongside `household_id` (e.g. a parent id). */
  insertDefaults?: Readonly<Record<string, ScopeValue>>
  /**
   * Other tables written alongside this one whenever a row here changes — by a
   * database trigger, or by an RPC that writes both in one transaction. A write
   * invalidates each one's `[table, householdId]` cache prefix too, so consumers
   * reading those rows refetch. The `budget_line` reconcile trigger, for
   * instance, rewrites the derived lines when a `breakdown_item`, `breakdown`,
   * `gift_budget`, `gift_recipient`, or `gift_occasion` row changes, and the Pay
   * splits tab reads those raw lines directly; `upsert_payslip_with_lines`
   * likewise writes a slip's `payslip_line` rows with the slip. A read a write
   * here moves (an RPC such as `actual_spend_by_target`) is named the same way.
   */
  alsoInvalidate?: readonly CacheName[]
}

/** A cache entry's name: a table, or a {@link useHouseholdQuery} key's first segment. */
type CacheName = HouseholdTable | (string & {})

/** The load, create, update, and remove surface of a household collection. */
export interface HouseholdCollection<RowType, CreateInput, UpdateInput> {
  rows: RowType[] | null
  /**
   * The rows exactly as PostgREST returned them, before any planning-mode
   * override layer. Identical to `rows` outside planning mode and for a table
   * planning mode does not sandbox; while the sandbox is active over a
   * whitelisted table it is the real baseline a section recomputes its proposed
   * derived view against, so the two can be shown side by side.
   */
  baselineRows: RowType[] | null
  loading: boolean
  reload: () => Promise<void>
  create: (input: CreateInput) => Promise<void>
  update: (id: string, input: UpdateInput) => Promise<void>
  remove: (id: string) => Promise<void>
}

function orderColumns(orderBy: string | readonly string[] | undefined): readonly string[] {
  if (Array.isArray(orderBy)) {
    return orderBy
  }
  return orderBy ? [orderBy as string] : []
}

async function loadRows(
  table: HouseholdTable,
  match: Readonly<Record<string, ScopeValue>>,
  order: readonly string[],
  descending = false,
): Promise<unknown> {
  let query = from(table).select('*')
  for (const [column, value] of Object.entries(match)) {
    query = query.eq(column, value)
  }
  for (const column of order) {
    query = query.order(column, { ascending: !descending })
  }
  const { data, error } = await query
  if (error) {
    throw error
  }
  return data
}

/**
 * A collection's cache key: its table, the household, and the stable scope
 * (order columns and equality filters). Two hooks reading the same table with
 * the same scope share one cache entry and one in-flight request.
 */
function collectionKey(
  table: HouseholdTable,
  householdId: string,
  matchKey: string,
  orderKey: string,
): QueryKey {
  return [table, householdId, matchKey, orderKey]
}

/**
 * The household-scoped CRUD pattern every collection hook shares: load the
 * household's rows (RLS scopes reads) with an optional order and equality
 * filters, and create, update, and remove rows. Reads are cached household-
 * scoped and revalidated in the background, so a revisit renders the cached
 * rows immediately while `loading` reports only the first, uncached load. Each
 * write invalidates every cache entry under the `[table, householdId]` prefix, so
 * both this scope and any other scope reading the same table refresh — a match-
 * scoped detail query and the unscoped roll-up of the same table stay in step.
 * A write also invalidates the `[table, householdId]` prefix of every table in
 * `alsoInvalidate`, so rows a database trigger cross-updates (e.g. the derived
 * `budget_line` rows) are refetched by their consumers too.
 * `household_id` is injected on every insert.
 */
export function useHouseholdCollection<
  T extends HouseholdTable,
  CreateInput,
  UpdateInput = CreateInput,
>(config: CollectionConfig<T>): HouseholdCollection<Row<T>, CreateInput, UpdateInput> {
  const { table } = config
  const householdId = useHouseholdId()
  const queryClient = useQueryClient()

  // Snapshot the scope so the callbacks and query key re-derive only when it
  // changes in substance, not when the config object literal is recreated each
  // render.
  const orderKey = `${orderColumns(config.orderBy).join(',')}${config.descending ? ':desc' : ''}`
  const matchKey = JSON.stringify(config.match ?? {})
  const defaultsKey = JSON.stringify(config.insertDefaults ?? {})
  const alsoInvalidateKey = (config.alsoInvalidate ?? []).join(',')
  const order = useMemo(() => orderColumns(config.orderBy), [orderKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const match = useMemo(() => config.match ?? {}, [matchKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const insertDefaults = useMemo(() => config.insertDefaults ?? {}, [defaultsKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const alsoInvalidate = useMemo(() => config.alsoInvalidate ?? [], [alsoInvalidateKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const queryKey = useMemo(
    () => collectionKey(table, householdId, matchKey, orderKey),
    [table, householdId, matchKey, orderKey],
  )

  const query = useQuery({
    queryKey,
    queryFn: async () => (await loadRows(table, match, order, config.descending)) as Row<T>[],
  })

  // Planning mode sandboxes the three cash-flow tables: reads apply the override
  // layer, writes route into it, and nothing touches PostgREST. `usePlanningMode`
  // is called unconditionally — a hook cannot be conditional — and every other
  // table, and the whole `useHouseholdUpsertCollection` path, is left untouched.
  const planning = usePlanningMode()
  const sandboxed = planning.active && isPlanningTable(table)
  const planningTable = table as PlanningTable
  const layer = sandboxed ? planning.layerFor(planningTable) : undefined
  const rows = useMemo(
    () => (sandboxed ? applyOverrides((query.data ?? []) as PlanningRow[], layer) : query.data),
    [sandboxed, query.data, layer],
  ) as Row<T>[] | undefined

  const reload = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: [table, householdId] }),
      ...alsoInvalidate.map((other) =>
        queryClient.invalidateQueries({ queryKey: [other, householdId] }),
      ),
    ])
  }, [queryClient, table, householdId, alsoInvalidate])

  const create = useCallback(
    async (input: CreateInput) => {
      const row = { ...input, ...insertDefaults, household_id: householdId }
      if (sandboxed) {
        planning.applyCreate(planningTable, { id: crypto.randomUUID(), ...row })
        return
      }
      const { error } = await from(table).insert(row)
      if (error) {
        throw error
      }
      await reload()
    },
    [sandboxed, planning, planningTable, table, insertDefaults, householdId, reload],
  )

  const update = useCallback(
    async (id: string, input: UpdateInput) => {
      if (sandboxed) {
        planning.applyUpdate(planningTable, id, input as unknown as Record<string, unknown>)
        return
      }
      const { error } = await from(table).update(input).eq('id', id)
      if (error) {
        throw error
      }
      await reload()
    },
    [sandboxed, planning, planningTable, table, reload],
  )

  const remove = useCallback(
    async (id: string) => {
      if (sandboxed) {
        planning.applyDelete(planningTable, id)
        return
      }
      const { error } = await from(table).delete().eq('id', id)
      if (error) {
        throw error
      }
      await reload()
    },
    [sandboxed, planning, planningTable, table, reload],
  )

  return {
    rows: rows ?? null,
    baselineRows: (query.data as Row<T>[] | undefined) ?? null,
    loading: query.isPending,
    reload,
    create,
    update,
    remove,
  }
}

/** The load surface of a single household-scoped read. */
export interface HouseholdQuery<T> {
  /** The value the read resolved to, or `undefined` until its first load lands. */
  data: T | undefined
  /** True only during the first, uncached load; false while a revalidation refetches. */
  loading: boolean
  /**
   * Invalidates every cache entry under the `[name, householdId]` prefix, so this
   * read and every sibling slice sharing the name refetch.
   */
  reload: () => Promise<void>
}

/**
 * The household-scoped read pattern for the data {@link useHouseholdCollection}
 * does not fit: a database view, one column of a single row, a filtered slice, or
 * an RPC result — anything that is not a table of rows the household creates,
 * updates, and removes by id. The read is cached household-scoped and revalidated
 * in the background, so a revisit renders the cached value immediately while
 * `loading` reports only the first, uncached load.
 *
 * `key` names the cache entry and always begins `[name, householdId]`, optionally
 * followed by a scope segment when one name spans several reads (the balance view
 * feeds both a full-account and a savers-only slice). {@link HouseholdQuery.reload}
 * invalidates the whole `[name, householdId]` prefix, so a write that touches the
 * underlying data refreshes every slice at once — the caller invalidates the same
 * prefix from its write methods.
 */
export function useHouseholdQuery<T>(
  key: readonly ScopeValue[],
  queryFn: () => Promise<T>,
): HouseholdQuery<T> {
  const householdId = useHouseholdId()
  const queryClient = useQueryClient()

  // Re-derive the key and its invalidation prefix only when the key changes in
  // substance, not when the caller passes a fresh array literal each render.
  const keyString = JSON.stringify(key)
  const queryKey = useMemo(() => [...key] as QueryKey, [keyString]) // eslint-disable-line react-hooks/exhaustive-deps
  const prefix = useMemo(() => [key[0], householdId] as QueryKey, [keyString, householdId]) // eslint-disable-line react-hooks/exhaustive-deps

  const query = useQuery({ queryKey, queryFn })

  const reload = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: prefix })
  }, [queryClient, prefix])

  return { data: query.data, loading: query.isPending, reload }
}

/** The load and upsert surface of a financial-year-keyed household collection. */
export interface HouseholdUpsertCollection<RowType, UpsertInput> {
  rows: RowType[] | null
  loading: boolean
  reload: () => Promise<void>
  upsert: (input: UpsertInput) => Promise<void>
}

/** Describes an upsert-only collection keyed by member and financial year. */
export interface UpsertCollectionConfig<T extends HouseholdTable> {
  /** The table the collection reads and upserts. */
  table: T
  /** Equality filters narrowing the load (the financial year). */
  match?: Readonly<Record<string, ScopeValue>>
  /** Fields merged into every upsert alongside `household_id` (the financial year). */
  insertDefaults?: Readonly<Record<string, ScopeValue>>
  /** The unique columns an upsert conflicts on. */
  onConflict: string
  /**
   * Other tables a database trigger rewrites alongside this one (see
   * {@link CollectionConfig.alsoInvalidate}) — e.g. the `gift_discretionary_budget`
   * reconcile trigger rewrites the derived `budget_line` rows.
   */
  alsoInvalidate?: readonly HouseholdTable[]
}

/**
 * The upsert variant of {@link useHouseholdCollection} for the per-member,
 * per-financial-year profile tables, whose rows are created or replaced in one
 * step rather than through separate create, update, and remove writes.
 */
export function useHouseholdUpsertCollection<T extends HouseholdTable, UpsertInput>(
  config: UpsertCollectionConfig<T>,
): HouseholdUpsertCollection<Row<T>, UpsertInput> {
  const { table, onConflict } = config
  const householdId = useHouseholdId()
  const queryClient = useQueryClient()

  const matchKey = JSON.stringify(config.match ?? {})
  const defaultsKey = JSON.stringify(config.insertDefaults ?? {})
  const alsoInvalidateKey = (config.alsoInvalidate ?? []).join(',')
  const match = useMemo(() => config.match ?? {}, [matchKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const insertDefaults = useMemo(() => config.insertDefaults ?? {}, [defaultsKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const alsoInvalidate = useMemo(() => config.alsoInvalidate ?? [], [alsoInvalidateKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const queryKey = useMemo(
    () => collectionKey(table, householdId, matchKey, ''),
    [table, householdId, matchKey],
  )

  const query = useQuery({
    queryKey,
    queryFn: async () => (await loadRows(table, match, [])) as Row<T>[],
  })

  const reload = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: [table, householdId] }),
      ...alsoInvalidate.map((other) =>
        queryClient.invalidateQueries({ queryKey: [other, householdId] }),
      ),
    ])
  }, [queryClient, table, householdId, alsoInvalidate])

  const upsert = useCallback(
    async (input: UpsertInput) => {
      const { error } = await from(table).upsert(
        { ...input, ...insertDefaults, household_id: householdId },
        { onConflict },
      )
      if (error) {
        throw error
      }
      await reload()
    },
    [table, insertDefaults, householdId, onConflict, reload],
  )

  return { rows: query.data ?? null, loading: query.isPending, reload, upsert }
}
