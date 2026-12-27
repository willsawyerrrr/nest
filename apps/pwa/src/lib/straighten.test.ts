import { describe, expect, it } from 'vitest'
import { findPage, flatten, measureTilt, straighten, turn, type Pixels } from './straighten'

/** A light page of dashed dark lines, as text falls on one. */
function page(width = 800, height = 1000, lines = 12): Pixels {
  const data = new Uint8ClampedArray(width * height * 4).fill(255)
  const paint = (x: number, y: number) => {
    data.fill(40, (y * width + x) * 4, (y * width + x) * 4 + 3)
  }
  for (let line = 0; line < lines; line++) {
    for (let y = 0; y < 10; y++) {
      for (let x = 100; x < 700; x++) {
        // Gaps of differing length between words, so no upright line forms.
        if ((x + line * 37) % (60 + (line % 5) * 9) > 14) {
          paint(x, 150 + line * 55 + y)
        }
      }
    }
  }
  return { width, height, data }
}

/** `photo` centred on a dark surface `margin` wider on every side. */
function onDesk(photo: Pixels, margin: number): Pixels {
  const [width, height] = [photo.width + 2 * margin, photo.height + 2 * margin]
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < data.length; i += 4) {
    data.set([50, 45, 40, 255], i)
  }
  for (let y = 0; y < photo.height; y++) {
    const row = photo.data.subarray(y * photo.width * 4, (y + 1) * photo.width * 4)
    data.set(row, ((y + margin) * width + margin) * 4)
  }
  return { width, height, data }
}

/** The middle of `photo`, `margin` in from every side. */
function middle(photo: Pixels, margin: number): Pixels {
  const [width, height] = [photo.width - 2 * margin, photo.height - 2 * margin]
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    const start = ((y + margin) * photo.width + margin) * 4
    data.set(photo.data.subarray(start, start + width * 4), y * width * 4)
  }
  return { width, height, data }
}

describe('measureTilt', () => {
  it.each([-20, -5, 0, 7.5, 18])('finds text turned %d degrees anticlockwise', (degrees) => {
    expect(measureTilt(turn(page(), degrees))?.degrees).toBeCloseTo(-degrees, 0)
  })

  it('finds a tilt between half degrees', () => {
    expect(Math.abs(measureTilt(turn(page(), 7.3))!.degrees + 7.3)).toBeLessThan(0.2)
  })

  it('finds none when the text is turned as far as is looked for', () => {
    expect(measureTilt(turn(page(), 30))).toBeNull()
  })

  it('finds none on a page without text', () => {
    expect(measureTilt(page(800, 1000, 0))).toBeNull()
  })

  it('finds none on speckle that forms no lines', () => {
    const speckled = page(800, 1000, 0)
    let seed = 1
    for (let i = 0; i < 20_000; i++) {
      seed = (seed * 48_271) % 2_147_483_647
      speckled.data.fill(0, (seed % 800_000) * 4, (seed % 800_000) * 4 + 3)
    }
    expect(measureTilt(speckled)).toBeNull()
  })
})

describe('findPage and flatten', () => {
  it('finds a page on a darker surface and cuts it out', () => {
    const quad = findPage(onDesk(page(), 60))
    expect(quad).not.toBeNull()
    const flat = flatten(onDesk(page(), 60), quad!)
    expect(Math.abs(flat.width - 800)).toBeLessThan(10)
    expect(Math.abs(flat.height - 1000)).toBeLessThan(10)
    expect(Math.abs(measureTilt(flat)!.degrees)).toBeLessThan(0.3)
  })

  it('ignores a smaller light area beside the page', () => {
    const photo = onDesk(page(), 60)
    const quad = findPage(photo)
    for (let y = 1080; y < 1100; y++) {
      photo.data.fill(255, (y * 920 + 880) * 4, (y * 920 + 900) * 4)
    }
    expect(findPage(photo)).toEqual(quad)
  })

  it('finds none where the page fills the photo', () => {
    expect(findPage(page())).toBeNull()
  })

  it('finds none where the page is a small part of the photo', () => {
    expect(findPage(onDesk(page(), 500))).toBeNull()
  })

  it('finds none in a photo with nothing light in it', () => {
    const dark = page(800, 1000, 0)
    dark.data.fill(0)
    expect(findPage(dark)).toBeNull()
  })

  it('finds none where the light area is only an outline', () => {
    const outline = onDesk(page(800, 1000, 0), 60)
    for (let y = 160; y < 960; y++) {
      outline.data.fill(45, (y * 920 + 160) * 4, (y * 920 + 760) * 4)
    }
    expect(findPage(outline)).toBeNull()
  })

  it('squares a page seen at an angle', () => {
    const photo = page()
    const quad = [
      { x: 60, y: 20 },
      { x: 780, y: 60 },
      { x: 700, y: 980 },
      { x: 30, y: 900 },
    ] as const
    const flat = flatten(photo, quad)
    const near = (x: number, y: number, from: { x: number; y: number }) => {
      const i = (y * flat.width + x) * 4
      const j = (Math.round(from.y) * photo.width + Math.round(from.x)) * 4
      expect(Math.abs(flat.data[i]! - photo.data[j]!)).toBeLessThan(120)
    }
    near(0, 0, quad[0])
    near(flat.width - 1, 0, quad[1])
    near(flat.width - 1, flat.height - 1, quad[2])
    near(0, flat.height - 1, quad[3])
  })
})

describe('straighten', () => {
  it('leaves a level photo alone', () => {
    expect(straighten(page())).toBeNull()
  })

  it('leaves a photo without text alone', () => {
    expect(straighten(turn(page(800, 1000, 0), 8))).toBeNull()
  })

  it('levels a tilted page', () => {
    const level = straighten(turn(page(), 9))
    expect(Math.abs(measureTilt(level!)!.degrees)).toBeLessThan(0.3)
  })

  it('keeps the surroundings when the text does not run along the page', () => {
    const slanted = turn(page(), 9)
    const photo = onDesk(slanted, 60)
    const level = straighten(photo)!
    expect(level.width).toBeGreaterThan(photo.width)
    // Measured clear of the surface's own edges, which the turn slants.
    expect(Math.abs(measureTilt(middle(level, 300))!.degrees)).toBeLessThan(0.5)
  })

  it('cuts a tilted page out of its surroundings', () => {
    const tilted = turn(page(), 9)
    // The white a turn adds is part of the surroundings here.
    const photo = onDesk(tilted, 0)
    for (let i = 0; i < photo.data.length; i += 4) {
      const [x, y] = [(i / 4) % photo.width, Math.floor(i / 4 / photo.width)]
      const [dx, dy] = [x - photo.width / 2, y - photo.height / 2]
      const [sin, cos] = [Math.sin((9 * Math.PI) / 180), Math.cos((9 * Math.PI) / 180)]
      if (Math.abs(dx * cos - dy * sin) > 398 || Math.abs(dx * sin + dy * cos) > 498) {
        photo.data.fill(45, i, i + 3)
      }
    }
    const flat = straighten(photo)!
    expect(Math.abs(flat.width - 800)).toBeLessThan(15)
    expect(Math.abs(flat.height - 1000)).toBeLessThan(15)
    expect(Math.abs(measureTilt(flat)!.degrees)).toBeLessThan(0.5)
  })
})
