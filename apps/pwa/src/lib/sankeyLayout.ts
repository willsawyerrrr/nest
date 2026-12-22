/** A flow between two nodes, by index, carrying a positive value. */
export interface SankeyLinkInput {
  source: number
  target: number
  value: number
}

/** How the last column's nodes are ordered within each group. */
export type SankeyOrder = 'input' | 'largest' | 'smallest'

export interface SankeyLayoutOptions {
  width: number
  height: number
  nodeWidth: number
  /** The least vertical gap between neighbouring nodes in a column. */
  nodePadding: number
  /**
   * Order of the last column's nodes: as supplied (`input`), or largest (`largest`) or
   * smallest (`smallest`) value first within each group of nodes sharing a source. Other
   * columns keep input order.
   */
  order?: SankeyOrder
  /** The height of a node's label, centred on its bar: the least distance between neighbours' centres. */
  labelHeight?: number
  /** Each node's label width, by node index. Absent ⇒ every label is centred on its bar. */
  labelWidths?: readonly number[]
}

/** A node's bar, in pixels. `column` 0 is the sources' column. */
export interface SankeyNodeLayout {
  x: number
  y: number
  width: number
  height: number
  column: number
  /** The vertical centre of the node's label, or null where no clear spot beside its bar exists. */
  labelY: number | null
}

/** A link's ribbon: its endpoints' top edges and thickness, in pixels. */
export interface SankeyLinkLayout {
  source: number
  target: number
  value: number
  x0: number
  x1: number
  y0: number
  y1: number
  thickness: number
}

export interface SankeyLayout {
  nodes: SankeyNodeLayout[]
  links: SankeyLinkLayout[]
  columns: number
}

/** Each node's column, and the last column's index; see {@link sankeyLayout} for the placement rules. */
function nodeColumns(
  nodeCount: number,
  links: readonly SankeyLinkInput[],
): { column: number[]; last: number } {
  const depth: number[] = Array<number>(nodeCount).fill(0)
  for (let pass = 0; pass < nodeCount; pass++) {
    for (const { source, target } of links) {
      depth[target] = Math.max(depth[target]!, depth[source]! + 1)
    }
  }
  const last = Math.max(0, ...depth)
  const hasInflow = Array<boolean>(nodeCount).fill(false)
  const hasOutflow = Array<boolean>(nodeCount).fill(false)
  for (const { source, target } of links) {
    hasOutflow[source] = true
    hasInflow[target] = true
  }
  const column = depth.map((d, i) => (!hasOutflow[i] ? last : hasInflow[i] ? last - 1 : d))
  for (let pass = 0; pass < nodeCount; pass++) {
    for (const { source, target } of links) {
      if (hasInflow[source]) column[source] = Math.min(column[source]!, column[target]! - 1)
    }
  }
  return { column, last }
}

/**
 * The largest scale at which `values`, stacked in `height`, leave every gap at least
 * `padding` and every pair of neighbours' centres at least `labelHeight` apart. The height
 * needed is convex in the scale, so stepping down from the padding-only scale, each time
 * charging the gaps labels widen there, lands on it exactly.
 */
function fitScale(
  values: readonly number[],
  height: number,
  padding: number,
  labelHeight: number,
): number {
  const total = values.reduce((sum, value) => sum + value, 0)
  const pairs = values.slice(1).map((value, i) => (values[i]! + value) / 2)
  let scale = (height - pairs.length * padding) / total
  for (let step = 0; step <= pairs.length; step++) {
    const widened = pairs.filter((pair) => labelHeight - pair * scale > padding)
    const next =
      (height - (pairs.length - widened.length) * padding - widened.length * labelHeight) /
      (total - widened.reduce((sum, pair) => sum + pair, 0))
    if (next >= scale) break
    scale = next
  }
  return scale
}

/** The gaps summing to `space`: all equal, except that none is below its entry in `least`. */
function spreadGaps(least: readonly number[], space: number): number[] {
  let level = 0
  let left = space
  let open = least.length
  for (const gap of [...least].sort((a, b) => b - a)) {
    level = left / open
    if (gap <= level) break
    left -= gap
    open -= 1
  }
  return least.map((gap) => Math.max(gap, level))
}

/**
 * Lays a flow graph out in columns of node bars joined by ribbons.
 *
 * - Sources (no inflow) sit in column 0 and nodes with no outflow in the last
 *   column. Every other node sits one column before its nearest target, so nodes
 *   feeding the same column line up whatever feeds them.
 * - One scale converts values to pixels for the whole diagram: a ribbon is
 *   `value * scale` thick at both ends, and a node is `scale` times the larger of
 *   its inflow and outflow, so balanced flows fill a bar exactly. The scale is the
 *   largest that fits the most crowded column in `height` once its gaps are
 *   taken out: each at least the padding (which shrinks if it would take more than
 *   half the height), and wide enough to keep neighbours' centres `labelHeight`
 *   apart. No thickness is ever enlarged, so a tiny flow is a hairline.
 * - A column of several nodes is spread to span the full height, so such columns
 *   share top and bottom edges. Its gaps are equal, except where small neighbours
 *   need a wider one for their labels. A lone node
 *   top-aligns with the highest node it feeds (clamped within the height), or is
 *   centred when it feeds nothing.
 * - With `order: 'largest'` or `'smallest'`, the last column's nodes are grouped by the source
 *   of their incoming link and each group lists its nodes largest or smallest value first
 *   (ties keep input order). Groups keep their input order and stay contiguous; every other column
 *   keeps input order.
 * - Ribbons stack from their node's top, so a ribbon always starts and ends on
 *   its node's bar.
 * - Ribbons within a node are ordered by the vertical position of their far end,
 *   which keeps flows from crossing needlessly.
 * - First and last column labels sit in the margins, centred on their bars. A middle
 *   column's labels run over the space to its right, so with `labelWidths` each one,
 *   largest node first, takes the clear spot beside its bar nearest the bar's centre,
 *   and is left out where there is none.
 */
