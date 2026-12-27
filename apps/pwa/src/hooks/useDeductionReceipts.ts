import { useCallback } from 'react'
import { useHouseholdId } from '../components/HouseholdProvider'
import type { Tables } from '../lib/database.types'
import {
  EXTRACTION_FAILED_MESSAGE,
  readExtraction,
  readExtractionFailure,
  type ExtractionOutcome,
} from '../lib/deductionExtraction'
import { straightenedPhoto } from '../lib/straightenedPhoto'
import { supabase } from '../lib/supabase'
import { signedUrlOptions, storageKeyName, storedContentType } from '../lib/uploadFile'
import { useHouseholdCollection } from './useCollection'
import type { DeductionCategory } from './useDeductions'
import { useCurrentFinancialYear } from './useNow'

export type DeductionReceiptRow = Tables<'deduction_receipt'>

/** The `deduction_receipt` fields an upload supplies; the household is set by the hook. */
interface DeductionReceiptInput {
  deduction_id: string
  storage_path: string
}

/** The one field a replacement changes: the object the receipt points at. */
interface DeductionReceiptReplaceInput {
  storage_path: string
}

/** The private Storage bucket receipt files live in. */
const RECEIPTS_BUCKET = 'receipts'

export interface UseDeductionReceiptsResult {
  receipts: DeductionReceiptRow[] | null
  loading: boolean
  reload: () => Promise<void>
  /**
   * Attaches `file` as a deduction's receipt: uploads it and records a receipt
   * row pointing at it, or — where `existing` is the deduction's current
   * receipt — repoints that row and deletes the object it held, best effort.
   */
  upload: (deductionId: string, file: File, existing?: DeductionReceiptRow) => Promise<void>
  /** Removes a receipt's stored file and its row. */
  remove: (receipt: DeductionReceiptRow) => Promise<void>
  /** A short-lived signed URL for viewing a stored receipt, or null on failure. */
  signedUrl: (path: string) => Promise<string | null>
  /**
   * Uploads `file` under `deductionId` in Storage without a `deduction_receipt`
   * row — for a deduction not yet created, whose receipt is written together
   * with it by `create_deduction_with_receipt`. Resolves to the object's path.
   */
  uploadPending: (deductionId: string, file: File) => Promise<string>
  /**
   * Deletes an uploaded object the member removed or gave up on before saving,
   * once a lookup has found no receipt pointing at it: a save can land without
   * its reply. A failed lookup leaves the object, since litter is better than a
   * deduction whose receipt is gone. Failures are swallowed, not surfaced.
   */
  discardPending: (path: string) => Promise<void>
  /**
   * Reads an uploaded receipt through `deduction-extract` so the add form can
   * pre-fill. `category` primes the model for the kind of document that
   * category expects — a purchase receipt/invoice for `work_expense`, a
   * donation tax receipt for `donation`, an invoice for `tax_agent_fees`.
   * Given `memberId`, the read also suggests which of that member's groups the
   * receipt belongs to.
   */
  extract: (
    path: string,
    category: DeductionCategory,
    memberId?: string,
  ) => Promise<ExtractionOutcome>
}

/** How long a receipt's signed URL stays valid, in seconds (one hour). */
const SIGNED_URL_TTL_SECONDS = 3600

/**
 * Loads and mutates the household's deduction receipts. Rows come from the
 * `deduction_receipt` table (RLS-scoped to the household); the files sit in the
 * private `receipts` Storage bucket, laid out as
 * `<household_id>/<deduction_id>/<uuid>-<file>` so the first path segment gates
 * access to the owning household.
 *
 * `upload`/`remove` act on an already-real deduction — attaching, replacing, or
 * removing the receipt shown against an existing deduction. `uploadPending`/`discardPending`/`extract` are the create flow's own: a
 * receipt picked before the deduction row exists uploads to Storage alone (no
 * `deduction_receipt` row, since `deduction_id` is a real foreign key), reads
 * through `deduction-extract` to pre-fill the add form, and is written into a
 * `deduction_receipt` row only when `create_deduction_with_receipt` creates
 * the deduction itself.
 *
 * `financialYear` (defaulting to the current one) is passed to
 * `deduction-extract` so a receipt printing a yearless date resolves within it.
 */
