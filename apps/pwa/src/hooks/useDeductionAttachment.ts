import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReadResult } from '../lib/bulkUpload'
import {
  EXTRACTION_UNSUPPORTED_MESSAGE,
  toReadResult,
  type DeductionExtraction,
  type ExtractionFailure,
} from '../lib/deductionExtraction'
import { prepareUpload } from '../lib/uploadFile'
import type { PrefillSummary } from './useDeductionFields'
import type { DeductionCategory } from './useDeductions'

/** What the form says when a receipt itself could not be stored. */
export const UPLOAD_FAILED_MESSAGE =
  'Could not upload this receipt. Try again, or enter the details by hand.'

/** Where attaching the receipt and reading it has got to. */
export type ExtractionState =
  | { status: 'idle' }
  | { status: 'uploading' }
  | { status: 'reading' }
  | ({ status: 'read' } & PrefillSummary)
  | ExtractionFailure

export interface DeductionAttachments {
  /** Uploads `file` under `deductionId` in Storage, without a `deduction_receipt` row. */
  upload: (deductionId: string, file: File) => Promise<string>
  /**
   * Deletes an uploaded object the member removed, replaced or gave up on,
   * unless a saved deduction references it: a save can land without its reply,
   * or in another tab. Best effort: a failure leaves an unreferenced object
   * behind, which is not worth failing the form over.
   */
  discard: (path: string) => Promise<void>
  /**
   * Reads an uploaded receipt through `deduction-extract` so the form can
   * pre-fill, primed for the category's expected kind of document. Given
   * `memberId`, it also suggests one of that member's groups.
   */
  read: (
    path: string,
    category: DeductionCategory,
    memberId?: string,
  ) => Promise<{ status: 'read'; extraction: DeductionExtraction } | ExtractionFailure>
}

/** A receipt left on a form that went away without being saved or cancelled. */
export interface UnsavedReceipt {
  /** The id the receipt is filed under. */
  id: string
  name: string
  path: string
  category: DeductionCategory
  /** Whether the file is a type the model can read. */
  readable: boolean
  /** How reading it ended, or null when it had not. */
  result: ReadResult<DeductionExtraction> | null
}

/** The stored receipt no saved deduction references yet. */
type Pending = Omit<UnsavedReceipt, 'id' | 'category'>

export interface UseDeductionAttachmentResult {
  /**
   * The id the receipt is filed under: minted once, when the add form opens,
   * and unchanged for the life of the form — so the receipt's path sits in
   * the prefix the deduction row is ultimately written under.
   */
  deductionId: string
  /** The uploaded receipt's Storage path, or null while none is attached. */
  path: string | null
  state: ExtractionState
  /** Whether the receipt is being stored or read, so the picker holds still. */
  busy: boolean
  /** Uploads a newly picked file, replacing any already attached, and reads it. */
  addFile: (file: File) => Promise<void>
  /** Removes the uploaded file, deleting its Storage object. */
  removeFile: () => Promise<void>
  /** Runs the save that writes the receipt with its deduction; once it succeeds the receipt is the deduction's. */
  save: (run: () => Promise<void>) => Promise<void>
  /** Gives the receipt up, as Cancel does: it is deleted when the form goes. */
  abandon: () => void
}

interface UseDeductionAttachmentOptions {
  attachments: DeductionAttachments
  /**
   * The deduction's category at the moment a file is read — chosen on the form
   * before the file is picked, so extraction is primed for the right kind of
   * document from the start. Read at read-time via a ref (see `extracted`
   * below), so a render that changes it before the read completes is not lost.
   */
  category: DeductionCategory
  /** Whose groups the read may suggest one of; omitted, it suggests none. */
  memberId?: string | undefined
  /** Applies a successful read to the form's fields, reporting what it did. */
  onExtracted: (extraction: DeductionExtraction) => PrefillSummary
  /** Takes over a receipt the form leaves unsaved; without it the receipt is deleted. */
  onLeave?: ((receipt: UnsavedReceipt) => void) | undefined
}

/**
 * Attaching a receipt to a deduction being added, and reading the figures off it.
 * Any type of file attaches; one the model cannot read is stored and attached
 * with a note, and the figures are typed by hand.
 *
 * The file is stored **before** the deduction row exists: `create_deduction_
 * with_receipt` takes the already-uploaded path, and Storage has no foreign
 * key, so an upload is safe ahead of the row. The deduction id is minted here,
 * the moment the add form opens, so the file lands inside the prefix the row
 * is eventually written under. Picking another file replaces the first: the
 * earlier object is deleted and the new one is read.
 *
 * A file the member removes or replaces, or gives up by cancelling, is deleted
 * again, best effort — a delete that fails is swallowed. One still attached when
 * the form goes away any other way is handed to `onLeave`, once any upload or
 * save in flight has ended: a save that succeeds keeps it. A closed tab runs none
 * of this.
 *
 * The read is primed with the deduction's `category`, chosen on the form
 * before the file is picked, so extraction expects the right kind of document
 * from the start rather than rejecting a genuine donation tax receipt for not
 * being a purchase receipt.
 */