export function sankeyLayout(
  nodeCount: number,
  links: readonly SankeyLinkInput[],
  {
    width,
    height,
    nodeWidth,
    nodePadding,
    order = 'input',
    labelHeight = 0,
    labelWidths,
  }: SankeyLayoutOptions,
): SankeyLayout {
  const { column, last } = nodeColumns(nodeCount, links)
  const outgoing = Array.from({ length: nodeCount }, () => [] as number[])
  links.forEach(({ source }, i) => outgoing[source]!.push(i))
  const members = Array.from({ length: last + 1 }, (_, c) =>
    column.flatMap((nodeColumn, i) => (nodeColumn === c ? [i] : [])),
  )

  const inflow = Array<number>(nodeCount).fill(0)
  const outflow = Array<number>(nodeCount).fill(0)
  for (const { source, target, value } of links) {
    outflow[source]! += value
    inflow[target]! += value
  }
  const nodeValues = inflow.map((inValue, i) => Math.max(inValue, outflow[i]!))
  if (order !== 'input') {
    const sign = order === 'largest' ? -1 : 1
    const group = (i: number) => links.find(({ target }) => target === i)?.source ?? i
    const firstSeen = new Map<number, number>()
    members[last]!.forEach((i, k) => {
      if (!firstSeen.has(group(i))) firstSeen.set(group(i), k)
    })
    members[last]!.sort(
      (a, b) =>
        firstSeen.get(group(a))! - firstSeen.get(group(b))! ||
        sign * (nodeValues[a]! - nodeValues[b]!),
    )
  }
  const padding = (ids: number[]) =>
    ids.length > 1 ? Math.min(nodePadding, height / 2 / (ids.length - 1)) : 0
  const scale = Math.min(
    ...members.map((ids) =>
      fitScale(
        ids.map((i) => nodeValues[i]!),
        height,
        padding(ids),
        labelHeight,
      ),
    ),
  )

  const nodes: SankeyNodeLayout[] = Array.from({ length: nodeCount }, () => ({
    x: 0,
    y: 0,
    width: nodeWidth,
    height: 0,
    column: 0,
    labelY: null,
  }))
  const stride = (width - nodeWidth) / Math.max(1, last)
  const place = (ids: number[], c: number) => {
    const heights = ids.map((i) => nodeValues[i]! * scale)
    const total = heights.reduce((sum, h) => sum + h, 0)
    const least = heights.slice(1).map((h, k) => Math.max(0, labelHeight - (heights[k]! + h) / 2))
    const gaps = spreadGaps(least, height - total)
    let y = (height - total) / 2
    if (ids.length > 1) y = 0
    else if (outgoing[ids[0]!]!.length > 0) {
      const top = Math.min(...outgoing[ids[0]!]!.map((l) => nodes[links[l]!.target]!.y))
      y = Math.min(top, height - total)
    }
    ids.forEach((i, k) => {
      nodes[i] = {
        x: c * stride,
        y,
        width: nodeWidth,
        height: heights[k]!,
        column: c,
        labelY: y + heights[k]! / 2,
      }
      y += heights[k]! + (gaps[k] ?? 0)
    })
  }
  // Lone nodes follow the nodes they feed, so place the later columns first.
  for (let c = last; c >= 0; c--) if (members[c]!.length > 1) place(members[c]!, c)
  for (let c = last; c >= 0; c--) if (members[c]!.length <= 1) place(members[c]!, c)

  const centre = (i: number) => nodes[i]!.y + nodes[i]!.height / 2
  const stack = (side: 'source' | 'target', far: 'target' | 'source'): number[] => {
    const tops = Array<number>(links.length).fill(0)
    const used = Array<number>(nodeCount).fill(0)
    links
      .map((_, i) => i)
      .sort((a, b) => centre(links[a]![far]) - centre(links[b]![far]) || a - b)
      .forEach((i) => {
        const node = links[i]![side]
        tops[i] = nodes[node]!.y + used[node]!
        used[node]! += links[i]!.value * scale
      })
    return tops
  }
  if (labelWidths) placeMiddleLabels(nodes, last, labelHeight, labelWidths)
  const sourceTops = stack('source', 'target')
  const targetTops = stack('target', 'source')

  return {
    nodes,
    columns: last + 1,
    links: links.map(({ source, target, value }, i) => ({
      source,
      target,
      value,
      x0: nodes[source]!.x + nodeWidth,
      x1: nodes[target]!.x,
      y0: sourceTops[i]!,
      y1: targetTops[i]!,
      thickness: value * scale,
    })),
  }
}

