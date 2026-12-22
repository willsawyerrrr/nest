import { describe, expect, it } from 'vitest'
import {
  LABEL_GAP,
  ribbonPath,
  sankeyFrame,
  sankeyLayout,
  VERTICAL_MARGIN,
  type SankeyLabel,
  type SankeyLinkInput,
} from './sankeyLayout'

const options = { width: 400, height: 300, nodeWidth: 8, nodePadding: 20 }
const EPS = 1e-6

/** Shortfall: Available (0) + Shortfall (1) feed Needs (2), Wants (3), Discretionary (4). */
const shortfall: SankeyLinkInput[] = [
  { source: 0, target: 2, value: 2238 },
  { source: 1, target: 2, value: 989 },
  { source: 1, target: 3, value: 880 },
  { source: 1, target: 4, value: 694 },
]

describe('sankeyLayout', () => {
  it('spans every column over the full height with the same scale', () => {
    const { nodes, columns } = sankeyLayout(5, shortfall, options)
    expect(columns).toBe(2)
    for (const ids of [
      [0, 1],
      [2, 3, 4],
    ]) {
      expect(nodes[ids[0]!]!.y).toBeCloseTo(0)
      const end = nodes[ids.at(-1)!]!
      expect(end.y + end.height).toBeCloseTo(options.height)
    }
    expect(nodes[0]!.height / 2238).toBeCloseTo(nodes[2]!.height / 3227)
    expect(nodes[1]!.x).toBe(0)
    expect(nodes[2]!.x).toBe(options.width - options.nodeWidth)
  })

  it('keeps every ribbon on its node bars without overlapping its neighbours', () => {
    const { nodes, links } = sankeyLayout(5, shortfall, options)
    for (const link of links) {
      const source = nodes[link.source]!
      const target = nodes[link.target]!
      expect(link.y0).toBeGreaterThanOrEqual(source.y - EPS)
      expect(link.y0 + link.thickness).toBeLessThanOrEqual(source.y + source.height + EPS)
      expect(link.y1).toBeGreaterThanOrEqual(target.y - EPS)
      expect(link.y1 + link.thickness).toBeLessThanOrEqual(target.y + target.height + EPS)
      expect(link.y1 + link.thickness).toBeLessThanOrEqual(options.height + EPS)
    }
    const out = links.filter((link) => link.source === 1).sort((a, b) => a.y0 - b.y0)
    expect(out.map((link) => link.target)).toEqual([2, 3, 4])
    out.slice(1).forEach((link, i) => {
      expect(link.y0).toBeCloseTo(out[i]!.y0 + out[i]!.thickness)
    })
  })

  it('lets a node fill exactly when its flows balance', () => {
    const { nodes, links } = sankeyLayout(5, shortfall, options)
    const into = links.filter((link) => link.target === 2)
    expect(into.reduce((sum, link) => sum + link.thickness, 0)).toBeCloseTo(nodes[2]!.height)
  })

  it('draws a tiny link to scale, as a hairline, within the height', () => {
    const { nodes, links } = sankeyLayout(
      3,
      [
        { source: 0, target: 1, value: 100_000 },
        { source: 0, target: 2, value: 1 },
      ],
      options,
    )
    expect(links[1]!.thickness).toBeCloseTo(links[0]!.thickness / 100_000)
    expect(links[1]!.thickness).toBeLessThan(0.01)
    const end = nodes[2]!
    expect(end.y + end.height).toBeLessThanOrEqual(options.height + EPS)
  })

  it('top-aligns a lone node with its targets and places flow-through nodes in the middle column', () => {
    const { nodes, columns } = sankeyLayout(
      4,
      [
        { source: 0, target: 1, value: 10 },
        { source: 1, target: 2, value: 6 },
        { source: 0, target: 3, value: 4 },
      ],
      options,
    )
    expect(columns).toBe(3)
    expect(nodes.map((node) => node.column)).toEqual([0, 1, 2, 2])
    expect(nodes[0]!.y).toBeCloseTo(nodes[1]!.y)
    expect(nodes[1]!.y).toBeCloseTo(nodes[2]!.y)
  })

  it('aligns a lone Available node with Needs, and centres a lone node feeding nothing', () => {
    const { nodes } = sankeyLayout(
      6,
      [
        { source: 0, target: 3, value: 100 },
        { source: 1, target: 3, value: 50 },
        { source: 1, target: 4, value: 40 },
        { source: 1, target: 5, value: 30 },
        { source: 2, target: 3, value: 20 },
      ],
      options,
    )
    expect(nodes[0]!.y).toBeCloseTo(nodes[3]!.y)
    expect(nodes[0]!.y).toBeCloseTo(0)
    expect(nodes[2]!.y + nodes[2]!.height).toBeLessThanOrEqual(options.height + EPS)
    const leaf = sankeyLayout(2, [{ source: 0, target: 1, value: 5 }], options).nodes[1]!
    expect(leaf.y + leaf.height / 2).toBeCloseTo(options.height / 2)
  })

  it('clamps a lone node within the height when its targets sit low', () => {
    const { nodes } = sankeyLayout(
      4,
      [
        { source: 0, target: 3, value: 100 },
        { source: 1, target: 2, value: 1 },
        { source: 1, target: 3, value: 1 },
      ],
      options,
    )
    expect(nodes[0]!.y + nodes[0]!.height).toBeLessThanOrEqual(options.height + EPS)
  })

  it('right-justifies fed nodes so category nodes share a column', () => {
    // Income 8 feeds Available 0; Shortfall 1; Needs 2, Wants 3, Discretionary 4; leaves 5-7.
    const { nodes, columns } = sankeyLayout(
      9,
      [
        { source: 8, target: 0, value: 10 },
        { source: 0, target: 2, value: 10 },
        { source: 1, target: 2, value: 4 },
        { source: 1, target: 3, value: 5 },
        { source: 1, target: 4, value: 6 },
        { source: 2, target: 5, value: 14 },
        { source: 3, target: 6, value: 5 },
        { source: 4, target: 7, value: 6 },
      ],
      options,
    )
    expect(columns).toBe(4)
    expect(nodes.map((node) => node.column)).toEqual([1, 0, 2, 2, 2, 3, 3, 3, 0])
  })

  it('places a mid-chain node one column before its nearest target', () => {
    const { nodes } = sankeyLayout(
      6,
      [
        { source: 0, target: 1, value: 10 },
        { source: 1, target: 2, value: 10 },
        { source: 2, target: 3, value: 6 },
        { source: 2, target: 4, value: 4 },
        { source: 5, target: 4, value: 3 },
      ],
      options,
    )
    expect(nodes.map((node) => node.column)).toEqual([0, 1, 2, 3, 3, 0])
  })

  it('orders ribbons by the vertical position of their far end to avoid crossings', () => {
    const { links } = sankeyLayout(
      4,
      [
        { source: 0, target: 3, value: 10 },
        { source: 0, target: 2, value: 10 },
        { source: 1, target: 2, value: 10 },
        { source: 1, target: 3, value: 10 },
      ],
      options,
    )
    const [toLow, toHigh] = [links[0]!, links[1]!]
    expect(toHigh.y0).toBeLessThan(toLow.y0)
  })
})

