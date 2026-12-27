import { straighten } from './straighten'

/** The long edge, in pixels, a photo is reduced to. */
const MAX_EDGE = 2400

/** The photo upright, straightened and reduced, as a JPEG. */
async function copy(photo: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(photo)
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height))
  const canvas = new OffscreenCanvas(
    Math.round(bitmap.width * scale),
    Math.round(bitmap.height * scale),
  )
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  context.fillStyle = 'white'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  const straightened = straighten(context.getImageData(0, 0, canvas.width, canvas.height))
  if (straightened !== null) {
    canvas.width = straightened.width
    canvas.height = straightened.height
    const image = context.createImageData(straightened.width, straightened.height)
    image.data.set(straightened.data)
    context.putImageData(image, 0, 0)
  }
  return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 })
}

/** Answers a photo with its straightened copy, or null when the browser cannot make one. */
self.onmessage = async ({ data }: MessageEvent<Blob>) => {
  self.postMessage(await copy(data).catch(() => null))
}
