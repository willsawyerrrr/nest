/**
 * The extraction flow, with its I/O injected so the ordering and the failure
 * behaviour are unit-tested without a network, a database, or a model.
 * `index.ts` wires the real household resolution, Vault key read, Storage
 * download, and Anthropic call.
 *
 * **Extraction never writes a deduction anywhere.** It returns the fields it
 * read; the client pre-fills the add-deduction form, the member confirms, and
 * the member's own save is what persists — there is deliberately no write path
 * here, matching `payslip-extract`.
 *
 * The client uploads the file first (the file is the auditable record whether
 * or not extraction succeeds — see `create_deduction_with_receipt`), so the
 * request carries the Storage object path rather than bytes. A client-supplied
 * path is not trusted: its first segment must be the caller's own household,
 * which is defence in depth on top of Storage RLS.
 *
 * The request also carries the deduction's `category` — `work_expense`,
 * `donation`, or `tax_agent_fees`, the same kind picked on the add form before
 * the file is chosen — so the model is primed for the right kind of document: a
 * genuine donation tax receipt is not a purchase receipt or invoice, and asking
 * for one rejects it outright. An absent or unrecognised category normalises to
 * `work_expense`, today's only behaviour.
 *
 * It also carries the financial year the deduction is being added to, so a
 * receipt printing a yearless date (a common Australian format) resolves within
 * that year's 1 July – 30 June window rather than whatever year the model
 * would otherwise default to. Unlike `category`, there is no sensible default
 * for a missing or malformed financial year, so the request is rejected.
 *
 * It may carry the `memberId` the deduction is for. The model is then also shown
 * that member's standard groups for the year, looked up within the caller's own
 * household, and the response names the one the receipt clearly belongs to, as
 * `fields.group_id`. The suggestion is best effort: no member, no groups, no
 * clear match, or a failed lookup leaves `group_id` out and the read unaffected.
 */

import { type DeductionExtraction, toExtraction } from './fields.ts'
import type { CandidateGroup, GroupScope } from './groups.ts'
import {
  DEDUCTION_MODEL,
  type DeductionCategory,
  maxBytesFor,
  type ModelResult,
  type ReceiptFile,
  resolveMediaType,
} from './model.ts'
import { log } from '../_shared/telemetry.ts'

/** Every `deduction.category` extraction knows how to expect a document for. */
const DEDUCTION_CATEGORIES: readonly DeductionCategory[] = [
  'work_expense',
  'donation',
  'tax_agent_fees',
]

/** What the rejection message calls a document that failed this category's check. */
const NOT_RECEIPT_MESSAGES: Record<DeductionCategory, string> = {
  work_expense: 'That file does not look like a receipt.',
  donation: 'That file does not look like a donation tax receipt.',
  tax_agent_fees: 'That file does not look like a tax agent invoice.',
}

/** Reads a raw category, defaulting to `work_expense` when absent or unrecognised. */
export function normaliseCategory(raw: unknown): DeductionCategory {
  return (DEDUCTION_CATEGORIES as readonly string[]).includes(raw as string)
    ? (raw as DeductionCategory)
    : 'work_expense'
}

