import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  createUploadQueue,
  type UploadQueueActions,
  type UploadQueueOptions,
  type UploadQueueState,
  type UploadQueueStore,
} from '../lib/uploadQueue'

export interface UploadQueue<T, M> extends UploadQueueState<T, M>, UploadQueueActions<T, M> {
  /** Whether any file is still waiting or being read. */
  working: boolean
}

/** Renders `store`, whatever its lifetime. */
export function useUploadQueueStore<T, M>(store: UploadQueueStore<T, M>): UploadQueue<T, M> {
  const state = useSyncExternalStore(store.subscribe, store.getState)
  return {
    ...store,
    ...state,
    working: state.items.some((item) => item.status === 'queued' || item.status === 'reading'),
  }
}

/**
 * An upload queue that lives as long as the component: leaving it deletes every
 * stored file no saved record references. See {@link createUploadQueue}.
 */
export function useUploadQueue<T, M>(options: UploadQueueOptions<T, M>): UploadQueue<T, M> {
  const latest = useRef(options)
  latest.current = options
  const [store] = useState(() => createUploadQueue<T, M>(() => latest.current))

  useEffect(() => {
    store.open()
    return store.close
  }, [store])

  return useUploadQueueStore(store)
}