/** A small deterministic generator, so a failing case reproduces. */
function random(seed: number): () => number {
  let state = seed
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296
    return state / 4_294_967_296
  }
}

/**
 * A random three-column graph whose flows balance: sources feed groups, and each
 * group fans out to leaves that sum to what it received.
 */
function balancedGraph(next: () => number): { count: number; links: SankeyLinkInput[] } {
  const sources = 1 + Math.floor(next() * 3)
  const groups = 1 + Math.floor(next() * 4)
  const links: SankeyLinkInput[] = []
  let count = sources + groups
  for (let g = 0; g < groups; g++) {
    const inflow: number[] = []
    for (let s = 0; s < sources; s++) {
      if (next() < 0.7 || (s === sources - 1 && inflow.length === 0)) {
        const value = Math.round(next() * 100_000) / 100 + 0.01
        links.push({ source: s, target: sources + g, value })
        inflow.push(value)
      }
    }
    const total = inflow.reduce((sum, v) => sum + v, 0)
    const leaves = 1 + Math.floor(next() * 6)
    const cuts = Array.from({ length: leaves - 1 }, () => next() * total).sort((a, b) => a - b)
    const edges = [0, ...cuts, total]
    for (let k = 0; k < leaves; k++) {
      links.push({ source: sources + g, target: count++, value: edges[k + 1]! - edges[k]! })
    }
  }
  return { count, links }
}

