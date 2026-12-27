import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { straightenedPhoto } from './straightenedPhoto'

const { download, from } = vi.hoisted(() => {
  const download = vi.fn()
  return { download, from: vi.fn(() => ({ download })) }
})
vi.mock('./supabase', () => ({ supabase: { storage: { from } } }))

const photo = new Blob(['photo'])
const terminate = vi.fn()

/** Stands in for the worker, answering each photo with `answer`. */
function stubWorker(answer: (worker: Worker) => void) {
  vi.stubGlobal(
    'Worker',
    class {
      terminate = terminate
      postMessage() {
        answer(this as unknown as Worker)
      }
    },
  )
}

/** A worker's answer of `data`. */
function reply(data: Blob | null) {
  return (worker: Worker) => worker.onmessage?.({ data } as MessageEvent)
}

beforeEach(() => {
  vi.clearAllMocks()
  download.mockResolvedValue({ data: photo, error: null })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('straightenedPhoto', () => {
  it('carries the straightened copy of a stored photo in base64', async () => {
    stubWorker(reply(new Blob(['copy'])))

    expect(await straightenedPhoto('receipts', 'h1/d1/a.jpg')).toEqual({
      straightened: btoa('copy'),
    })
    expect(from).toHaveBeenCalledWith('receipts')
    expect(download).toHaveBeenCalledWith('h1/d1/a.jpg')
    expect(terminate).toHaveBeenCalledOnce()
  })

  it.each(['h1/d1/a.pdf', 'h1/d1/a.docx'])('does not fetch %s', async (path) => {
    expect(await straightenedPhoto('receipts', path)).toEqual({})
    expect(download).not.toHaveBeenCalled()
  })

  it('carries nothing when the photo cannot be fetched', async () => {
    download.mockResolvedValue({ data: null, error: new Error('offline') })

    expect(await straightenedPhoto('receipts', 'h1/d1/a.jpg')).toEqual({})
  })

  it('carries nothing when the browser has no worker, or it fails', async () => {
    vi.stubGlobal('Worker', undefined)
    expect(await straightenedPhoto('receipts', 'h1/d1/a.jpg')).toEqual({})

    stubWorker(reply(null))
    expect(await straightenedPhoto('receipts', 'h1/d1/a.jpg')).toEqual({})

    stubWorker((worker) => worker.onerror?.({} as ErrorEvent))
    expect(await straightenedPhoto('receipts', 'h1/d1/a.jpg')).toEqual({})
  })

  it('carries nothing when straightening takes too long', async () => {
    vi.useFakeTimers()
    stubWorker(() => {})

    const result = straightenedPhoto('receipts', 'h1/d1/a.jpg')
    await vi.advanceTimersByTimeAsync(20_000)

    expect(await result).toEqual({})
    expect(terminate).toHaveBeenCalledOnce()
  })
})