export function useDeductionReceipts(financialYearArg?: number): UseDeductionReceiptsResult {
  const currentFinancialYear = useCurrentFinancialYear()
  const financialYear = financialYearArg ?? currentFinancialYear
  const householdId = useHouseholdId()
  const { rows, loading, reload, create, update, remove } = useHouseholdCollection<
    'deduction_receipt',
    DeductionReceiptInput,
    DeductionReceiptReplaceInput
  >({ table: 'deduction_receipt', orderBy: 'created_at' })

  const uploadFile = useCallback(
    async (deductionId: string, file: File): Promise<string> => {
      const path = `${householdId}/${deductionId}/${crypto.randomUUID()}-${storageKeyName(file.name)}`
      const { error } = await supabase.storage.from(RECEIPTS_BUCKET).upload(path, file, {
        contentType: storedContentType(file.name),
      })
      if (error) {
        throw error
      }
      return path
    },
    [householdId],
  )

  const removeObject = useCallback(async (path: string) => {
    try {
      const { error } = await supabase.storage.from(RECEIPTS_BUCKET).remove([path])
      if (error) {
        throw error
      }
    } catch {
      // An object nobody references is litter, not a failure the member can
      // act on, so cleaning up never surfaces as a form error.
    }
  }, [])

  const discardPending = useCallback(
    async (path: string) => {
      try {
        const { data, error } = await supabase
          .from('deduction_receipt')
          .select('id')
          .eq('storage_path', path)
        if (error || data.length > 0) {
          return
        }
      } catch {
        return
      }
      await removeObject(path)
    },
    [removeObject],
  )

  const upload = useCallback(
    async (deductionId: string, file: File, existing?: DeductionReceiptRow) => {
      const storage_path = await uploadFile(deductionId, file)
      if (!existing) {
        await create({ deduction_id: deductionId, storage_path })
        return
      }
      await update(existing.id, { storage_path })
      await removeObject(existing.storage_path)
    },
    [uploadFile, create, update, removeObject],
  )

  const uploadPending = uploadFile

  const extract = useCallback(
    async (
      path: string,
      category: DeductionCategory,
      memberId?: string,
    ): Promise<ExtractionOutcome> => {
      const { data, error, response } = await supabase.functions.invoke<unknown>(
        'deduction-extract',
        {
          body: {
            path,
            category,
            financialYear,
            ...(memberId !== undefined && { memberId }),
            ...(await straightenedPhoto(RECEIPTS_BUCKET, path)),
          },
        },
      )
      if (error) {
        // A non-2xx carries the function's own specific message as JSON; a
        // transport failure carries no response at all.
        const body = response ? await response.json().catch(() => null) : null
        return readExtractionFailure(body)
      }
      // A 2xx body is read rather than trusted, so a reply the form cannot render
      // reads as a plain failure instead of throwing partway through the note.
      const extraction = readExtraction(data)
      return extraction === null
        ? { status: 'failed', message: EXTRACTION_FAILED_MESSAGE }
        : { status: 'read', extraction }
    },
    [financialYear],
  )

  const removeReceipt = useCallback(
    async (receipt: DeductionReceiptRow) => {
      const { error } = await supabase.storage.from(RECEIPTS_BUCKET).remove([receipt.storage_path])
      if (error) {
        throw error
      }
      await remove(receipt.id)
    },
    [remove],
  )

  const signedUrl = useCallback(async (path: string) => {
    const { data, error } = await supabase.storage
      .from(RECEIPTS_BUCKET)
      .createSignedUrl(path, SIGNED_URL_TTL_SECONDS, signedUrlOptions(path))
    if (error) {
      return null
    }
    return data.signedUrl
  }, [])

  return {
    receipts: rows,
    loading,
    reload,
    upload,
    remove: removeReceipt,
    signedUrl,
    uploadPending,
    discardPending,
    extract,
  }
}