/** Reads a raw financial year, or null when it is not a whole number. */
export function normaliseFinancialYear(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isInteger(raw) ? raw : null
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Reads a raw member id, or null when it is not a uuid. */
export function normaliseMemberId(raw: unknown): string | null {
  return typeof raw === 'string' && UUID.test(raw) ? raw : null
}

/** The private bucket the client uploads receipt files to. */
export const RECEIPTS_BUCKET = 'receipts'

export interface FlowResult {
  status: number
  body: unknown
}

export interface FlowError {
  status: number
  message: string
}

/** The caller's own household, resolved from their JWT. */
export interface HouseholdOutcome {
  householdId?: string
  error?: FlowError
}

/** An object read from the receipts bucket. */
export interface DownloadedObject {
  bytes: Uint8Array
  /** What Storage recorded on upload; often absent or `application/octet-stream`. */
  contentType: string | null
}

export interface ExtractDeps {
  /** Resolves the caller to their own household id, or an error outcome. */
  resolveHousehold: () => Promise<HouseholdOutcome>
  /** The Anthropic API key from Vault; null when the operator has not set it. */
  apiKey: () => Promise<string | null>
  /** Downloads the object, or null when it is not in the bucket. */
  downloadObject: (path: string) => Promise<DownloadedObject | null>
  /** Loads the member's groups the receipt might belong to. */
  loadGroups: (scope: GroupScope) => Promise<CandidateGroup[]>
  /**
   * Sends the file to the model, primed for the expected category of document and
   * for the financial year the deduction is being added to (so a yearless date
   * resolves within it), with the groups the receipt might belong to.
   */
  extract: (
    file: ReceiptFile,
    apiKey: string,
    category: DeductionCategory,
    financialYear: number,
    groups: CandidateGroup[],
  ) => Promise<ModelResult>
}

/** The successful response body. */
export interface ExtractionBody extends DeductionExtraction {
  /** The fields read, with the matched group's id when there is one. */
  fields: DeductionExtraction['fields'] & { group_id?: string }
  /** The pinned model that read the receipt, so a stale client can tell. */
  model: string
}

/** Trims a raw body value to an object path, or empty when absent or unsafe. */
export function normalisePath(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const path = raw.trim()
  if (!path || path.startsWith('/')) return ''
  const segments = path.split('/')
  // A traversal or an empty segment would let a path escape its household prefix.
  if (segments.length < 2 || segments.some((segment) => segment === '' || segment === '..')) {
    return ''
  }
  return path
}

/** The household a bucket path belongs to: its first segment. */
export function householdSegment(path: string): string {
  return path.split('/')[0]
}

/**
 * The groups to offer the model: none for a donation, which the database files
 * itself, or without a member. A failed lookup is logged and offers none.
 */
async function candidateGroups(
  category: DeductionCategory,
  scope: { householdId: string; memberId: string | null; financialYear: number },
  loadGroups: ExtractDeps['loadGroups'],
): Promise<CandidateGroup[]> {
  const { memberId } = scope
  if (category === 'donation' || memberId === null) return []
  try {
    return await loadGroups({ ...scope, memberId })
  } catch (error) {
    log.error('Loading deduction groups failed:', error)
    return []
  }
}

export async function runExtract(
  rawPath: unknown,
  rawCategory: unknown,
  rawFinancialYear: unknown,
  deps: ExtractDeps,
  rawMemberId?: unknown,
): Promise<FlowResult> {
  const path = normalisePath(rawPath)
  const category = normaliseCategory(rawCategory)
  const financialYear = normaliseFinancialYear(rawFinancialYear)
  if (!path) {
    return { status: 400, body: { error: 'A receipt file path is required.' } }
  }
  if (financialYear === null) {
    return { status: 400, body: { error: 'A financial year is required.' } }
  }

  const household = await deps.resolveHousehold()
  if (household.error || !household.householdId) {
    const error = household.error ??
      { status: 404, message: 'No household membership for this user' }
    return { status: error.status, body: { error: error.message } }
  }

  // Defence in depth over Storage RLS: the path is the client's, so it is checked
  // against the caller's own household before anything is read.
  if (householdSegment(path) !== household.householdId) {
    return { status: 403, body: { error: 'That file does not belong to your household.' } }
  }

  const apiKey = await deps.apiKey()
  if (!apiKey) {
    // An honest, specific degradation: the feature is off, not broken. The form
    // still takes the figures by hand.
    return {
      status: 503,
      body: {
        error: 'Receipt extraction is not configured. Enter the details by hand.',
        configured: false,
      },
    }
  }

  const [object, groups] = await Promise.all([
    deps.downloadObject(path),
    candidateGroups(
      category,
      {
        householdId: household.householdId,
        memberId: normaliseMemberId(rawMemberId),
        financialYear,
      },
      deps.loadGroups,
    ),
  ])
  if (!object) {
    return { status: 404, body: { error: 'That receipt file could not be found.' } }
  }
  if (object.bytes.length === 0) {
    return { status: 400, body: { error: 'That receipt file is empty.' } }
  }

  const mediaType = resolveMediaType(object.contentType, path)
  if (!mediaType) {
    return {
      status: 415,
      body: {
        error: "That file type can't be read automatically. Enter the details by hand.",
        code: 'unsupported_type',
      },
    }
  }

  const maxBytes = maxBytesFor(mediaType)
  if (object.bytes.length > maxBytes) {
    return {
      status: 413,
      body: {
        error: `That file is too large to read (${
          megabytes(object.bytes.length)
        } MB; the limit is ${megabytes(maxBytes)} MB).`,
      },
    }
  }

  const result = await deps.extract(
    { mediaType, bytes: object.bytes },
    apiKey,
    category,
    financialYear,
    groups,
  )
  if (!result.ok) return modelFailure(result)

  if (!result.fields.is_receipt) {
    return {
      status: 422,
      body: {
        error: NOT_RECEIPT_MESSAGES[category],
        notReceipt: true,
        reason: result.fields.not_receipt_reason,
      },
    }
  }

  const extraction = toExtraction(result.fields)
  const body: ExtractionBody = {
    model: DEDUCTION_MODEL,
    ...extraction,
    fields: {
      ...extraction.fields,
      ...(result.groupId !== undefined && { group_id: result.groupId }),
    },
  }
  return { status: 200, body }
}

/** One decimal place, enough for a size message. */
function megabytes(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1)
}