describe('sankeyLayout properties', () => {
  it('uses one scale, fills every node exactly, and never overlaps', () => {
    const next = random(272)
    for (let trial = 0; trial < 200; trial++) {
      const { count, links } = balancedGraph(next)
      const layout = sankeyLayout(count, links, options)
      const scale = layout.links[0]!.thickness / layout.links[0]!.value
      for (const link of layout.links) {
        expect(link.thickness).toBeCloseTo(link.value * scale, 6)
      }
      layout.nodes.forEach((node, i) => {
        const into = layout.links.filter((link) => link.target === i)
        const out = layout.links.filter((link) => link.source === i)
        const sum = (ribbons: typeof into) => ribbons.reduce((t, l) => t + l.thickness, 0)
        if (into.length > 0) {
          expect(sum(into)).toBeCloseTo(node.height, 4)
          expect(Math.min(...into.map((l) => l.y1))).toBeCloseTo(node.y, 4)
        }
        if (out.length > 0) {
          expect(sum(out)).toBeCloseTo(node.height, 4)
          expect(Math.min(...out.map((l) => l.y0))).toBeCloseTo(node.y, 4)
        }
        expect(node.y).toBeGreaterThanOrEqual(-EPS)
        expect(node.y + node.height).toBeLessThanOrEqual(options.height + EPS)
      })
      for (let c = 0; c < layout.columns; c++) {
        const bars = layout.nodes.filter((node) => node.column === c).sort((a, b) => a.y - b.y)
        bars.slice(1).forEach((bar, i) => {
          expect(bar.y).toBeGreaterThanOrEqual(bars[i]!.y + bars[i]!.height - EPS)
        })
      }
      for (const side of ['y0', 'y1'] as const) {
        const key = side === 'y0' ? 'source' : 'target'
        layout.nodes.forEach((_, i) => {
          const ribbons = layout.links
            .filter((link) => link[key] === i)
            .sort((a, b) => a[side] - b[side])
          ribbons.slice(1).forEach((link, k) => {
            expect(link[side]).toBeCloseTo(ribbons[k]![side] + ribbons[k]!.thickness, 4)
          })
        })
      }
    }
  })
})

describe('ribbonPath', () => {
  it('closes an S-curve ribbon of the given thickness', () => {
    const path = ribbonPath({
      source: 0,
      target: 1,
      value: 1,
      x0: 0,
      x1: 100,
      y0: 10,
      y1: 50,
      thickness: 20,
    })
    expect(path).toBe('M0,10 C50,10 50,50 100,50 L100,70 C50,70 50,30 0,30 Z')
  })
})