/** The SVG path of a ribbon: an S-curve top edge, down, and the same curve back. */
export function ribbonPath({ x0, x1, y0, y1, thickness }: SankeyLinkLayout): string {
  const mid = (x0 + x1) / 2
  return (
    `M${x0},${y0} C${mid},${y0} ${mid},${y1} ${x1},${y1} ` +
    `L${x1},${y1 + thickness} C${mid},${y1 + thickness} ${mid},${y0 + thickness} ${x0},${y0 + thickness} Z`
  )
}

/**
 * Sets the middle columns' `labelY`, largest node first: the spot beside the node's bar,
 * nearest its centre, where the label meets no label already placed, or null where every
 * spot is taken. The last column's labels hold their places, as do the first's, which face
 * away from the chart.
 */
function placeMiddleLabels(
  nodes: SankeyNodeLayout[],
  last: number,
  labelHeight: number,
  labelWidths: readonly number[],
): void {
  const left = (i: number) => nodes[i]!.x + nodes[i]!.width + LABEL_GAP
  const ids = nodes.map((_, i) => i)
  const placed = ids.filter((i) => nodes[i]!.column === last && last > 0)
  ids
    .filter((i) => nodes[i]!.column > 0 && nodes[i]!.column < last)
    .sort((a, b) => nodes[b]!.height - nodes[a]!.height || a - b)
    .forEach((i) => {
      const { y, height } = nodes[i]!
      const taken = placed
        .filter((j) => left(i) < left(j) + labelWidths[j]! && left(j) < left(i) + labelWidths[i]!)
        .map((j) => nodes[j]!.labelY!)
      const centre = y + height / 2
      const spots = [centre, ...taken.flatMap((at) => [at - labelHeight, at + labelHeight])]
        .filter((spot) => spot >= y && spot <= y + height)
        .filter((spot) => taken.every((at) => Math.abs(at - spot) >= labelHeight - 1e-6))
        .sort((a, b) => Math.abs(a - centre) - Math.abs(b - centre))
      nodes[i]!.labelY = spots[0] ?? null
      if (spots.length > 0) placed.push(i)
    })
}

/** The bars' width. */
const NODE_WIDTH = 8
/** The least gap between neighbouring bars. */
const NODE_PADDING = 24
/** Vertical room one node's two-line label needs, so labels never collide. */
const LABEL_HEIGHT = 28
/** Height kept for the bars themselves once every label in the most crowded column has its room. */
const BAR_ROOM = 120
/** The chart's least height, before its margins. */
const SANKEY_MIN_HEIGHT = 240
/** The gap between a bar and its label. */
export const LABEL_GAP = 6
/** Room above and below the bars for the end labels' second line. */
export const VERTICAL_MARGIN = 14
/** Approximate width of one label character at the chart's 11px font size. */
const CHAR_WIDTH = 6
/** A generous width for one label character, for keeping labels clear of each other. */
const WIDE_CHAR_WIDTH = 6.5

/** The text of a node's label: its name, clipped to the frame, over its value. */
export interface SankeyLabel {
  name: string
  value: string
}

/** A Sankey chart's frame at a container width: its size, label room, and layout options. */
export interface SankeyFrame {
  height: number
  /** The label margin each side reserves: the first column's labels sit left, the last column's right. */
  margin: number
  /** The most label characters that fit in `margin`. */
  maxChars: number
  options: SankeyLayoutOptions
}

/**
 * The chart's frame for nodes labelled `labels`, joined by `links`, at `width`: it fills
 * the width, reserving a label margin either side, and grows in height with the most
 * crowded column so labels stay clear of each other.
 */
export function sankeyFrame(
  labels: readonly SankeyLabel[],
  links: readonly SankeyLinkInput[],
  width: number,
  order: SankeyOrder = 'input',
): SankeyFrame {
  const { column, last } = nodeColumns(labels.length, links)
  const rows = Math.max(
    ...Array.from({ length: last + 1 }, (_, c) => column.filter((own) => own === c).length),
  )
  const height =
    Math.max(SANKEY_MIN_HEIGHT, (rows - 1) * LABEL_HEIGHT + BAR_ROOM) + 2 * VERTICAL_MARGIN
  const margin = Math.min(140, Math.round(width * 0.27))
  const maxChars = Math.floor((margin - LABEL_GAP) / CHAR_WIDTH)
  return {
    height,
    margin,
    maxChars,
    options: {
      width: width - 2 * margin,
      height: height - 2 * VERTICAL_MARGIN,
      nodeWidth: NODE_WIDTH,
      nodePadding: NODE_PADDING,
      order,
      labelHeight: LABEL_HEIGHT,
      labelWidths: labels.map(
        ({ name, value }) =>
          Math.max(Math.min(name.length, maxChars), value.length) * WIDE_CHAR_WIDTH,
      ),
    },
  }
}
