import type { DeductionCategory } from '../hooks/useDeductions'
import { readExtraction, type DeductionExtraction } from './deductionExtraction'
import type { QueueItem, QueueStatus } from './uploadQueue'

/** What a queued receipt is for: its kind, and the group a payment was being added to. */
export interface ReceiptMeta {
  category: DeductionCategory
  groupId: string | null
}

export type ReceiptItem = QueueItem<DeductionExtraction | null, ReceiptMeta>

const CATEGORIES: readonly unknown[] = [
  'work_expense',
  'donation',
  'tax_agent_fees',
] satisfies DeductionCategory[]

/** The statuses a stored receipt is kept in; one being read is kept as `queued`. */
const STORED_STATUSES: readonly unknown[] = [
  'queued',
  'ready',
  'unsupported',
  'manual',
  'failed',
] satisfies QueueStatus[]

/** The localStorage key holding the receipts `userMemberId` has waiting on `memberId`'s list. */
export function pendingReceiptsKey(userMemberId: string, memberId: string): string {
  return `pending-receipts:${userMemberId}:${memberId}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The receipts in a stored value by id, unvalidated; empty when absent or unusable. */
function parseStored(value: string | null): Record<string, unknown> {
  try {
    const stored: unknown = JSON.parse(value ?? '{}')
    return isRecord(stored) ? stored : {}
  } catch {
    return {}
  }
}

function readStored(key: string): Record<string, unknown> {
  try {
    return parseStored(localStorage.getItem(key))
  } catch {
    return {}
  }
}

/** Calls `onSettled` with the ids of receipts under `key` that another tab saves or discards. */
export function watchPendingReceipts(key: string, onSettled: (ids: string[]) => void): void {
  window.addEventListener('storage', (event) => {
    if (event.key === key) {
      const after = parseStored(event.newValue)
      onSettled(Object.keys(parseStored(event.oldValue)).filter((id) => !(id in after)))
    }
  })
}

/** What was read off a stored receipt, with the group it suggested. */
function parseValue(stored: unknown): DeductionExtraction | null {
  const value = readExtraction(stored)
  return value !== null && isRecord(stored) && typeof stored.groupId === 'string'
    ? { ...value, groupId: stored.groupId }
    : value
}

/** One stored receipt as a queue item, or null when it is not one. */
function parseItem(id: string, stored: unknown): ReceiptItem | null {
  if (
    !isRecord(stored) ||
    typeof stored.name !== 'string' ||
    typeof stored.path !== 'string' ||
    !CATEGORIES.includes(stored.category) ||
    !STORED_STATUSES.includes(stored.status)
  ) {
    return null
  }
  const value = parseValue(stored.value)
  const status = stored.status as QueueStatus
  return {
    id,
    name: stored.name,
    file: null,
    meta: {
      category: stored.category as DeductionCategory,
      groupId: typeof stored.groupId === 'string' ? stored.groupId : null,
    },
    // A draft whose reading is unusable is read again.
    status: status === 'ready' && value === null ? 'queued' : status,
    path: stored.path,
    value,
    message: typeof stored.message === 'string' ? stored.message : null,
    retryable: stored.retryable !== false,
    kept: false,
    readable: stored.readable !== false,
  }
}

/** The receipts waiting under `key`, dropping any entry that is not a usable one. */
export function readPendingReceipts(key: string): ReceiptItem[] {
  return Object.entries(readStored(key)).flatMap(([id, stored]) => parseItem(id, stored) ?? [])
}

/** Whether `item` can be picked up after a reload: it is stored, and not yet saved. */
function isPending(item: ReceiptItem): boolean {
  return item.path !== null && !item.kept
}

/**
 * Writes what changed between two states of a queue under `key`. Only the
 * receipts this queue changed are touched, so two open tabs do not drop each
 * other's. A storage failure (private mode, quota) is swallowed: the queue stays
 * in memory and does not survive a reload.
 */
export function writePendingReceipts(
  key: string,
  before: readonly ReceiptItem[],
  after: readonly ReceiptItem[],
): void {
  const changed = after.filter((item) => !before.includes(item))
  const kept = new Set(after.map((item) => item.id))
  const removed = before.filter((item) => !kept.has(item.id))
  if (changed.length === 0 && removed.length === 0) {
    return
  }
  const stored = readStored(key)
  for (const { id } of removed) {
    delete stored[id]
  }
  for (const item of changed) {
    if (!isPending(item)) {
      delete stored[item.id]
      continue
    }
    const { name, path, status, value, message, retryable, readable, meta } = item
    stored[item.id] = {
      name,
      path,
      status: status === 'reading' ? 'queued' : status,
      value,
      message,
      retryable,
      readable,
      category: meta.category,
      groupId: meta.groupId,
    }
  }
  try {
    if (Object.keys(stored).length === 0) {
      localStorage.removeItem(key)
    } else {
      localStorage.setItem(key, JSON.stringify(stored))
    }
  } catch {
    // The receipts stay in memory for this session.
  }
}
