import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeWrapper } from '../test/queryWrapper'
import { useDeductionReceipts, type DeductionReceiptRow } from './useDeductionReceipts'

const { builder, bucket, invoke } = await vi.hoisted(async () => {
  const { makeSupabaseBuilder } = await import('../test/supabaseBuilder')
  return {
    builder: makeSupabaseBuilder(['select', 'insert', 'update', 'delete', 'eq', 'order']),
    bucket: {
      upload: vi.fn(),
      remove: vi.fn(),
      createSignedUrl: vi.fn(),
    },
    invoke: vi.fn(),
  }
})

const straightenedPhoto = vi.hoisted(() => vi.fn())
vi.mock('../lib/straightenedPhoto', () => ({ straightenedPhoto }))

vi.mock('../lib/supabase', () => ({
  supabase: {
    from: vi.fn(() => builder),
    storage: { from: vi.fn(() => bucket) },
    functions: { invoke },
  },
}))

const receipt: DeductionReceiptRow = {
  id: 'r1',
  deduction_id: 'd1',
  household_id: 'h1',
  storage_path: 'h1/d1/abc-receipt.pdf',
  created_at: '',
}

beforeEach(() => {
  vi.clearAllMocks()
  straightenedPhoto.mockResolvedValue({})
  builder.result = { data: [receipt], error: null }
  bucket.upload.mockResolvedValue({ data: {}, error: null })
  bucket.remove.mockResolvedValue({ data: {}, error: null })
  bucket.createSignedUrl.mockResolvedValue({ data: { signedUrl: 'https://x/y' }, error: null })
})

