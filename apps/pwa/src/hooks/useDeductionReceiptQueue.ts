import { useEffect, useState } from 'react'
import {
  EXTRACTION_UNSUPPORTED_MESSAGE,
  toReadResult,
  type DeductionExtraction,
} from '../lib/deductionExtraction'
import {
  pendingReceiptsKey,
  readPendingReceipts,
  watchPendingReceipts,
  writePendingReceipts,
  type ReceiptMeta,
} from '../lib/pendingReceipts'
import { createUploadQueue, type UploadQueueStore } from '../lib/uploadQueue'
import type { DeductionAttachments } from './useDeductionAttachment'
import { useUploadQueueStore, type UploadQueue } from './useUploadQueue'

type Store = UploadQueueStore<DeductionExtraction | null, ReceiptMeta>

interface Entry {
  store: Store
  /** Points the queue at the screen's latest storage calls. */
  follow: (attachments: DeductionAttachments) => void
}

/** The queues of receipts not yet saved, by storage key, for the life of the page. */
const entries = new Map<string, Entry>()

/** Forgets every queue held in memory; for tests. */
export function resetDeductionReceiptQueues(): void {
  entries.clear()
}

function createEntry(
  attachments: DeductionAttachments,
  memberId: string,
  key: string | null,
): Entry {
  let act = attachments
  const store: Store = createUploadQueue(
    () => ({
      upload: (id, file) => act.upload(id, file),
      discard: (path) => act.discard(path),
      read: async (path, _name, { category }) =>
        toReadResult(await act.read(path, category, memberId)),
      blank: () => null,
      unsupportedMessage: EXTRACTION_UNSUPPORTED_MESSAGE,
    }),
    key === null ? [] : readPendingReceipts(key),
  )
  if (key !== null) {
    let written = store.getState().items
    store.subscribe(() => {
      const { items } = store.getState()
      writePendingReceipts(key, written, items)
      written = items
    })
    watchPendingReceipts(key, store.forget)
  }
  return {
    store,
    follow: (latest) => {
      act = latest
    },
  }
}

function sharedEntry(attachments: DeductionAttachments, memberId: string, key: string): Entry {
  const existing = entries.get(key)
  if (existing) {
    return existing
  }
  const entry = createEntry(attachments, memberId, key)
  entries.set(key, entry)
  return entry
}

/**
 * The queue of receipts waiting to be saved as `memberId`'s deductions. Each
 * receipt is stored and read into its own deduction draft, primed for the kind
 * chosen when it was added, which is also the draft's starting category. The read
 * may suggest one of `memberId`'s groups.
 *
 * The queue belongs to the signed-in member (`userMemberId`) and outlives the
 * screen: leaving neither stops the reading nor deletes a file, and once stored a
 * receipt survives a reload too. Only discarding or removing one deletes it, and
 * never a file a saved deduction references. One saved or discarded in another tab
 * goes from this one. With
 * no signed-in member the queue lasts only as long as the component.
 */
export function useDeductionReceiptQueue(
  attachments: DeductionAttachments,
  userMemberId: string | null,
  memberId: string,
): UploadQueue<DeductionExtraction | null, ReceiptMeta> {
  const key = userMemberId === null ? null : pendingReceiptsKey(userMemberId, memberId)
  const [local] = useState(() => createEntry(attachments, memberId, null))
  const entry = key === null ? local : sharedEntry(attachments, memberId, key)

  const { store, follow } = entry
  useEffect(() => follow(attachments), [follow, attachments])
  useEffect(() => {
    store.open()
    return key === null ? store.close : undefined
  }, [store, key])

  return useUploadQueueStore(store)
}
