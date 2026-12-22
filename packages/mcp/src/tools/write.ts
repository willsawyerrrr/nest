import { basename } from 'node:path'
import { z } from 'zod'
import { financialYearForDate } from '@nest/tax'
import { householdFinancialYear, resolveMember, type NestContext } from '../context.ts'
import { fixedError, ToolError } from '../errors.ts'
import {
  canExtract,
  MAX_REMOTE_CONTENT_LENGTH,
  MAX_REMOTE_UPLOAD_BYTES,
  MAX_UPLOAD_BYTES,
  storageKeyName,
  storedContentType,
} from '../upload.ts'

const RECEIPTS_BUCKET = 'receipts'

export const DEDUCTION_CATEGORIES = ['work_expense', 'donation', 'tax_agent_fees'] as const
export type DeductionCategory = (typeof DEDUCTION_CATEGORIES)[number]

/** Whole cents, never a float. */
export const centsSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)

/** An ISO calendar date that exists. */
export const isoDateSchema = z.string().refine((value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value)
}, 'Expected a date as YYYY-MM-DD')

export const addWishlistItemInput = z.object({
  name: z.string().trim().min(1),
  amount_cents: centsSchema.positive(),
  member: z.string().trim().min(1).optional(),
  note: z.string().trim().min(1).optional(),
})

/**
 * Adds an item to the household's wishlist. `member` (a name) tags whose wish it
 * is; the tag is a display label only.
 */
export async function addWishlistItem(
  ctx: NestContext,
  input: z.infer<typeof addWishlistItemInput>,
) {
  const member = input.member === undefined ? null : await resolveMember(ctx, input.member)
  const { data, error } = await ctx.supabase
    .from('wishlist_item')
    .insert({
      household_id: ctx.householdId,
      name: input.name,
      amount_cents: input.amount_cents,
      member_id: member?.id ?? null,
      note: input.note ?? null,
    })
    .select('id')
    .single()
  if (error || !data) {
    throw fixedError('save_failed')
  }
  return {
    id: (data as { id: string }).id,
    name: input.name,
    amount_cents: input.amount_cents,
    member: member?.name ?? null,
    note: input.note ?? null,
  }
}

const deductionDetails = z.object({
  category: z.enum(DEDUCTION_CATEGORIES).default('work_expense'),
  member: z.string().trim().min(1).optional(),
  description: z.string().trim().min(1).optional(),
  amount_cents: centsSchema.optional(),
  deduction_date: isoDateSchema.optional(),
  financial_year: z.number().int().min(2000).max(2100).optional(),
})

/** Over stdio the document is a local file. */
export const createDeductionInput = deductionDetails.extend({
  file_path: z.string().trim().min(1),
})

/** Over HTTP there is no shared disk, so the document travels as base64. */
export const createDeductionRemoteInput = deductionDetails.extend({
  filename: z.string().trim().min(1).max(255),
  content: z.string().min(1).max(MAX_REMOTE_CONTENT_LENGTH),
})

/** A field the document does not show is reported as null, read as absent. */
function shown<T extends z.ZodType>(schema: T) {
  return schema.nullish().transform((value) => value ?? undefined)
}

const extractionBody = z.object({
  model: z.string(),
  fields: z
    .object({
      description: shown(z.string()),
      deduction_date: shown(isoDateSchema),
      amount_cents: shown(centsSchema),
      // Only a suggestion, so a malformed one is dropped rather than failing the read.
      group_id: z.uuid().optional().catch(undefined),
    })
    .partial()
    .default({}),
})

type ExtractedFields = z.infer<typeof extractionBody>['fields']

const EXTRACTION_MESSAGES = {
  extraction_unavailable:
    'Reading documents is switched off for this household. Provide description, amount_cents and deduction_date.',
  extraction_not_receipt:
    'The file does not look like the document this category expects. Check the file or the category, or provide description, amount_cents and deduction_date.',
  extraction_unsupported_type:
    'This file type cannot be read automatically. Provide description, amount_cents and deduction_date.',
  extraction_failed:
    'The document could not be read. Provide description, amount_cents and deduction_date.',
} as const

type ExtractionFailureCode = keyof typeof EXTRACTION_MESSAGES

function extractionError(code: ExtractionFailureCode): ToolError {
  return new ToolError(code, EXTRACTION_MESSAGES[code])
}

/** Maps a non-2xx `deduction-extract` body onto a stable code; the body itself is never relayed. */
function extractionFailureCode(body: unknown): ExtractionFailureCode {
  const detail = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
  if (detail.code === 'unsupported_type') return 'extraction_unsupported_type'
  if (detail.configured === false || detail.outOfCredit === true || detail.keyRejected === true) {
    return 'extraction_unavailable'
  }
  if (detail.notReceipt === true) return 'extraction_not_receipt'
  return 'extraction_failed'
}

async function extractFields(
  ctx: NestContext,
  path: string,
  category: DeductionCategory,
  financialYear: number,
  memberId: string,
): Promise<ExtractedFields> {
  const { data, error } = await ctx.supabase.functions.invoke<unknown>('deduction-extract', {
    body: { path, category, financialYear, memberId },
  })
  if (error) {
    const response = (error as { context?: unknown }).context
    const body = response instanceof Response ? await response.json().catch(() => null) : null
    throw extractionError(extractionFailureCode(body))
  }
  const parsed = extractionBody.safeParse(data)
  if (!parsed.success) {
    throw extractionError('extraction_failed')
  }
  return parsed.data.fields
}

/**
 * The group a read matched, or null unless the deduction can be filed in it: a
 * group holds one member's payments for one financial year, and the deduction's
 * year comes from its date rather than the year the document was read for.
 */
