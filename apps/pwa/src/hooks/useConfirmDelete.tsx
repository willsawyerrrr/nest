import { useCallback, useState } from 'react'
import { ConfirmDeleteModal, type ConfirmDeleteTarget } from '../components/ConfirmDeleteModal'

/**
 * Drives a single shared {@link ConfirmDeleteModal}: `confirm(target)` queues a
 * delete for confirmation, and `modal` is the dialog to render once. The queued
 * `onConfirm` runs on confirmation with a loading state held until it settles.
 * A failed delete keeps the dialog open with a message, the target's
 * `errorMessage` choosing it where given.
 */
export function useConfirmDelete() {
  const [target, setTarget] = useState<ConfirmDeleteTarget | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const confirm = useCallback((next: ConfirmDeleteTarget) => {
    setError(null)
    setTarget(next)
  }, [])
  const cancel = useCallback(() => setTarget(null), [])

  const run = async () => {
    if (!target) {
      return
    }
    setDeleting(true)
    setError(null)
    try {
      await target.onConfirm()
      setTarget(null)
    } catch (thrown) {
      setError(target.errorMessage?.(thrown) ?? 'Could not delete this. Please try again.')
    } finally {
      setDeleting(false)
    }
  }

  const modal = (
    <ConfirmDeleteModal
      target={target}
      deleting={deleting}
      error={error}
      onConfirm={() => void run()}
      onCancel={cancel}
    />
  )

  return { confirm, modal }
}