export function useDeductionAttachment({
  attachments,
  category,
  memberId,
  onExtracted,
  onLeave,
}: UseDeductionAttachmentOptions): UseDeductionAttachmentResult {
  const [deductionId] = useState(() => crypto.randomUUID())
  const [path, setPath] = useState<string | null>(null)
  const [state, setState] = useState<ExtractionState>({ status: 'idle' })

  // The path uploaded but not yet referenced by a saved deduction. Held in a
  // ref so unmount cleanup sees the latest one without re-running on every change.
  const pending = useRef<Pending | null>(null)
  // Set once the form is gone, so an upload or save that ends afterwards settles
  // the receipt: until then its fate is not known.
  const gone = useRef(false)
  const abandoned = useRef(false)
  const storing = useRef(false)
  const saving = useRef(false)
  const leave = useRef(onLeave)
  leave.current = onLeave
  const discard = useRef(attachments.discard)
  discard.current = attachments.discard
  // Held the same way, so memoising `addFile` is real rather than defeated by a
  // caller whose callback changes identity every render.
  const extracted = useRef(onExtracted)
  extracted.current = onExtracted
  // The category at the moment the read actually runs, not the one in scope
  // when addFile was memoised.
  const categoryRef = useRef(category)
  categoryRef.current = category

  /** Hands over or deletes the receipt of a form that has gone. */
  const settle = useCallback(() => {
    const left = pending.current
    if (!gone.current || storing.current || saving.current || left === null) {
      return
    }
    pending.current = null
    if (abandoned.current || !leave.current) {
      void discard.current(left.path)
    } else {
      leave.current({ id: deductionId, category: categoryRef.current, ...left })
    }
  }, [deductionId])

  useEffect(() => {
    gone.current = false
    return () => {
      gone.current = true
      settle()
    }
  }, [settle])

  const addFile = useCallback(
    async (file: File) => {
      setState({ status: 'uploading' })

      const prepared = await prepareUpload(file)
      if (prepared.status === 'too-large') {
        setState({ status: 'failed', message: prepared.message })
        return
      }

      storing.current = true
      let stored: string
      try {
        stored = await attachments.upload(deductionId, prepared.file)
      } catch {
        storing.current = false
        setState({ status: 'failed', message: UPLOAD_FAILED_MESSAGE })
        settle()
        return
      }
      storing.current = false
      const replaced = pending.current
      const receipt: Pending = {
        name: prepared.file.name,
        path: stored,
        readable: prepared.readable,
        result: null,
      }
      pending.current = receipt
      setPath(stored)
      if (replaced !== null) {
        void discard.current(replaced.path)
      }
      if (gone.current) {
        settle()
        return
      }

      if (!prepared.readable) {
        // Attached all the same: only the reading is skipped.
        setState({ status: 'unsupported', message: EXTRACTION_UNSUPPORTED_MESSAGE })
        return
      }

      setState({ status: 'reading' })
      const outcome = await attachments.read(stored, categoryRef.current, memberId)
      if (gone.current || pending.current !== receipt) {
        return
      }
      receipt.result = toReadResult(outcome)
      if (outcome.status !== 'read') {
        setState(outcome)
        return
      }
      setState({ status: 'read', ...extracted.current(outcome.extraction) })
    },
    [attachments, deductionId, memberId, settle],
  )

  const removeFile = useCallback(async () => {
    const removed = pending.current
    pending.current = null
    setPath(null)
    setState({ status: 'idle' })
    if (removed !== null) {
      await discard.current(removed.path)
    }
  }, [])

  const save = useCallback(
    async (run: () => Promise<void>) => {
      saving.current = true
      try {
        await run()
        pending.current = null
      } finally {
        saving.current = false
        settle()
      }
    },
    [settle],
  )

  const abandon = useCallback(() => {
    abandoned.current = true
  }, [])

  return {
    deductionId,
    path,
    state,
    busy: state.status === 'uploading' || state.status === 'reading',
    addFile,
    removeFile,
    save,
    abandon,
  }
}
