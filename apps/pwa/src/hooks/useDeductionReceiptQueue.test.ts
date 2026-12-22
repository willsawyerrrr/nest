import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pendingReceiptsKey, type ReceiptMeta } from '../lib/pendingReceipts'
import { resetDeductionReceiptQueues, useDeductionReceiptQueue } from './useDeductionReceiptQueue'

const upload = vi.fn()
const discard = vi.fn()
const read = vi.fn()
const attachments = { upload, discard, read }
const meta: ReceiptMeta = { category: 'donation', groupId: null }
const KEY = pendingReceiptsKey('m1', 'm1')
const extraction = { model: 'm', fields: { description: 'Monitor' } }

function pdf(name = 'a.pdf') {
  return new File(['x'], name, { type: 'application/pdf' })
}

function renderQueue(user: string | null = 'm1', member = 'm1', reactStrictMode = false) {
  return renderHook(() => useDeductionReceiptQueue(attachments, user, member), {
    reactStrictMode,
  })
}

/** Stands in for reloading the page: memory goes, storage stays. */
function reload() {
  resetDeductionReceiptQueues()
}

function stored(): Record<string, Record<string, unknown>> {
  return JSON.parse(localStorage.getItem(KEY) ?? '{}')
}

beforeEach(() => {
  vi.clearAllMocks()
  upload.mockImplementation(async (id: string, file: File) => `h1/${id}/${file.name}`)
  discard.mockResolvedValue(undefined)
  read.mockResolvedValue({ status: 'read', extraction })
})

afterEach(() => {
  vi.restoreAllMocks()
  resetDeductionReceiptQueues()
  localStorage.clear()
})

