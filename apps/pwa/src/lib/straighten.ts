/**
 * Finding and undoing the tilt of a photographed document, from its pixels alone.
 * A page that stands out from what it lies on is flattened to a rectangle, then the
 * photo is turned so its lines of text run level. Flattening is dropped when the text
 * does not then run along the page, and nothing is turned without clear lines of text.
 */

/** Pixels as a canvas holds them: four bytes, red to alpha, per pixel. */
export interface Pixels {
  width: number
  height: number
  data: Uint8ClampedArray
}

interface Point {
  x: number
  y: number
}

/** A page's corners, clockwise from the top left. */
type Quad = readonly [Point, Point, Point, Point]

/** Brightness, 0 to 255, per pixel. */
interface Grey {
  width: number
  height: number
  data: Uint8Array
}

/** The dark marks on a photo, as pixel positions about its centre. */
interface Ink {
  xs: Float32Array
  ys: Float32Array
}

/** The long edge, in pixels, a photo is reduced to before it is measured. */
const MEASURED_EDGE = 1000

/** The largest tilt, in degrees, that is corrected; a greater one is likelier a misreading. */
const MAX_ANGLE = 30

/** The smallest tilt, in degrees, worth correcting. */
const MIN_ANGLE = 0.3

/** The fewest dark pixels that can be lines of text. */
const MIN_INK = 500

/** About the most dark pixels measured. */
const MAX_INK = 30_000

/** How far the best angle's lines must stand out from the typical angle's. */
const MIN_PROMINENCE = 2

/** The least share of the photo a page covers for it to be flattened. */
const MIN_PAGE_AREA = 0.4

/** The share of the photo above which a page already fills it. */
const MAX_PAGE_AREA = 0.98

/** The largest tilt, in degrees, text may keep on a flattened page: it runs along the page. */
const MAX_PAGE_TILT = 3

/** The least share of the outline that is page, and of the page inside the outline. */
const MIN_PAGE_FIT = 0.95

/** Reduces a photo to brightness, averaging blocks so its long edge is about `edge`. */
function toGrey({ width, height, data }: Pixels, edge: number): Grey & { scale: number } {
  const scale = Math.max(1, Math.round(Math.max(width, height) / edge))
  const w = Math.max(1, Math.floor(width / scale))
  const h = Math.max(1, Math.floor(height / scale))
  const grey = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0
      for (let dy = 0; dy < scale; dy++) {
        let i = ((y * scale + dy) * width + x * scale) * 4
        for (let dx = 0; dx < scale; dx++, i += 4) {
          sum += 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!
        }
      }
      grey[y * w + x] = sum / (scale * scale)
    }
  }
  return { width: w, height: h, data: grey, scale }
}

/** Pixels clearly darker than their surroundings, leaving out the photo's own border. */
function findInk({ width, height, data }: Grey): Ink {
  const stride = width + 1
  const sums = new Float64Array(stride * (height + 1))
  for (let y = 0; y < height; y++) {
    let row = 0
    for (let x = 0; x < width; x++) {
      row += data[y * width + x]!
      sums[(y + 1) * stride + x + 1] = sums[y * stride + x + 1]! + row
    }
  }
  const reach = 12
  const xs: number[] = []
  const ys: number[] = []
  for (let y = reach; y < height - reach; y++) {
    for (let x = reach; x < width - reach; x++) {
      const [top, bottom, left, right] = [y - reach, y + reach + 1, x - reach, x + reach + 1]
      const sum =
        sums[bottom * stride + right]! -
        sums[top * stride + right]! -
        sums[bottom * stride + left]! +
        sums[top * stride + left]!
      if (data[y * width + x]! < (0.8 * sum) / ((2 * reach + 1) * (2 * reach + 1))) {
        xs.push(x - width / 2)
        ys.push(y - height / 2)
      }
    }
  }
  // Evenly thinned, so a dense or patterned page takes no longer to measure.
  const step = Math.max(1, Math.floor(xs.length / MAX_INK))
  const thin = (values: number[]) => Float32Array.from(values.filter((_, i) => i % step === 0))
  return { xs: thin(xs), ys: thin(ys) }
}

/**
 * How sharply the ink falls into rows when read at `degrees`: the squared change
 * between neighbouring rows, highest when lines of text run along them.
 */
function rowContrast({ xs, ys }: Ink, degrees: number): number {
  const [sin, cos] = [Math.sin((degrees * Math.PI) / 180), Math.cos((degrees * Math.PI) / 180)]
  const rows = new Float64Array(2 * MEASURED_EDGE * 2)
  const middle = rows.length / 2
  for (let i = 0; i < xs.length; i++) {
    rows[Math.round(ys[i]! * cos - xs[i]! * sin) + middle]!++
  }
  let contrast = 0
  for (let i = 1; i < rows.length; i++) {
    contrast += (rows[i]! - rows[i - 1]!) ** 2
  }
  return contrast / xs.length
}

