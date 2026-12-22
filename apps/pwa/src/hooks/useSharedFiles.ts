import { useEffect, useRef } from 'react'
import {
  acknowledgeSharedFiles,
  subscribeSharedFiles,
  waitingSharedFiles,
} from '../lib/nativeShare'

/**
 * Hands `onFiles` the files shared into the native app from other apps, those
 * already waiting and each one that arrives while `enabled`, then tells the
 * native side which are queued. `onFiles` returns how many, from the end, it had
 * no room for: those stay waiting, and are offered again when `open`, how many
 * files the queue holds, changes. Never fires in a browser, where nothing is
 * shared in.
 */
export function useSharedFiles(
  enabled: boolean,
  open: number,
  onFiles: (files: File[]) => number,
): void {
  const handler = useRef(onFiles)
  handler.current = onFiles

  useEffect(() => {
    if (!enabled) {
      return
    }
    const drain = () => {
      const waiting = waitingSharedFiles()
      if (waiting.length === 0) {
        return
      }
      const left = handler.current(waiting.map(({ file }) => file))
      const queued = waiting.slice(0, waiting.length - left)
      if (queued.length > 0) {
        acknowledgeSharedFiles(queued.map(({ id }) => id))
      }
    }
    drain()
    return subscribeSharedFiles(drain)
  }, [enabled, open])
}
