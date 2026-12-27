import { supabase } from './supabase'
import { isPhoto } from './uploadFile'

/** How long a photo may take to straighten before it is read as stored. */
const TIMEOUT_MS = 20_000

/** Straightens `photo` off the main thread; null when it fails or takes too long. */
function straightenInWorker(photo: Blob): Promise<Blob | null> {
  const worker = new Worker(new URL('./straighten.worker.ts', import.meta.url), { type: 'module' })
  return new Promise<Blob | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), TIMEOUT_MS)
    worker.onmessage = ({ data }: MessageEvent<Blob | null>) => {
      clearTimeout(timer)
      resolve(data)
    }
    worker.onerror = () => {
      clearTimeout(timer)
      resolve(null)
    }
    worker.postMessage(photo)
  }).finally(() => worker.terminate())
}

/** A blob's bytes in base64. */
async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

/**
 * What an extraction request carries so a stored photo is read straight: the
 * base64 JPEG of an upright, straightened copy. Empty, so the stored file is read,
 * for anything but a photo and whenever the copy cannot be made. The stored file is
 * never changed.
 */
export async function straightenedPhoto(
  bucket: string,
  path: string,
): Promise<{ straightened?: string }> {
  if (!isPhoto(path)) {
    return {}
  }
  try {
    const { data } = await supabase.storage.from(bucket).download(path)
    const copy = data && (await straightenInWorker(data))
    return copy ? { straightened: await toBase64(copy) } : {}
  } catch {
    return {}
  }
}