/** The tilt of a photo's lines and how clear they are at it. */
export interface Tilt {
  /** Degrees clockwise on screen. */
  degrees: number
  /** The rows' contrast at that tilt, comparable between versions of one photo. */
  contrast: number
}

/** The tilt of the lines of text, or null when no angle stands out as theirs. */
export function measureTilt(photo: Pixels): Tilt | null {
  const ink = findInk(toGrey(photo, MEASURED_EDGE))
  if (ink.xs.length < MIN_INK) {
    return null
  }
  const coarse: Tilt[] = []
  for (let degrees = -MAX_ANGLE; degrees <= MAX_ANGLE; degrees += 0.5) {
    coarse.push({ degrees, contrast: rowContrast(ink, degrees) })
  }
  const ranked = [...coarse].sort((a, b) => b.contrast - a.contrast)
  const typical = ranked[Math.floor(ranked.length / 2)]!.contrast
  let best = ranked[0]!
  if (best.contrast < MIN_PROMINENCE * typical || Math.abs(best.degrees) === MAX_ANGLE) {
    return null
  }
  const centre = best.degrees
  for (let step = -5; step <= 5; step++) {
    const degrees = centre + step / 10
    const contrast = rowContrast(ink, degrees)
    if (contrast > best.contrast) {
      best = { degrees, contrast }
    }
  }
  return best
}

/** The brightness that best splits a photo into dark and light (Otsu's method). */
function splitLevel({ data }: Grey): number {
  const counts = new Float64Array(256)
  let total = 0
  for (const value of data) {
    counts[value]!++
    total += value
  }
  let [below, belowSum, best, level] = [0, 0, 0, 0]
  for (let value = 0; value < 256; value++) {
    below += counts[value]!
    belowSum += value * counts[value]!
    const above = data.length - below
    if (below === 0 || above === 0) {
      continue
    }
    const spread = below * above * (belowSum / below - (total - belowSum) / above) ** 2
    if (spread > best) {
      ;[best, level] = [spread, value]
    }
  }
  return level
}

/** Whether `point` lies inside the clockwise `quad`. */
function inside(quad: Quad, { x, y }: Point): boolean {
  return quad.every((a, i) => {
    const b = quad[(i + 1) % 4]!
    return (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x) >= 0
  })
}

/**
 * The outline of a light page on a darker surface, or null when nothing in the photo
 * is clearly one: the page must be large, four-sided and not already fill the photo.
 */
export function findPage(photo: Pixels): Quad | null {
  const grey = toGrey(photo, MEASURED_EDGE / 2)
  const { width, height, data, scale } = grey
  const level = splitLevel(grey)
  // The page is taken to be the largest light area.
  const page = largestLightArea(data, width, height, level)
  if (page === null) {
    return null
  }
  // A corner is the point furthest along its diagonal.
  const corner = (score: (x: number, y: number) => number): Point => {
    let best = { x: 0, y: 0, score: -Infinity }
    for (const i of page) {
      const [x, y] = [i % width, Math.floor(i / width)]
      const value = score(x, y)
      if (value > best.score) {
        best = { x, y, score: value }
      }
    }
    return { x: best.x, y: best.y }
  }
  const quad: Quad = [
    corner((x, y) => -x - y),
    corner((x, y) => x - y),
    corner((x, y) => x + y),
    corner((x, y) => y - x),
  ]
  const area =
    quad.reduce((sum, a, i) => {
      const b = quad[(i + 1) % 4]!
      return sum + a.x * b.y - b.x * a.y
    }, 0) / 2
  const share = area / (width * height)
  if (share < MIN_PAGE_AREA || share > MAX_PAGE_AREA) {
    return null
  }
  let covered = 0
  for (const i of page) {
    if (inside(quad, { x: i % width, y: Math.floor(i / width) })) {
      covered++
    }
  }
  if (covered < MIN_PAGE_FIT * page.length || covered < 0.7 * area) {
    return null
  }
  return quad.map(({ x, y }) => ({ x: (x + 0.5) * scale, y: (y + 0.5) * scale })) as unknown as Quad
}

