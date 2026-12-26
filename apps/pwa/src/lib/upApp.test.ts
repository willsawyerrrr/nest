import { afterEach, describe, expect, it } from 'vitest'
import { canHaveUpApp } from './upApp'

const original = navigator.userAgent

/** Presents the browser as `userAgent` with `maxTouchPoints`. */
function browse(userAgent: string, maxTouchPoints = 0) {
  Object.defineProperty(navigator, 'userAgent', { value: userAgent, configurable: true })
  Object.defineProperty(navigator, 'maxTouchPoints', { value: maxTouchPoints, configurable: true })
}

afterEach(() => browse(original))

describe('canHaveUpApp', () => {
  it('is true on a phone or tablet, an iPad posing as a Mac included', () => {
    browse('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)')
    expect(canHaveUpApp()).toBe(true)
    browse('Mozilla/5.0 (Linux; Android 15)')
    expect(canHaveUpApp()).toBe(true)
    browse('Mozilla/5.0 (Macintosh)', 5)
    expect(canHaveUpApp()).toBe(true)
  })

  it('is false on a desktop', () => {
    browse('Mozilla/5.0 (Macintosh)')
    expect(canHaveUpApp()).toBe(false)
    browse('Mozilla/5.0 (Windows NT 10.0)')
    expect(canHaveUpApp()).toBe(false)
  })
})
