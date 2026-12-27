/**
 * The seeded noise pipeline: how each clean corpus document is degraded into
 * photographed, scanned and screen-captured variants.
 *
 * This file decides every random choice and records it in the manifest; the
 * Swift renderer (`evals/foundation-models`) only applies what the manifest
 * says, so a variant is reproducible from its entry alone. Variants are derived
 * from the clean tier T0 documents and share their labels; T0 itself is never
 * altered.
 */

import { type CorpusDoc, rng } from './corpus.ts'

/** The base seed every variant seed derives from. */
export const NOISE_SEED = 829

/** How a variant came to exist, which decides which operations it can carry. */
export type Profile = 'born-digital' | 'scan' | 'photo' | 'screen'

export const PROFILES: Profile[] = ['born-digital', 'scan', 'photo', 'screen']

/** Operations in the order the renderer applies them. */
export const OP_ORDER = [
  'twoUp',
  'crop',
  'rotate',
  'perspective',
  'lowLight',
  'shadow',
  'blur',
  'moire',
  'speckle',
  'jpeg',
] as const

export type OpName = typeof OP_ORDER[number]

export type NoiseOp =
  /** Stacks the document over `companion`, each scaled to half the page height. */
  | { op: 'twoUp'; companion: string }
  /** Trims each edge by a fraction of the page's width (left, right) or height (top, bottom). */
  | { op: 'crop'; left: number; top: number; right: number; bottom: number }
  /** Turns the page by `degrees` (positive is clockwise) about its centre. */
  | { op: 'rotate'; degrees: number }
  /** Moves each corner (tl, tr, br, bl) by `[dx, dy]` as fractions of the page size. */
  | { op: 'perspective'; corners: [number, number][] }
  /** Multiplies brightness by `factor` (below 1) and flattens contrast by `fade`. */
  | { op: 'lowLight'; factor: number; fade: number }
  /** Darkens one side of a soft-edged line by `strength` (0 to 1); the line runs across the page at `offset` of its extent along `angle` degrees. */
  | { op: 'shadow'; angle: number; strength: number; offset: number }
  /** Gaussian blur of `radius` pixels. */
  | { op: 'blur'; radius: number }
  /** Overlays a sinusoidal screen grid of `period` pixels at `angle` degrees. */
  | { op: 'moire'; period: number; angle: number; strength: number }
  /** Flips `density` of the pixels to black or white, drawn from `seed`. */
  | { op: 'speckle'; density: number; seed: number }
  /** Round-trips the raster through JPEG at `quality` (1 to 100). */
  | { op: 'jpeg'; quality: number }

export interface Variant {
  /** `<document id>.<profile>`; the files are `<id>.png` and `<id>.pdf`. */
  id: string
  /** The clean document the variant is made from, whose label it shares. */
  baseId: string
  profile: Profile
  seed: number
  /** True only when the PDF carries the document's text layer. */
  textLayer: boolean
  ops: NoiseOp[]
}

export interface Manifest {
  seed: number
  variants: Variant[]
}

/** FNV-1a, folding the base seed, document id and profile into one 32-bit seed. */
export function variantSeed(docId: string, profile: Profile): number {
  let hash = 0x811c9dc5 ^ NOISE_SEED
  for (const char of `${docId}.${profile}`) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193)
  }
  return hash >>> 0
}

const round = (value: number, places = 3): number => {
  const factor = 10 ** places
  return Math.round(value * factor) / factor
}

type Next = () => number

const between = (next: Next, low: number, high: number): number => low + next() * (high - low)
const signed = (next: Next, low: number, high: number): number =>
  (next() < 0.5 ? -1 : 1) * between(next, low, high)

/** The most each edge can lose, as a fraction of the page: less than the renderer's margin. */
export const MAX_CROP = 0.045
/** The strongest blur, in pixels at 150 dpi, that leaves 10 pt text legible to a person. */
export const MAX_BLUR = 1.6

interface Plan {
  rotation: number
  companion: string
  /** Size of the document on the page: a two-up halves its text and margins. */
  scale: number
}

/** Builders for the operations a profile can include, each drawing only from `next`. */
const BUILD: Record<OpName, (next: Next, plan: Plan) => NoiseOp> = {
  twoUp: (_next, { companion }) => ({ op: 'twoUp', companion }),
  crop: (next, { scale }) => {
    const edge = () => round(between(next, 0.01, MAX_CROP) * scale)
    return { op: 'crop', left: edge(), top: edge(), right: edge(), bottom: edge() }
  },
  rotate: (next, { rotation }) => ({
    op: 'rotate',
    degrees: round(signed(next, 1, 15 * rotation), 2),
  }),
  perspective: (next) => ({
    op: 'perspective',
    corners: Array.from({ length: 4 }, (): [number, number] => [
      round(signed(next, 0.005, 0.06)),
      round(signed(next, 0.005, 0.06)),
    ]),
  }),
  lowLight: (next) => ({
    op: 'lowLight',
    factor: round(between(next, 0.45, 0.8)),
    fade: round(between(next, 0.05, 0.25)),
  }),
  shadow: (next) => ({
    op: 'shadow',
    angle: round(between(next, 0, 180), 1),
    strength: round(between(next, 0.2, 0.5)),
    offset: round(between(next, 0.2, 0.8)),
  }),
  blur: (next, { scale }) => ({
    op: 'blur',
    radius: round(between(next, 0.6, MAX_BLUR) * scale, 2),
  }),
  moire: (next) => ({
    op: 'moire',
    period: round(between(next, 3, 6), 2),
    angle: round(between(next, 5, 40), 1),
    strength: round(between(next, 0.15, 0.35)),
  }),
  speckle: (next) => ({
    op: 'speckle',
    density: round(between(next, 0.0005, 0.003), 4),
    seed: Math.floor(next() * 2 ** 31),
  }),
  jpeg: (next) => ({ op: 'jpeg', quality: Math.floor(between(next, 30, 61)) }),
}

