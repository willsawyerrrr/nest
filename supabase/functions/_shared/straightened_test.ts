import { assertEquals } from '@std/assert'
import { encodeBase64 } from '@std/encoding/base64'
import { MAX_STRAIGHTENED_BYTES, straightenedPhoto } from './straightened.ts'

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])

/** A JPEG-looking photo of `length` bytes, as a client sends it. */
function photo(length: number): string {
  const bytes = new Uint8Array(length)
  bytes.set(JPEG)
  return encodeBase64(bytes)
}

Deno.test('straightenedPhoto decodes a base64 JPEG', () => {
  assertEquals(straightenedPhoto(encodeBase64(JPEG)), { bytes: JPEG, contentType: 'image/jpeg' })
})

Deno.test('straightenedPhoto ignores an absent, malformed or non-JPEG value', () => {
  for (const raw of [undefined, null, 42, '', '!!!', encodeBase64(new Uint8Array([1, 2, 3]))]) {
    assertEquals(straightenedPhoto(raw), null)
  }
})

Deno.test('straightenedPhoto ignores a photo over the size limit', () => {
  assertEquals(
    straightenedPhoto(photo(MAX_STRAIGHTENED_BYTES))?.bytes.length,
    MAX_STRAIGHTENED_BYTES,
  )
  assertEquals(straightenedPhoto(photo(MAX_STRAIGHTENED_BYTES + 1)), null)
})