describe('useDeductionReceiptQueue', () => {
  it('keeps reading after the screen is left, and shows the draft on return', async () => {
    let finish!: (outcome: unknown) => void
    read.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    const { result, unmount } = renderQueue('m1', 'm1', true)
    act(() => void result.current.add([pdf()], meta))
    await waitFor(() => expect(read).toHaveBeenCalled())

    unmount()
    await act(async () => finish({ status: 'read', extraction }))

    const { result: again } = renderQueue()
    expect(again.current.items).toMatchObject([
      { name: 'a.pdf', status: 'ready', value: extraction },
    ])
    expect(upload).toHaveBeenCalledTimes(1)
    expect(read).toHaveBeenCalledTimes(1)
    expect(discard).not.toHaveBeenCalled()
  })

  it('stores a file whose upload lands after the screen is left', async () => {
    let finish!: (path: string) => void
    upload.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    const { result, unmount } = renderQueue()
    act(() => void result.current.add([pdf()], meta))
    await waitFor(() => expect(upload).toHaveBeenCalled())

    unmount()
    await act(async () => finish('h1/a.pdf'))

    expect(discard).not.toHaveBeenCalled()
    expect(renderQueue().result.current.items).toMatchObject([{ path: 'h1/a.pdf' }])
  })

  it('restores a draft after a reload without storing or reading it again', async () => {
    const { result, unmount } = renderQueue()
    act(() => void result.current.add([pdf()], { category: 'work_expense', groupId: 'g1' }))
    await waitFor(() => expect(result.current.items[0]!.status).toBe('ready'))
    const [item] = result.current.items
    unmount()
    reload()

    expect(renderQueue().result.current.items).toEqual([{ ...item, file: null }])
    expect(upload).toHaveBeenCalledTimes(1)
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('reads a stored file again after a reload that interrupted it', async () => {
    read.mockReturnValueOnce(new Promise(() => {}))
    const { result, unmount } = renderQueue()
    act(() => void result.current.add([pdf()], meta))
    await waitFor(() => expect(read).toHaveBeenCalled())
    const { path } = result.current.items[0]!
    unmount()
    reload()

    const { result: again } = renderQueue()
    await waitFor(() => expect(again.current.items[0]!.status).toBe('ready'))
    expect(upload).toHaveBeenCalledTimes(1)
    expect(read).toHaveBeenLastCalledWith(path, 'donation', 'm1')
  })

  it('cannot restore a file that was never stored', async () => {
    upload.mockReturnValue(new Promise(() => {}))
    const { result, unmount } = renderQueue()
    act(() => void result.current.add([pdf()], meta))
    await waitFor(() => expect(upload).toHaveBeenCalled())
    unmount()
    reload()

    expect(renderQueue().result.current.items).toEqual([])
  })

  it('retries a restored failure from its stored file', async () => {
    read.mockResolvedValueOnce({ status: 'failed', message: 'busy' })
    const { result, unmount } = renderQueue()
    act(() => void result.current.add([pdf()], meta))
    await waitFor(() => expect(result.current.items[0]!.status).toBe('failed'))
    unmount()
    reload()

    const { result: again } = renderQueue()
    expect(again.current.items[0]).toMatchObject({ status: 'failed', message: 'busy' })
    act(() => again.current.retry(again.current.items[0]!.id))
    await waitFor(() => expect(again.current.items[0]!.status).toBe('ready'))
    expect(upload).toHaveBeenCalledTimes(1)
  })

  it('forgets a receipt once it is discarded or saved', async () => {
    const { result, unmount } = renderQueue()
    act(() => void result.current.add([pdf('a.pdf'), pdf('b.pdf'), pdf('c.pdf')], meta))
    await waitFor(() => expect(result.current.working).toBe(false))
    const [a, b, c] = result.current.items

    act(() => result.current.finish(a!.id, false))
    expect(discard).toHaveBeenCalledWith(a!.path)
    act(() => result.current.finish(b!.id, true))
    expect(Object.keys(stored())).toEqual([c!.id])

    // The saved row goes with the visit it was saved in.
    unmount()
    const { result: again } = renderQueue()
    expect(again.current.items.map((item) => item.name)).toEqual(['c.pdf'])

    act(() => again.current.clear())
    expect(discard).toHaveBeenCalledTimes(2)
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it("never shows another user's or another member's receipts", async () => {
    const { result } = renderQueue()
    act(() => void result.current.add([pdf()], meta))
    await waitFor(() => expect(result.current.items[0]!.status).toBe('ready'))

    expect(renderQueue('m2', 'm1').result.current.items).toEqual([])
    expect(renderQueue('m1', 'm2').result.current.items).toEqual([])
    reload()
    expect(renderQueue('m2', 'm1').result.current.items).toEqual([])
  })

  it('lasts only as long as the component with no signed-in member', async () => {
    const { result, unmount } = renderQueue(null)
    act(() => void result.current.add([pdf()], meta))
    await waitFor(() => expect(result.current.items[0]!.status).toBe('ready'))
    unmount()

    expect(discard).toHaveBeenCalledTimes(1)
    expect(localStorage).toHaveLength(0)
  })

  it('takes in a stored receipt over the limit, once, reading it if it was not', async () => {
    const { result } = renderQueue()
    act(
      () =>
        void result.current.add(
          Array.from({ length: 20 }, () => pdf()),
          meta,
        ),
    )
    await waitFor(() => expect(result.current.working).toBe(false))
    read.mockClear()

    const receipt = { id: 'x', name: 'x.pdf', path: 'h1/x.pdf', meta, readable: true }
    act(() => result.current.adopt({ ...receipt, result: null }))
    act(() => result.current.adopt({ ...receipt, result: null }))
    act(() =>
      result.current.adopt({
        ...receipt,
        id: 'y',
        result: { status: 'failed', message: 'not a receipt' },
      }),
    )
    await waitFor(() => expect(result.current.working).toBe(false))

    expect(read).toHaveBeenCalledTimes(1)
    expect(result.current.items.slice(20)).toMatchObject([
      { id: 'x', status: 'ready' },
      { id: 'y', status: 'failed', message: 'not a receipt' },
    ])
  })

  it('leaves receipts another tab added alone', async () => {
    const { result } = renderQueue()
    const other = { name: 'o.pdf', path: 'h1/o.pdf', category: 'donation', status: 'ready' }
    localStorage.setItem(KEY, JSON.stringify({ other }))

    act(() => void result.current.add([pdf()], meta))
    await waitFor(() => expect(result.current.items[0]!.status).toBe('ready'))
    act(() => result.current.clear())

    expect(stored()).toEqual({ other })
  })

  it('drops a receipt another tab saved or discarded, deleting nothing', async () => {
    const { result } = renderQueue()
    act(() => void result.current.add([pdf('a.pdf'), pdf('b.pdf')], meta))
    await waitFor(() => expect(result.current.working).toBe(false))
    const [, b] = result.current.items
    const oldValue = localStorage.getItem(KEY)
    const newValue = JSON.stringify({ [b!.id]: stored()[b!.id] })

    act(() => void window.dispatchEvent(new StorageEvent('storage', { key: 'other', oldValue })))
    expect(result.current.items).toHaveLength(2)

    localStorage.setItem(KEY, newValue)
    act(
      () =>
        void window.dispatchEvent(new StorageEvent('storage', { key: KEY, oldValue, newValue })),
    )
    expect(result.current.items).toEqual([b])
    expect(Object.keys(stored())).toEqual([b!.id])
    expect(discard).not.toHaveBeenCalled()
  })

  it("suggests one of the list's member's groups, and keeps it across a reload", async () => {
    const suggesting = { ...extraction, groupId: 'g2' }
    read.mockResolvedValue({ status: 'read', extraction: suggesting })
    const { result, unmount } = renderQueue('m1', 'm2')
    act(() => void result.current.add([pdf()], meta))
    await waitFor(() => expect(result.current.items[0]!.status).toBe('ready'))
    expect(read).toHaveBeenCalledWith(expect.any(String), 'donation', 'm2')

    unmount()
    reload()

    expect(renderQueue('m1', 'm2').result.current.items).toMatchObject([
      { status: 'ready', value: suggesting },
    ])
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('drops unusable stored entries and re-reads a draft whose reading is unusable', async () => {
    const good = { name: 'g.pdf', path: 'h1/g.pdf', category: 'donation', status: 'ready' }
    localStorage.setItem(
      KEY,
      JSON.stringify({
        a: null,
        b: { ...good, path: 3 },
        c: { ...good, category: 'other' },
        d: { ...good, status: 'saved' },
        e: { ...good, value: 'nonsense' },
      }),
    )
    const { result } = renderQueue()
    expect(result.current.items.map((item) => item.id)).toEqual(['e'])
    await waitFor(() => expect(result.current.items[0]).toMatchObject({ value: extraction }))
  })

  it.each(['{not json', '[]', '"x"', 'null'])('starts empty from %s', (value) => {
    localStorage.setItem(KEY, value)
    expect(renderQueue().result.current.items).toEqual([])
  })

  it('still works in memory when storage refuses', async () => {
    const refuse = () => {
      throw new Error('denied')
    }
    vi.spyOn(localStorage, 'getItem').mockImplementation(refuse)
    vi.spyOn(localStorage, 'setItem').mockImplementation(refuse)
    const { result, unmount } = renderQueue()
    act(() => void result.current.add([pdf()], meta))
    await waitFor(() => expect(result.current.items[0]!.status).toBe('ready'))
    unmount()

    expect(renderQueue().result.current.items).toHaveLength(1)
  })
})
