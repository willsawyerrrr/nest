import { lazy, Suspense, useState } from 'react'
import { Card, Skeleton, Stack, Switch, Text, Title, VisuallyHidden } from '@mantine/core'
import type { BudgetSummary, PlanPeriod } from '@nest/plan'
import {
  cashFlowGraph,
  describeCashFlow,
  type CashFlowLine,
  type IncomeBasis,
  type InflowSource,
} from '../lib/cashFlow'
import type { SankeyOrder } from '../lib/sankeyLayout'
import { PERIOD_COPY } from '../lib/viewPeriod'
import { SankeyOrderSelect } from './SankeyOrderSelect'

// Loaded on demand so its layout code stays out of the default `/summary` route.
const CashFlowSankeyChart = lazy(() => import('./CashFlowSankeyChart'))

/** The cash-flow Sankey's minimum height in pixels, matched by the loading fallback. */
const SANKEY_MIN_HEIGHT = 240

/**
 * A Sankey of how a period's income flows to the groups and the leftover buffer,
 * on the donut's take-home or gross basis. A negative buffer shows as a
 * Shortfall source. Where `lines` are supplied, a switch drills each group down to
 * its budget lines, and, once drilled, a dropdown orders those lines by default order, largest first or
 * smallest first. The chart is decorative for assistive tech; a hidden list states
 * every flow instead.
 */
export function CashFlowSankey({
  summary,
  mode,
  period,
  lines,
  sources,
}: {
  summary: BudgetSummary
  mode: IncomeBasis
  period: PlanPeriod
  lines: CashFlowLine[]
  sources: InflowSource[]
}) {
  const [drilled, setDrilled] = useState(false)
  const [order, setOrder] = useState<SankeyOrder>('input')
  const graph = cashFlowGraph(summary, mode, drilled ? lines : [], sources, period)
  if (graph.links.length === 0) {
    return null
  }

  return (
    <Card component="section" aria-label="Cash flow" withBorder radius="md" p="md">
      <Stack gap="md">
        <Title order={3} size="h5">
          {PERIOD_COPY[period].title} cash flow
        </Title>
        <Text size="xs" c="dimmed">
          Follows the income basis chosen above.
        </Text>
        {lines.length > 0 && (
          <Switch
            size="xs"
            label="Show budget lines"
            checked={drilled}
            onChange={(event) => setDrilled(event.currentTarget.checked)}
          />
        )}
        {drilled && <SankeyOrderSelect value={order} onChange={setOrder} />}
        <div aria-hidden="true">
          <Suspense fallback={<Skeleton height={SANKEY_MIN_HEIGHT} animate={false} />}>
            <CashFlowSankeyChart graph={graph} order={drilled ? order : 'input'} />
          </Suspense>
        </div>
        <VisuallyHidden>
          <ul aria-label="Cash flow amounts">
            {describeCashFlow(graph).map((flow) => (
              <li key={flow}>{flow}</li>
            ))}
          </ul>
        </VisuallyHidden>
      </Stack>
    </Card>
  )
}
