import { MAX_BATCH_FILES, READ_CONCURRENCY, type ReadResult } from './bulkUpload'
import { prepareUpload } from './uploadFile'

/** What the queue says when a file could not be stored. */
export const QUEUE_UPLOAD_FAILED_MESSAGE =
  'Could not upload this file. Try again, or remove it and enter the details by hand.'

/**
 * Where one file has got to. `unsupported` and `manual` both hold a stored file
 * with a blank draft: a type that cannot be read, and a file whose reading
 * failed and the member chose to enter by hand.
 */
export type QueueStatus =
  'queued' | 'reading' | 'ready' | 'unsupported' | 'manual' | 'failed' | 'saved'

/** One picked file, with the draft read from it once there is one. */
export interface QueueItem<T, M> {
  /** Minted when the file is added; the record it becomes is written under it, so a retried save cannot duplicate it. */
  id: string
  /** The file's name, as the member picked it. */
  name: string
  /** The picked file, or null for one that joined the queue already stored. */
  file: File | null
  /** What the surface asked for when it added the file, such as a deduction's category. */
  meta: M
  status: QueueStatus
  /** Where the file is stored, or null until it has been uploaded. */
  path: string | null
  /** What was read, or the blank draft for a file entered by hand. */
  value: T | null
  /** Why the file failed or was not read. */
  message: string | null
  /** Whether trying again can help: false for a file over the size limit. */
  retryable: boolean
  /** Whether a saved record references the stored file, so it must not be deleted. */
  kept: boolean
  /** Whether the stored file is a type the model can read. */
  readable: boolean
}

/** The statuses that carry a draft the member can review and save. */
export const DRAFT_STATUSES: readonly QueueStatus[] = ['ready', 'unsupported', 'manual']

export interface UploadQueueOptions<T, M> {
  /** Stores `file` under `id` and resolves to its path. */
  upload: (id: string, file: File) => Promise<string>
  /** Deletes a stored file no record references. Best effort. */
  discard: (path: string) => Promise<void>
  /** Reads a stored file. */
  read: (path: string, name: string, meta: M) => Promise<ReadResult<T>>
  /** The draft for a file entered by hand. */
  blank: () => T
  /** What a file of a type the model cannot read is told. */
  unsupportedMessage: string
}

/** A file stored outside the queue, for {@link UploadQueueActions.adopt}. */
export interface StoredFile<T, M> {
  id: string
  name: string
  path: string
  meta: M
  readable: boolean
  /** How reading it ended, or null for the queue to read it. */
  result: ReadResult<T> | null
}

/** What the queue shows. */
export interface UploadQueueState<T, M> {
  items: QueueItem<T, M>[]
  /** The reason the queue stopped, while it is stopped. */
  halted: string | null
  /** How many files the last `add` left out for being over the batch limit. */
  skipped: number
}

export interface UploadQueueActions<T, M> {
  /** Queues `files`, up to the batch limit; returns how many were left out. */
  add: (files: File[], meta: M) => number
  /** Takes in a file that is already stored, whatever the batch limit; an id already queued is ignored. */
  adopt: (stored: StoredFile<T, M>) => void
  /** Takes a file out and deletes its stored copy unless a record references it. */
  remove: (id: string) => void
  /** Queues a failed file to be read again, without storing it twice. */
  retry: (id: string) => void
  /** Turns a failed, stored file into a blank draft to fill in by hand. */
  enterByHand: (id: string) => void
  /** Records that a saved record references the stored file. */
  keep: (id: string) => void
  /** Ends a file's review: `saved` leaves it as a saved row, otherwise it is removed. */
  finish: (id: string, saved: boolean) => void
  /** Removes every file that is not saved, deleting what no record references. */
  clear: () => void
}

/** The queue itself, apart from any component: subscribe to it to render it. */
export interface UploadQueueStore<T, M> extends UploadQueueActions<T, M> {
  getState: () => UploadQueueState<T, M>
  subscribe: (listener: () => void) => () => void
  /** Drops files settled elsewhere, touching nothing stored. */
  forget: (ids: readonly string[]) => void
  /** Starts a visit to the review: drops the rows an earlier one left saved, and starts what is waiting. */
  open: () => void
  /** Deletes every stored file no record references, and any upload still to land. */
  close: () => void
}

/**
 * The queue behind every bulk upload: each file is stored, then read, then
 * handed back as a draft for the member to review. At most
 * {@link READ_CONCURRENCY} files are in flight at once, and each file's outcome
 * is its own — an unreadable, oversized, or unsupported file never stops the
 * others. Only a failure every file would meet (`halt`) stops the queue, leaving
 * the files not yet read marked failed with the same message so the API is not
 * hit once per file.
 *
 * The queue never writes a record. Each file's id is minted here, the stored file
 * is deleted when its draft is discarded, the file removed, or the queue closed
 * (unless a saved record references it), and a file that has been stored is not
 * stored or read again by a retry that does not need to.
 *
 * `options` is called for on each use, so it can follow a component's latest
 * props. `initial` seeds the queue; nothing in it starts until `open`.
 */