describe('useDeductionReceipts', () => {
  it('exposes the household receipts', async () => {
    const { result } = renderHook(() => useDeductionReceipts(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.receipts).toEqual([receipt]))
    expect(result.current.loading).toBe(false)
  })

  it('uploads a file then records a receipt row', async () => {
    const { result } = renderHook(() => useDeductionReceipts(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.receipts).not.toBeNull())

    const file = new File(['x'], 'receipt.pdf', { type: 'application/pdf' })
    await act(async () => {
      await result.current.upload('d1', file)
    })

    const [path, uploaded] = bucket.upload.mock.calls[0]!
    expect(path).toMatch(/^h1\/d1\/.*-receipt\.pdf$/)
    expect(uploaded).toBe(file)
    expect(builder.insert).toHaveBeenCalled()
  })

  it('does not record a row when the upload fails', async () => {
    bucket.upload.mockResolvedValue({ data: null, error: new Error('nope') })
    const { result } = renderHook(() => useDeductionReceipts(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.receipts).not.toBeNull())

    const file = new File(['x'], 'receipt.pdf', { type: 'application/pdf' })
    await expect(result.current.upload('d1', file)).rejects.toThrow('nope')
    expect(builder.insert).not.toHaveBeenCalled()
  })

  it('removes the stored file then deletes the row', async () => {
    const { result } = renderHook(() => useDeductionReceipts(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.receipts).not.toBeNull())

    await act(async () => {
      await result.current.remove(receipt)
    })

    expect(bucket.remove).toHaveBeenCalledWith(['h1/d1/abc-receipt.pdf'])
    expect(builder.delete).toHaveBeenCalled()
  })

  it('does not delete the row when removing the stored file fails', async () => {
    bucket.remove.mockResolvedValue({ data: null, error: new Error('nope') })
    const { result } = renderHook(() => useDeductionReceipts(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.receipts).not.toBeNull())

    await expect(result.current.remove(receipt)).rejects.toThrow('nope')
    expect(builder.delete).not.toHaveBeenCalled()
  })

  it('returns a signed URL for a stored path', async () => {
    const { result } = renderHook(() => useDeductionReceipts(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.receipts).not.toBeNull())

    const url = await result.current.signedUrl('h1/d1/abc-receipt.pdf')
    expect(url).toBe('https://x/y')
    expect(bucket.createSignedUrl).toHaveBeenCalledWith('h1/d1/abc-receipt.pdf', 3600, undefined)
  })

  it('returns null when signing the URL fails', async () => {
    bucket.createSignedUrl.mockResolvedValue({ data: null, error: new Error('nope') })
    const { result } = renderHook(() => useDeductionReceipts(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.receipts).not.toBeNull())

    expect(await result.current.signedUrl('h1/d1/abc-receipt.pdf')).toBeNull()
  })

  it('uploads a file for a not-yet-created deduction without recording a row', async () => {
    const { result } = renderHook(() => useDeductionReceipts(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.receipts).not.toBeNull())

    const file = new File(['x'], 'receipt.pdf', { type: 'application/pdf' })
    const pending = await result.current.uploadPending('d2', file)

    const [path, uploaded] = bucket.upload.mock.calls[0]!
    expect(path).toMatch(/^h1\/d2\/.*-receipt\.pdf$/)
    expect(uploaded).toBe(file)
    expect(pending).toBe(path)
    // create_deduction_with_receipt writes the row, not this call.
    expect(builder.insert).not.toHaveBeenCalled()
  })

  it('swallows a failure discarding a pending upload', async () => {
    bucket.remove.mockResolvedValue({ data: null, error: new Error('nope') })
    const { result } = renderHook(() => useDeductionReceipts(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.receipts).not.toBeNull())
    builder.result = { data: [], error: null }

    await expect(result.current.discardPending('h1/d2/uuid-receipt.pdf')).resolves.toBeUndefined()
    expect(bucket.remove).toHaveBeenCalledWith(['h1/d2/uuid-receipt.pdf'])
  })

  it('discards a file no saved deduction references', async () => {
    const { result } = renderHook(() => useDeductionReceipts(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.receipts).not.toBeNull())
    builder.result = { data: [], error: null }

    await result.current.discardPending('h1/d2/uuid-receipt.pdf')

    expect(builder.eq).toHaveBeenCalledWith('storage_path', 'h1/d2/uuid-receipt.pdf')
    expect(bucket.remove).toHaveBeenCalledWith(['h1/d2/uuid-receipt.pdf'])
  })

  it.each([
    ['a saved deduction references it', { data: [receipt], error: null }],
    ['the lookup fails', { data: null, error: new Error('nope') }],
  ])('leaves a discarded file when %s', async (_case, lookup) => {
    const { result } = renderHook(() => useDeductionReceipts(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.receipts).not.toBeNull())
    builder.result = lookup

    await result.current.discardPending(receipt.storage_path)

    expect(bucket.remove).not.toHaveBeenCalled()
  })

  it('leaves a discarded file when the lookup throws', async () => {
    const { result } = renderHook(() => useDeductionReceipts(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.receipts).not.toBeNull())
    builder.eq.mockImplementationOnce(() => {
      throw new TypeError('Failed to fetch')
    })

    await expect(result.current.discardPending(receipt.storage_path)).resolves.toBeUndefined()

    expect(bucket.remove).not.toHaveBeenCalled()
  })

  it("deletes the old file when a saved deduction's receipt is replaced", async () => {
    const { result } = renderHook(() => useDeductionReceipts(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.receipts).not.toBeNull())

    const file = new File(['x'], 'receipt-new.pdf', { type: 'application/pdf' })
    await act(() => result.current.upload('d1', file, receipt))

    expect(builder.update).toHaveBeenCalled()
    expect(builder.eq).not.toHaveBeenCalledWith('storage_path', receipt.storage_path)
    expect(bucket.remove).toHaveBeenCalledWith([receipt.storage_path])
  })

  it('reads an uploaded receipt through deduction-extract', async () => {
    invoke.mockResolvedValue({
      data: { model: 'claude-haiku-4-5-20251001', fields: { description: 'Officeworks' } },
      error: null,
      response: undefined,
    })
    const { result } = renderHook(() => useDeductionReceipts(2027), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.receipts).not.toBeNull())

    const outcome = await result.current.extract('h1/d2/uuid-receipt.pdf', 'work_expense')

    expect(invoke).toHaveBeenCalledWith('deduction-extract', {
      body: { path: 'h1/d2/uuid-receipt.pdf', category: 'work_expense', financialYear: 2027 },
    })
    expect(outcome).toEqual({
      status: 'read',
      extraction: { model: 'claude-haiku-4-5-20251001', fields: { description: 'Officeworks' } },
    })
  })

  it('sends a straightened copy of a photo', async () => {
    straightenedPhoto.mockResolvedValue({ straightened: 'anBlZw==' })
    invoke.mockResolvedValue({ data: null, error: null, response: undefined })
    const { result } = renderHook(() => useDeductionReceipts(2027), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.receipts).not.toBeNull())

    await result.current.extract('h1/d2/r.jpg', 'work_expense')

    expect(straightenedPhoto).toHaveBeenCalledWith('receipts', 'h1/d2/r.jpg')
    expect(invoke.mock.calls[0]![1].body.straightened).toBe('anBlZw==')
  })

  it('sends the member whose groups the read may suggest', async () => {
    invoke.mockResolvedValue({
      data: { model: 'm', fields: { group_id: 'g1' } },
      error: null,
      response: undefined,
    })
    const { result } = renderHook(() => useDeductionReceipts(2027), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.receipts).not.toBeNull())

    const outcome = await result.current.extract('h1/d2/r.pdf', 'work_expense', 'm1')

    expect(invoke).toHaveBeenCalledWith('deduction-extract', {
      body: {
        path: 'h1/d2/r.pdf',
        category: 'work_expense',
        financialYear: 2027,
        memberId: 'm1',
      },
    })
    expect(outcome).toEqual({
      status: 'read',
      extraction: { model: 'm', fields: {}, groupId: 'g1' },
    })
  })

  it('reads a non-2xx reply from deduction-extract into a failure state', async () => {
    invoke.mockResolvedValue({
      data: null,
      error: new Error('status 503'),
      response: new Response(
        JSON.stringify({ error: 'Receipt extraction is not configured.', configured: false }),
        { status: 503 },
      ),
    })
    const { result } = renderHook(() => useDeductionReceipts(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.receipts).not.toBeNull())

    const outcome = await result.current.extract('h1/d2/uuid-receipt.pdf', 'work_expense')

    expect(outcome).toEqual({
      status: 'not-configured',
      message: 'Receipt extraction is not configured.',
    })
  })

  it('falls back to a plain message when the failure carries no readable body', async () => {
    invoke.mockResolvedValue({
      data: null,
      error: new Error('bad gateway'),
      response: new Response('<html>502</html>', { status: 502 }),
    })
    const { result } = renderHook(() => useDeductionReceipts(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.receipts).not.toBeNull())

    expect(await result.current.extract('h1/d2/uuid-receipt.pdf', 'work_expense')).toEqual({
      status: 'failed',
      message: 'Could not read this receipt. Enter the details by hand.',
    })
  })

  it('replaces an existing receipt: uploads, repoints the row, then deletes the old object', async () => {
    const { result } = renderHook(() => useDeductionReceipts(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.receipts).not.toBeNull())

    const file = new File(['x'], 'new.pdf', { type: 'application/pdf' })
    await act(async () => {
      await result.current.upload('d1', file, receipt)
    })

    const [path] = bucket.upload.mock.calls[0]!
    expect(builder.insert).not.toHaveBeenCalled()
    expect(builder.update).toHaveBeenCalledWith({ storage_path: path })
    expect(builder.eq).toHaveBeenCalledWith('id', 'r1')
    expect(bucket.remove).toHaveBeenCalledWith([receipt.storage_path])
  })

  it('keeps the old object when repointing the row fails', async () => {
    const { result } = renderHook(() => useDeductionReceipts(), { wrapper: makeWrapper() })
    await waitFor(() => expect(result.current.receipts).not.toBeNull())

    builder.result = { data: null, error: new Error('nope') }
    const file = new File(['x'], 'new.pdf', { type: 'application/pdf' })
    await expect(result.current.upload('d1', file, receipt)).rejects.toThrow('nope')
    expect(bucket.remove).not.toHaveBeenCalled()
  })
})
