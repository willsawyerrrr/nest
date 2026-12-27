import { decodeBase64 } from '@std/encoding/base64'

/** The largest straightened photo read; a bigger one is ignored. */
export const MAX_STRAIGHTENED_BYTES = 5 * 1024 * 1024

/** The straightened photo, shaped as the object a bucket download gives. */
export interface StraightenedPhoto {
  bytes: Uint8Array
  contentType: 'image/jpeg'
}

/**
 * Reads the `straightened` body value: the base64 JPEG a client made by
 * straightening the photo it stored, read in place of the stored file. Null when
 * absent, oversized or not a JPEG, so the stored file is read.
 */
export function straightenedPhoto(raw: unknown): StraightenedPhoto | null {
  if (typeof raw !== 'string' || !raw || raw.length > Math.ceil(MAX_STRAIGHTENED_BYTES / 3) * 4) {
    return null
  }
  let bytes: Uint8Array
  try {
    bytes = decodeBase64(raw)
  } catch {
    return null
  }
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  return isJpeg && bytes.length <= MAX_STRAIGHTENED_BYTES
    ? { bytes, contentType: 'image/jpeg' }
    : null
}