export function createUploadQueue<T, M>(
  options: () => UploadQueueOptions<T, M>,
  initial: QueueItem<T, M>[] = [],
): UploadQueueStore<T, M> {
  let state: UploadQueueState<T, M> = { items: initial, halted: null, skipped: 0 }
  let closed = false
  const listeners = new Set<() => void>()

  const set = (changes: Partial<UploadQueueState<T, M>>) => {
    state = { ...state, ...changes }
    for (const listener of listeners) {
      listener()
    }
  }
  const patch = (id: string, changes: Partial<QueueItem<T, M>>) =>
    set({ items: state.items.map((item) => (item.id === id ? { ...item, ...changes } : item)) })
  const find = (id: string) => state.items.find((item) => item.id === id)

  /** Deletes the stored file of each item no record references. */
  const discardUnreferenced = (items: QueueItem<T, M>[]) => {
    for (const item of items) {
      if (item.path !== null && !item.kept) {
        void options().discard(item.path)
      }
    }
  }

  /** Starts queued files until {@link READ_CONCURRENCY} are in flight. */
  const pump = () => {
    if (closed) {
      return
    }
    let free = READ_CONCURRENCY - state.items.filter((item) => item.status === 'reading').length
    for (const item of state.items) {
      if (free > 0 && item.status === 'queued') {
        free--
        patch(item.id, { status: 'reading' })
        void process(item.id)
      }
    }
  }

  const unsupported = (id: string, message: string) =>
    patch(id, { status: 'unsupported', value: options().blank(), message })

  /** Records how reading a file ended. */
  const settle = (id: string, result: ReadResult<T>) => {
    switch (result.status) {
      case 'read':
        patch(id, { status: 'ready', value: result.value, message: null })
        break
      case 'unsupported':
        unsupported(id, result.message)
        break
      case 'failed':
        patch(id, { status: 'failed', message: result.message })
        break
      case 'halt':
        set({
          halted: result.message,
          items: state.items.map((item) =>
            item.id === id || item.status === 'queued'
              ? { ...item, status: 'failed', message: result.message }
              : item,
          ),
        })
        break
    }
  }

  const process = async (id: string) => {
    const { file, path: storedPath } = find(id)!
    if (storedPath === null) {
      // Only a picked file joins the queue without a path.
      const prepared = await prepareUpload(file!)
      if (!find(id)) {
        return
      }
      if (prepared.status === 'too-large') {
        patch(id, { status: 'failed', message: prepared.message, retryable: false })
        pump()
        return
      }
      let path: string
      try {
        path = await options().upload(id, prepared.file)
      } catch {
        if (find(id)) {
          patch(id, { status: 'failed', message: QUEUE_UPLOAD_FAILED_MESSAGE })
          pump()
        }
        return
      }
      if (closed || !find(id)) {
        // Nothing holds this path: its row was removed, or the queue closed,
        // while the upload was in flight.
        void options().discard(path)
        return
      }
      patch(id, { path, readable: prepared.readable })
    }

    const { path, name, meta, readable } = find(id)!
    if (!readable) {
      unsupported(id, options().unsupportedMessage)
      pump()
      return
    }

    const result = await options().read(path!, name, meta)
    if (!find(id)) {
      return
    }
    settle(id, result)
    pump()
  }

  const remove = (id: string) => {
    discardUnreferenced(state.items.filter((item) => item.id === id))
    set({ items: state.items.filter((item) => item.id !== id) })
    pump()
  }

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    forget: (ids) => {
      if (state.items.some((item) => ids.includes(item.id))) {
        set({ items: state.items.filter((item) => !ids.includes(item.id)) })
        pump()
      }
    },
    open: () => {
      closed = false
      set({ items: state.items.filter((item) => item.status !== 'saved'), skipped: 0 })
      pump()
    },
    close: () => {
      closed = true
      discardUnreferenced(state.items)
    },
    add: (files, meta) => {
      const open = state.items.filter((item) => item.status !== 'saved').length
      const accepted = files.slice(0, Math.max(0, MAX_BATCH_FILES - open))
      if (accepted.length > 0) {
        set({
          halted: null,
          items: [
            ...state.items,
            ...accepted.map((file): QueueItem<T, M> => ({
              id: crypto.randomUUID(),
              name: file.name,
              file,
              meta,
              status: 'queued',
              path: null,
              value: null,
              message: null,
              retryable: true,
              kept: false,
              readable: true,
            })),
          ],
        })
        pump()
      }
      const left = files.length - accepted.length
      set({ skipped: left })
      return left
    },
    adopt: ({ id, name, path, meta, readable, result }) => {
      if (find(id)) {
        return
      }
      const item: QueueItem<T, M> = {
        id,
        name,
        file: null,
        meta,
        status: 'queued',
        path,
        value: null,
        message: null,
        retryable: true,
        kept: false,
        readable,
      }
      set({ items: [...state.items, item] })
      if (result !== null) {
        settle(id, result)
      }
      pump()
    },
    remove,
    retry: (id) => {
      set({ halted: null })
      patch(id, { status: 'queued', message: null })
      pump()
    },
    enterByHand: (id) => patch(id, { status: 'manual', value: options().blank() }),
    keep: (id) => patch(id, { kept: true }),
    finish: (id, saved) => {
      if (saved) {
        patch(id, { status: 'saved', kept: true })
      } else {
        remove(id)
      }
    },
    clear: () => {
      discardUnreferenced(state.items)
      set({ items: [], halted: null, skipped: 0 })
    },
  }
}
