import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { straighten } from './straighten'

vi.mock('./straighten', () => ({ straighten: vi.fn() }))

const jpeg = new Blob(['jpeg'], { type: 'image/jpeg' })
const context = {
  fillStyle: '',
  fillRect: vi.fn(),
  drawImage: vi.fn(),
  getImageData: vi.fn(() => 'pixels'),
  createImageData: vi.fn((width: number, height: number) => ({
    data: new Uint8ClampedArray(width * height * 4),
  })),
  putImageData: vi.fn(),
}
const canvases: FakeCanvas[] = []

class FakeCanvas {
  convertToBlob = vi.fn(async () => jpeg)
  constructor(
    public width: number,
    public height: number,
  ) {
    canvases.push(this)
  }
  getContext() {
    return context
  }
}

const bitmap = { width: 4800, height: 3600, close: vi.fn() }
const postMessage = vi.fn()

/** The worker's answer to a photo. */
async function answer(): Promise<unknown> {
  await self.onmessage!(new MessageEvent('message', { data: new Blob(['photo']) }))
  return postMessage.mock.lastCall![0]
}

beforeEach(async () => {
  vi.clearAllMocks()
  canvases.length = 0
  vi.stubGlobal('OffscreenCanvas', FakeCanvas)
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => bitmap),
  )
  vi.stubGlobal('self', { postMessage })
  vi.resetModules()
  await import('./straighten.worker')
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('straighten worker', () => {
  it('answers with the straightened photo at its own size', async () => {
    const data = new Uint8ClampedArray(2 * 3 * 4).fill(7)
    vi.mocked(straighten).mockReturnValue({ width: 2, height: 3, data })

    expect(await answer()).toBe(jpeg)
    expect(canvases[0]).toMatchObject({ width: 2, height: 3 })
    expect(context.putImageData).toHaveBeenCalledWith({ data }, 0, 0)
    expect(bitmap.close).toHaveBeenCalled()
  })

  it('answers with the reduced photo when there is nothing to straighten', async () => {
    vi.mocked(straighten).mockReturnValue(null)

    expect(await answer()).toBe(jpeg)
    expect(canvases[0]).toMatchObject({ width: 2400, height: 1800 })
    expect(context.putImageData).not.toHaveBeenCalled()
  })

  it('answers with null when the photo cannot be opened', async () => {
    vi.mocked(createImageBitmap).mockRejectedValue(new Error('unreadable'))

    expect(await answer()).toBeNull()
  })
})