async function matchedGroup(
  ctx: NestContext,
  groupId: string | undefined,
  memberId: string,
  financialYear: number,
): Promise<{ id: string; name: string } | null> {
  if (groupId === undefined) return null
  const { data } = await ctx.supabase
    .from('deduction_group')
    .select('id, name')
    .eq('id', groupId)
    .eq('household_id', ctx.householdId)
    .eq('member_id', memberId)
    .eq('financial_year', financialYear)
    .eq('kind', 'standard')
    .maybeSingle()
  return data as { id: string; name: string } | null
}

/** Deletes an uploaded object no deduction references. Best effort, never surfaced. */
async function discardUpload(ctx: NestContext, path: string): Promise<void> {
  try {
    await ctx.supabase.storage.from(RECEIPTS_BUCKET).remove([path])
  } catch {
    // The object is unreferenced either way.
  }
}

/** Creates a deduction from a local document, read from `file_path`. */
export async function createDeductionFromDocument(
  ctx: NestContext,
  input: z.infer<typeof createDeductionInput>,
) {
  let bytes: Uint8Array
  try {
    bytes = await ctx.readFile(input.file_path)
  } catch {
    throw fixedError('file_unreadable')
  }
  if (bytes.byteLength > MAX_UPLOAD_BYTES) {
    throw fixedError('file_too_large')
  }
  return createDeductionFromBytes(ctx, input, basename(input.file_path), bytes)
}

/** Creates a deduction from a document sent as base64 `content` named `filename`. */
export async function createDeductionFromContent(
  ctx: NestContext,
  input: z.infer<typeof createDeductionRemoteInput>,
) {
  const content = input.content.replace(/\s+/g, '')
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(content) || content.length % 4 === 1) {
    throw fixedError('invalid_content')
  }
  const bytes = Buffer.from(content, 'base64')
  if (bytes.byteLength > MAX_REMOTE_UPLOAD_BYTES) {
    throw fixedError('file_too_large')
  }
  return createDeductionFromBytes(ctx, input, basename(input.filename), bytes)
}

/**
 * Creates a deduction from a document's bytes. The file is uploaded to the
 * `receipts` bucket under `<household_id>/<deduction_id>/…` with a client-minted
 * id, read through `deduction-extract` to fill the details the caller did not
 * state, and written with its receipt in one transaction by
 * `create_deduction_with_receipt`. Caller-supplied values always win over
 * extracted ones. A read also files the deduction in the member's existing group
 * the document clearly belongs to, if any. A failure after the upload deletes the
 * stored file.
 */
async function createDeductionFromBytes(
  ctx: NestContext,
  input: z.infer<typeof deductionDetails>,
  fileName: string,
  bytes: Uint8Array,
) {
  const member = await resolveMember(ctx, input.member)

  const deductionId = ctx.randomUUID()
  const objectPath = `${ctx.householdId}/${deductionId}/${ctx.randomUUID()}-${storageKeyName(fileName)}`
  const { error: uploadError } = await ctx.supabase.storage
    .from(RECEIPTS_BUCKET)
    .upload(objectPath, bytes, { contentType: storedContentType(fileName) })
  if (uploadError) {
    throw fixedError('upload_failed')
  }

  try {
    const stated = {
      description: input.description,
      amount_cents: input.amount_cents,
      deduction_date: input.deduction_date,
    }
    const complete = Object.values(stated).every((value) => value !== undefined)

    let extracted: ExtractedFields = {}
    if (!complete) {
      if (!canExtract(fileName)) {
        throw extractionError('extraction_unsupported_type')
      }
      const hintYear =
        input.deduction_date !== undefined
          ? financialYearForDate(new Date(`${input.deduction_date}T00:00:00Z`))
          : (input.financial_year ?? (await householdFinancialYear(ctx)))
      extracted = await extractFields(ctx, objectPath, input.category, hintYear, member.id)
    }

    const description = stated.description ?? extracted.description
    const amountCents = stated.amount_cents ?? extracted.amount_cents
    const deductionDate = stated.deduction_date ?? extracted.deduction_date
    const missing = [
      description === undefined && 'description',
      amountCents === undefined && 'amount_cents',
      deductionDate === undefined && 'deduction_date',
    ].filter((name): name is string => name !== false)
    if (description === undefined || amountCents === undefined || deductionDate === undefined) {
      throw new ToolError(
        'incomplete_details',
        `The document did not show: ${missing.join(', ')}. Provide them and try again.`,
      )
    }

    const financialYear = financialYearForDate(new Date(`${deductionDate}T00:00:00Z`))
    const group = await matchedGroup(ctx, extracted.group_id, member.id, financialYear)
    const { error } = await ctx.supabase.rpc('create_deduction_with_receipt', {
      p_deduction: {
        id: deductionId,
        household_id: ctx.householdId,
        member_id: member.id,
        description,
        amount_cents: amountCents,
        deduction_date: deductionDate,
        financial_year: financialYear,
        category: input.category,
        group_id: group?.id ?? null,
      },
      p_receipt_path: objectPath,
    })
    if (error) {
      throw fixedError('save_failed')
    }

    const fromDocument = (Object.keys(stated) as (keyof typeof stated)[]).filter(
      (key) => stated[key] === undefined,
    )
    return {
      id: deductionId,
      member: member.name,
      category: input.category,
      description,
      amount_cents: amountCents,
      deduction_date: deductionDate,
      financial_year: financialYear,
      group_id: group?.id ?? null,
      group: group?.name ?? null,
      fields_read_from_document: fromDocument,
      note:
        fromDocument.length > 0
          ? `Fields read from the document were extracted by AI; check them against it.${group ? ' The group was also chosen by AI; change it with update_deduction.' : ''}`
          : null,
    }
  } catch (error) {
    await discardUpload(ctx, objectPath)
    throw error
  }
}