/**
 * What each profile can carry. A born-digital variant keeps its text layer, so
 * only operations that leave the page's geometry alone apply, to the raster
 * alone. Each other profile is a picture, its PDF holding only that raster.
 * `always` operations are always applied; each of `maybe` is with probability 0.6.
 */
const PROFILE_OPS: Record<
  Profile,
  { always: OpName[]; maybe: OpName[]; rotation: number; textLayer: boolean }
> = {
  'born-digital': { always: ['jpeg'], maybe: ['blur'], rotation: 0, textLayer: true },
  scan: {
    always: ['rotate', 'speckle', 'jpeg'],
    maybe: ['crop', 'twoUp', 'blur'],
    rotation: 0.2,
    textLayer: false,
  },
  photo: {
    always: ['rotate', 'perspective', 'lowLight', 'jpeg'],
    maybe: ['shadow', 'blur', 'crop'],
    rotation: 1,
    textLayer: false,
  },
  screen: {
    always: ['rotate', 'perspective', 'moire', 'blur', 'jpeg'],
    maybe: ['lowLight', 'crop'],
    rotation: 0.4,
    textLayer: false,
  },
}

/** The variant of `doc` under `profile`; `companion` is the page a two-up shares. */
export function planVariant(doc: CorpusDoc, profile: Profile, companion: string): Variant {
  const seed = variantSeed(doc.id, profile)
  const next = rng(seed)
  const { always, maybe, rotation, textLayer } = PROFILE_OPS[profile]
  const chosen = new Set<OpName>(always)
  // Draw for every optional operation so one outcome never shifts another's parameters.
  for (const name of maybe) if (next() < 0.6) chosen.add(name)
  const plan = { rotation, companion, scale: chosen.has('twoUp') ? 0.5 : 1 }
  const ops = OP_ORDER.filter((name) => chosen.has(name)).map((name) =>
    BUILD[name](rng(variantSeed(`${doc.id}:${name}`, profile)), plan)
  )
  return { id: `${doc.id}.${profile}`, baseId: doc.id, profile, seed, textLayer, ops }
}

/** Every document under every profile, in the corpus's order. */
export function buildManifest(corpus: CorpusDoc[]): Manifest {
  const variants = corpus.flatMap((doc, index) => {
    const companion = corpus[(index + 1) % corpus.length].id
    return PROFILES.map((profile) => planVariant(doc, profile, companion))
  })
  return { seed: NOISE_SEED, variants }
}

/**
 * The variants as documents: each takes its source document's label and, as
 * `source`, the source's own cluster, so a variant is scored against the label
 * of the document it was made from and the bootstrap resamples the source, not
 * the variant. The id is the variant's, which names its files and results.
 * `companion` is the other document on a two-up page.
 */
export function variantDocs(docs: CorpusDoc[], manifest: Manifest): CorpusDoc[] {
  const byId = new Map(docs.map((doc) => [doc.id, doc]))
  return manifest.variants.map((variant) => {
    const base = byId.get(variant.baseId)
    if (!base) throw new Error(`${variant.id}: no document ${variant.baseId}`)
    const twoUp = variant.ops.find((op) => op.op === 'twoUp')
    const { fault: _fault, ...clean } = base
    return {
      ...clean,
      id: variant.id,
      source: base.source ?? base.id,
      profile: variant.profile,
      textLayer: variant.textLayer,
      ...(twoUp ? { companion: twoUp.companion } : {}),
    }
  })
}

/**
 * Reads `corpus.json`, then `strata.json`, `reskinned.json` (see `reskin.ts`) and
 * the variants of `manifest.json` when they are there. `text` is every file read, for fingerprinting the corpus.
 */
export async function loadDocs(
  dir: string,
  readText: (path: string) => Promise<string> = Deno.readTextFile,
): Promise<{ docs: CorpusDoc[]; text: string }> {
  const read = (name: string) => readText(`${dir}/${name}`).catch(() => null)
  const corpus = await readText(`${dir}/corpus.json`)
  const strata = await read('strata.json')
  const reskinned = await read('reskinned.json')
  const manifest = await read('manifest.json')
  const clean: CorpusDoc[] = [
    ...JSON.parse(corpus),
    ...(strata ? JSON.parse(strata) : []),
    ...(reskinned ? JSON.parse(reskinned) : []),
  ]
  const variants = manifest ? variantDocs(clean, JSON.parse(manifest)) : []
  return {
    docs: [...clean, ...variants],
    text: corpus + (strata ?? '') + (reskinned ?? '') + (manifest ?? ''),
  }
}