describe('sankeyLayout order', () => {
  it('keeps every column but the last in input order with order largest', () => {
    const chain: SankeyLinkInput[] = [
      { source: 0, target: 2, value: 100 },
      { source: 1, target: 2, value: 900 },
      { source: 2, target: 3, value: 200 },
      { source: 2, target: 4, value: 800 },
    ]
    const { nodes } = sankeyLayout(5, chain, { ...options, order: 'largest' })
    expect(nodes[0]!.y).toBeLessThan(nodes[1]!.y)
    expect(nodes[4]!.y).toBeLessThan(nodes[3]!.y)
  })

  it('lists the last column largest value first with order largest', () => {
    const flipped: SankeyLinkInput[] = [
      { source: 0, target: 1, value: 100 },
      { source: 0, target: 2, value: 900 },
    ]
    const byAmount = sankeyLayout(3, flipped, { ...options, order: 'largest' })
    expect(byAmount.nodes[2]!.y).toBeLessThan(byAmount.nodes[1]!.y)
    const byInput = sankeyLayout(3, flipped, options)
    expect(byInput.nodes[1]!.y).toBeLessThan(byInput.nodes[2]!.y)
  })

  it('sorts last-column nodes only within their source group with order largest', () => {
    const grouped: SankeyLinkInput[] = [
      { source: 0, target: 1, value: 1000 },
      { source: 0, target: 2, value: 1000 },
      { source: 1, target: 3, value: 100 },
      { source: 1, target: 4, value: 300 },
      { source: 1, target: 5, value: 300 },
      { source: 2, target: 6, value: 900 },
      { source: 2, target: 7, value: 100 },
    ]
    const { nodes } = sankeyLayout(8, grouped, { ...options, order: 'largest' })
    const top = (ids: number[]) => ids.sort((a, b) => nodes[a]!.y - nodes[b]!.y)
    expect(top([3, 4, 5, 6, 7])).toEqual([4, 5, 3, 6, 7])
  })

  it('lists the last column smallest value first within each source group with order smallest', () => {
    const grouped: SankeyLinkInput[] = [
      { source: 0, target: 1, value: 1000 },
      { source: 0, target: 2, value: 1000 },
      { source: 1, target: 3, value: 100 },
      { source: 1, target: 4, value: 300 },
      { source: 1, target: 5, value: 300 },
      { source: 2, target: 6, value: 900 },
      { source: 2, target: 7, value: 100 },
    ]
    const { nodes } = sankeyLayout(8, grouped, { ...options, order: 'smallest' })
    const top = (ids: number[]) => ids.sort((a, b) => nodes[a]!.y - nodes[b]!.y)
    expect(top([3, 4, 5, 6, 7])).toEqual([3, 4, 5, 7, 6])
  })

  it('keeps a last-column node without an incoming link as its own group', () => {
    const lone: SankeyLinkInput[] = [
      { source: 0, target: 1, value: 100 },
      { source: 0, target: 2, value: 900 },
      { source: 3, target: 4, value: 10 },
    ]
    const { nodes } = sankeyLayout(6, lone, { ...options, order: 'largest' })
    expect(nodes[2]!.y).toBeLessThan(nodes[1]!.y)
    expect(nodes[1]!.y).toBeLessThan(nodes[4]!.y)
    expect(nodes[4]!.y).toBeLessThan(nodes[5]!.y)
  })
})

/** The rectangles of the labels the chart draws, at a generous 6.5px a character and 28px tall. */
function labelBoxes(labels: SankeyLabel[], links: SankeyLinkInput[], width: number) {
  const { margin, maxChars, height, options } = sankeyFrame(labels, links, width)
  const layout = sankeyLayout(labels.length, links, options)
  const boxes = layout.nodes.flatMap((node, i) => {
    if (node.labelY === null) return []
    const { name, value } = labels[i]!
    const wide = Math.max(Math.min(name.length, maxChars), value.length) * 6.5
    const right = node.x + node.width + LABEL_GAP
    const left = node.column === 0 ? node.x - LABEL_GAP - wide : right
    return [{ i, left, right: left + wide, top: node.labelY - 14, bottom: node.labelY + 14 }]
  })
  return { layout, boxes, margin, height, options }
}

function expectNoOverlap({ boxes, height }: ReturnType<typeof labelBoxes>) {
  boxes.forEach((a, k) => {
    expect(a.top).toBeGreaterThanOrEqual(-VERTICAL_MARGIN - EPS)
    expect(a.bottom).toBeLessThanOrEqual(height - VERTICAL_MARGIN + EPS)
    for (const b of boxes.slice(k + 1)) {
      const across = Math.min(a.right, b.right) - Math.max(a.left, b.left)
      const down = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
      expect(across > EPS && down > EPS, `labels ${a.i} and ${b.i} overlap`).toBe(false)
    }
  })
}