/** The pixels of the largest connected area lighter than `level`, or null for none. */
function largestLightArea(
  data: Uint8Array,
  width: number,
  height: number,
  level: number,
): number[] | null {
  const seen = new Uint8Array(data.length)
  let largest: number[] | null = null
  for (let start = 0; start < data.length; start++) {
    if (seen[start] || data[start]! <= level) {
      continue
    }
    const area = [start]
    seen[start] = 1
    for (let next = 0; next < area.length; next++) {
      const i = area[next]!
      const x = i % width
      const neighbours = [
        x > 0 ? i - 1 : -1,
        x < width - 1 ? i + 1 : -1,
        i - width,
        i < width * (height - 1) ? i + width : -1,
      ]
      for (const n of neighbours) {
        if (n >= 0 && !seen[n]! && data[n]! > level) {
          seen[n] = 1
          area.push(n)
        }
      }
    }
    if (largest === null || area.length > largest.length) {
      largest = area
    }
  }
  return largest
}

/** Fills a photo of `width` by `height` from `source`, blending between pixels; white outside it. */
function resample(
  source: Pixels,
  width: number,
  height: number,
  locate: (x: number, y: number) => readonly [number, number],
): Pixels {
  const data = new Uint8ClampedArray(width * height * 4).fill(255)
  for (let y = 0, out = 0; y < height; y++) {
    for (let x = 0; x < width; x++, out += 4) {
      const [sx, sy] = locate(x + 0.5, y + 0.5)
      const [fx, fy] = [sx - 0.5, sy - 0.5]
      const [x0, y0] = [Math.floor(fx), Math.floor(fy)]
      if (x0 < 0 || y0 < 0 || x0 >= source.width - 1 || y0 >= source.height - 1) {
        continue
      }
      const [ax, ay] = [fx - x0, fy - y0]
      const i = (y0 * source.width + x0) * 4
      const below = i + source.width * 4
      for (let c = 0; c < 3; c++) {
        const top = source.data[i + c]! * (1 - ax) + source.data[i + 4 + c]! * ax
        const bottom = source.data[below + c]! * (1 - ax) + source.data[below + 4 + c]! * ax
        data[out + c] = top * (1 - ay) + bottom * ay
      }
    }
  }
  return { width, height, data }
}

/** The part of a photo inside `quad`, stretched to a rectangle of the page's own size. */
export function flatten(photo: Pixels, quad: Quad): Pixels {
  const [a, b, c, d] = quad
  const length = (p: Point, q: Point) => Math.hypot(p.x - q.x, p.y - q.y)
  const width = Math.round((length(a, b) + length(d, c)) / 2)
  const height = Math.round((length(b, c) + length(a, d)) / 2)
  // The projective map from the unit square to the quad (Heckbert, 1989).
  const [dx1, dx2, sx] = [b.x - c.x, d.x - c.x, a.x - b.x + c.x - d.x]
  const [dy1, dy2, sy] = [b.y - c.y, d.y - c.y, a.y - b.y + c.y - d.y]
  const det = dx1 * dy2 - dx2 * dy1
  const g = (sx * dy2 - dx2 * sy) / det
  const h = (dx1 * sy - sx * dy1) / det
  return resample(photo, width, height, (x, y) => {
    const [u, v] = [x / width, y / height]
    const w = g * u + h * v + 1
    return [
      ((b.x - a.x + g * b.x) * u + (d.x - a.x + h * d.x) * v + a.x) / w,
      ((b.y - a.y + g * b.y) * u + (d.y - a.y + h * d.y) * v + a.y) / w,
    ]
  })
}

/** A photo turned anticlockwise by `degrees` on white, with nothing cropped. */
export function turn(photo: Pixels, degrees: number): Pixels {
  const [sin, cos] = [Math.sin((degrees * Math.PI) / 180), Math.cos((degrees * Math.PI) / 180)]
  const width = Math.ceil(photo.width * cos + photo.height * Math.abs(sin))
  const height = Math.ceil(photo.height * cos + photo.width * Math.abs(sin))
  return resample(photo, width, height, (x, y) => {
    const [dx, dy] = [x - width / 2, y - height / 2]
    return [dx * cos - dy * sin + photo.width / 2, dx * sin + dy * cos + photo.height / 2]
  })
}

/** The photo with its page flattened and its text level, or null when neither helps. */
export function straighten(photo: Pixels): Pixels | null {
  let tilt = measureTilt(photo)
  let image = photo
  const page = findPage(photo)
  if (page !== null) {
    const flat = flatten(photo, page)
    const after = measureTilt(flat)
    if (after !== null && Math.abs(after.degrees) <= MAX_PAGE_TILT) {
      ;[image, tilt] = [flat, after]
    }
  }
  if (tilt !== null && Math.abs(tilt.degrees) >= MIN_ANGLE) {
    image = turn(image, tilt.degrees)
  }
  return image === photo ? null : image
}
