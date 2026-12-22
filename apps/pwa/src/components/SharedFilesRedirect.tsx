import { useEffect, useRef, useSyncExternalStore } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import {
  pendingSharedFileCount,
  sharedFileArrivals,
  subscribeSharedFiles,
} from '../lib/nativeShare'

/** Where shared receipts are reviewed. */
export const SHARED_FILES_PATH = '/deductions'

/**
 * Takes the member to their deductions screen when a file is shared into the
 * native app, so its receipt queue can pick it up. Each arrival is acted on once,
 * so files left waiting by a full queue do not hold the member there. Renders
 * nothing.
 */
export function SharedFilesRedirect() {
  const arrivals = useSyncExternalStore(subscribeSharedFiles, sharedFileArrivals)
  const handled = useRef(0)
  const { pathname } = useLocation()
  const navigate = useNavigate()

  useEffect(() => {
    if (arrivals === handled.current) {
      return
    }
    handled.current = arrivals
    if (pendingSharedFileCount() > 0 && pathname !== SHARED_FILES_PATH) {
      navigate(SHARED_FILES_PATH)
    }
  }, [arrivals, pathname, navigate])

  return null
}