const named = (names: string[], value = '$1,234.56') => names.map((name) => ({ name, value }))

/** Available (0) feeding five small groups and a large buffer. */
const smallGroups: SankeyLinkInput[] = [2833, 108, 325, 173, 650, 500, 10_752].map((value, i) => ({
  source: 0,
  target: i + 1,
  value,
}))
const GROUPS = ['Needs', 'Wants', 'Discretionary', 'Temporary', 'Savings', 'Investments', 'Buffer']

describe('sankey labels', () => {
  it.each([254, 326, 734])('keeps small groups clear of each other at %ipx', (width) => {
    const drawn = labelBoxes(named(['Available', ...GROUPS]), smallGroups, width)
    expectNoOverlap(drawn)
    expect(drawn.boxes).toHaveLength(8)
  })

  it('keeps many small inflows clear when they outnumber the groups', () => {
    const links = [
      ...Array.from({ length: 12 }, (_, i) => ({ source: i, target: 12, value: i ? 1 : 9000 })),
      { source: 12, target: 13, value: 9011 },
    ]
    const drawn = labelBoxes(
      named(Array.from({ length: 14 }, (_, i) => `Side income ${i}`)),
      links,
      326,
    )
    expectNoOverlap(drawn)
    expect(drawn.boxes.filter(({ i }) => i < 12)).toHaveLength(12)
  })

  it('moves a middle label off its centre to stay clear, and leaves out one with no room', () => {
    const links = [
      { source: 0, target: 1, value: 100 },
      { source: 1, target: 2, value: 97 },
      { source: 1, target: 3, value: 3 },
      { source: 2, target: 4, value: 97 },
      { source: 3, target: 5, value: 3 },
    ]
    const { layout } = labelBoxes(
      named(['Salary', 'Available', 'Needs', 'Wants', 'Rent', 'Dining']),
      links,
      254,
    )
    const [, available, needs, wants, rent, dining] = layout.nodes
    expect(rent!.labelY).toBeCloseTo(rent!.y + rent!.height / 2)
    expect(dining!.labelY).toBeCloseTo(dining!.y + dining!.height / 2)
    expect(available!.labelY).toBeCloseTo(available!.y + available!.height / 2)
    expect(needs!.labelY).not.toBeNull()
    expect(needs!.labelY).not.toBeCloseTo(needs!.y + needs!.height / 2)
    expect(needs!.labelY).toBeGreaterThanOrEqual(needs!.y)
    expect(needs!.labelY).toBeLessThanOrEqual(needs!.y + needs!.height)
    expect(wants!.labelY).toBeNull()
  })

  it('never overlaps, whatever the flows, names and width, and always labels both ends', () => {
    const next = random(1204)
    for (let trial = 0; trial < 300; trial++) {
      const { count, links } = balancedGraph(next)
      const labels = Array.from({ length: count }, () => ({
        name: 'x'.repeat(1 + Math.floor(next() * 40)),
        value: '9'.repeat(5 + Math.floor(next() * 6)),
      }))
      const drawn = labelBoxes(labels, links, 254 + Math.floor(next() * 600))
      expectNoOverlap(drawn)
      const shown = new Set(drawn.boxes.map(({ i }) => i))
      const { nodes, columns } = drawn.layout
      nodes.forEach(({ column }, i) => {
        if (column === 0 || column === columns - 1) expect(shown.has(i)).toBe(true)
      })
      const scale = drawn.layout.links[0]!.thickness / drawn.layout.links[0]!.value
      for (const link of drawn.layout.links) {
        expect(link.thickness).toBeCloseTo(link.value * scale, 6)
      }
      for (const node of nodes) {
        expect(node.y + node.height).toBeLessThanOrEqual(drawn.options.height + EPS)
      }
    }
  })
})