/** What a failure no retry can fix says: the details are typed by hand instead. */
const UNREADABLE_MESSAGE = 'The receipt could not be read. Enter the details by hand.'

/** Maps a model failure to a status the client can act on. */
function modelFailure(result: Extract<ModelResult, { ok: false }>): FlowResult {
  if (result.failure === 'no_credit') {
    // The same `503` shape as an unset key, because it is the same thing from
    // the member's side: reading is switched off pending an operator, not
    // broken and not their file. Retrying cannot help, so it is not offered.
    return {
      status: 503,
      body: {
        error:
          'Receipt reading is off until the Anthropic account is topped up. Nothing is wrong with your file — enter the details by hand.',
        outOfCredit: true,
      },
    }
  }
  if (result.failure === 'key_rejected') {
    // The third `503`, for the third thing only an operator can fix.
    return {
      status: 503,
      body: {
        error:
          'Receipt reading is off until the Anthropic API key is fixed. Nothing is wrong with your file — enter the details by hand.',
        keyRejected: true,
      },
    }
  }
  if (result.failure === 'timeout') {
    return {
      status: 504,
      body: { error: 'Reading the receipt took too long. Try again, or enter it by hand.' },
    }
  }
  if (result.failure === 'malformed') {
    return { status: 502, body: { error: UNREADABLE_MESSAGE } }
  }
  if (result.failure === 'refused') {
    // Nothing is wrong with the server: the model would not read this file.
    return {
      status: 422,
      body: { error: 'That file could not be read. Enter the details by hand.' },
    }
  }
  // A rate limit is worth passing through so the client can back off.
  if (result.status === 429) {
    return {
      status: 429,
      body: { error: 'Reading receipts is rate limited right now. Try again shortly.' },
    }
  }
  // Anything else upstream is a bad gateway from the caller's point of view, but
  // whether a retry can help depends on which side the fault is on: a `5xx` or a
  // request that never landed is a bad moment, while a `4xx` none of the cases
  // above claimed is a request the API rejected and will reject identically next
  // time, so that one is not invited to retry.
  const transient = result.status === undefined || result.status >= 500
  return {
    status: 502,
    body: {
      error: transient
        ? 'The receipt could not be read right now. Try again, or enter it by hand.'
        : UNREADABLE_MESSAGE,
    },
  }
}
