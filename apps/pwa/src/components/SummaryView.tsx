import { lazy, Suspense } from 'react'
import {
  Card,
  ColorSwatch,
  Group,
  SegmentedControl,
  SimpleGrid,
  Skeleton,
  Stack,
  Table,
  Text,
  Title,
} from '@mantine/core'
import { useLocalStorage } from '@mantine/hooks'
import { addAmounts, amountIn, type Amounts, type BudgetSummary, type PlanPeriod } from '@nest/plan'
import { useIsWide } from '../hooks/useIsWide'
import { useViewPeriod } from '../hooks/useViewPeriod'
import {
  GROUP_ORDER,
  type CashFlowLine,
  type IncomeBasis,
  type InflowSource,
} from '../lib/cashFlow'
import type { GetStartedStep } from '../lib/getStarted'
import { formatCents } from '../lib/money'
import { chartColors } from '../lib/tokens'
import { PERIOD_COPY } from '../lib/viewPeriod'
import { CashFlowSankey } from './CashFlowSankey'
import { ComparedAmount } from './ComparedAmount'
import { DataTable } from './DataTable'
import { EmptyState } from './EmptyState'
import { GetStartedCard } from './GetStartedCard'
import { MoneyText } from './MoneyText'
import { PageSection } from './PageSection'
import { PeriodSwitch } from './PeriodSwitch'
import { TransactionReviewCard } from './TransactionReviewCard'

// The donut's recharts graphic is loaded on demand so the charting library
// stays out of the default `/summary` route's bundle; the fallback reserves the
// chart's diameter so streaming it in causes no layout shift.
const AllocationDonutChart = lazy(() => import('./AllocationDonutChart'))

/** The donut's diameter in pixels, matched by the loading fallback. */
const DONUT_DIAMETER = 180

/** localStorage key persisting the income basis shared by the donut and the cash-flow Sankey. */
const INCOME_BASIS_STORAGE_KEY = 'summary-income-basis'

interface SummaryViewProps {
  summary: BudgetSummary
  /**
   * The same reconciliation computed from the real (un-sandboxed) rows. Supplied
   * only while planning mode is active; each ledger row then shows its
   * `real → proposed (±Δ)` move in the view period.
   */
  baseline?: BudgetSummary
  /**
   * Each budget line's amount in each period, so the cash-flow Sankey can drill from
   * a group down to its lines. Absent ⇒ the Sankey stays at group level.
   */
  lines?: CashFlowLine[]
  /**
   * The inflows landing now, so the cash-flow Sankey can start from each one.
   * Absent ⇒ the Sankey starts from a single Gross income or Available node.
   */
  sources?: InflowSource[]
  /**
   * How many Up transactions await the member's review, shown as a card linking
   * to the review screen; null when the member has the review prompt off.
   */
  toReview?: number | null
  /** The setup steps to guide a new household through; null once it is set up. */
  getStarted?: GetStartedStep[] | null
}

const percent = new Intl.NumberFormat('en-AU', {
  style: 'percent',
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
})

/** Formats a group's `portion` (a 0–1 share of available cash) as a percentage. */
function formatPortion(portion: number): string {
  return percent.format(portion)
}

/**
 * A slice's share of the mode's fortnightly basis (0 when the basis is 0), so
 * the ledger and donut agree on every percentage, whichever period is shown.
 */
function portionAgainst(fortnightlyCents: number, basisFortnightly: number): number {
  return basisFortnightly === 0 ? 0 : fortnightlyCents / basisFortnightly
}

/** One reconciliation ledger line: its label, amounts, and rendering flags. */
interface LedgerRow {
  label: string
  amounts: Amounts
  /** A running subtotal (Gross / Available / After Outgoing / After Saving): tinted and bold. */
  running: boolean
  /** Whether the amount takes the money-sign colour. */
  signed?: boolean
}

/** The keys of the groups that make up outgoings, in reconciliation order. */
const OUTGOING_KEYS: (keyof BudgetSummary['groups'])[] = [
  'needs',
  'wants',
  'discretionary',
  'temporary',
]

/** A donut segment: an allocation slice with its label, amount, colour, and share. */
interface Segment {
  name: string
  value: number
  color: string
  portion: number
}

/**
 * The gross income basis: take-home available cash plus the tax and salary-
 * sacrifice slices that precede it.
 */
function grossAmounts(summary: BudgetSummary): Amounts {
  return addAmounts(addAmounts(summary.available, summary.tax), summary.salarySacrifice)
}

/** The income basis a mode's slices divide against. */
function basisAmounts(summary: BudgetSummary, mode: IncomeBasis): Amounts {
  return mode === 'gross' ? grossAmounts(summary) : summary.available
}

/**
 * The allocation segments for the donut, sized per `period`, as shares of the
 * mode's basis. In both modes: each non-empty group, then a Buffer slice for a
 * positive After Saving remainder. In `gross` mode a Tax slice and a
 * salary-sacrifice slice are prepended (each when positive), so the donut sums
 * to gross income. Empty slices and a non-positive buffer are omitted.
 */
function allocationSegments(
  summary: BudgetSummary,
  mode: IncomeBasis,
  period: PlanPeriod,
): Segment[] {
  const basis = basisAmounts(summary, mode).fortnightlyCents
  const segments: Segment[] = []
  const add = (name: string, amounts: Amounts, color: string): void => {
    const value = amountIn(amounts, period)
    if (value > 0) {
      segments.push({
        name,
        value,
        color,
        portion: portionAgainst(amounts.fortnightlyCents, basis),
      })
    }
  }

  if (mode === 'gross') {
    add('Tax', summary.tax, chartColors.tax)
    add('Salary sacrifice', summary.salarySacrifice, chartColors.sacrifice)
  }
  for (const { key, label } of GROUP_ORDER) {
    add(label, summary.groups[key], chartColors[key])
  }
  add('Buffer', summary.afterSaving, chartColors.buffer)
  return segments
}

/**
 * A compact stat tile: a dimmed label above its bold value. When
 * `signed`, the value takes the money-sign colour (green positive, red negative).
 */
function TotalTile({
  label,
  cents,
  signed = false,
}: {
  label: string
  cents: number
  signed?: boolean
}) {
  return (
    <Stack gap={0} align="center">
      <Text size="xs" c="dimmed">
        {label}
      </Text>
      <MoneyText cents={cents} colored={signed} fw={700} />
    </Stack>
  )
}

/**
 * The stat tiles beneath the donut. Both modes show income, outgoing, and the
 * remaining buffer; gross prepends the gross basis, tax, and salary sacrifice,
 * so gross renders six tiles across two rows.
 */
function DonutTiles({
  summary,
  mode,
  period,
}: {
  summary: BudgetSummary
  mode: IncomeBasis
  period: PlanPeriod
}) {
  return (
    <>
      {mode === 'gross' && (
        <>
          <TotalTile label="Gross" cents={amountIn(grossAmounts(summary), period)} />
          <TotalTile label="Tax" cents={amountIn(summary.tax, period)} />
          <TotalTile label="Salary sacrifice" cents={amountIn(summary.salarySacrifice, period)} />
        </>
      )}
      <TotalTile label="Income" cents={amountIn(summary.available, period)} />
      <TotalTile label="Outgoing" cents={amountIn(summary.outgoings, period)} />
      <TotalTile label="Remaining" cents={amountIn(summary.afterSaving, period)} signed />
    </>
  )
}

/**
 * A donut of how a period's cash splits across the groups, viewable on a
 * take-home (post-tax) or gross (pre-tax) basis via a toggle. The leftover
 * buffer shows in the centre, a row of totals below, and a legend of each
 * slice's share of the basis.
 */
function AllocationDonut({
  summary,
  mode,
  period,
  setMode,
}: {
  summary: BudgetSummary
  mode: IncomeBasis
  period: PlanPeriod
  setMode: (value: IncomeBasis) => void
}) {
  const segments = allocationSegments(summary, mode, period)
  if (segments.length === 0) {
    return null
  }

  return (
    <Card component="section" aria-label="Allocation" withBorder radius="md" p="md">
      <Stack gap="md" align="center">
        <Group justify="space-between" wrap="nowrap" w="100%">
          <Title order={3} size="h5">
            {PERIOD_COPY[period].title} allocation
          </Title>
          <SegmentedControl
            size="xs"
            aria-label="Income basis"
            value={mode}
            onChange={(value) => setMode(value as IncomeBasis)}
            data={[
              { value: 'take-home', label: 'Take-home' },
              { value: 'gross', label: 'Gross' },
            ]}
          />
        </Group>
        <Suspense
          fallback={
            <Skeleton circle height={DONUT_DIAMETER} width={DONUT_DIAMETER} animate={false} />
          }
        >
          <AllocationDonutChart
            segments={segments.map(({ name, value, color }) => ({ name, value, color }))}
            chartLabel={`${formatCents(amountIn(summary.afterSaving, period))} buffer`}
          />
        </Suspense>
        <SimpleGrid cols={3} spacing="xs" w="100%">
          <DonutTiles summary={summary} mode={mode} period={period} />
        </SimpleGrid>
        <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="xs" verticalSpacing={4} w="100%">
          {segments.map((segment) => (
            <Group key={segment.name} gap={8} wrap="nowrap">
              <ColorSwatch color={segment.color} size={12} withShadow={false} />
              <Text size="sm" style={{ flex: 1 }}>
                {segment.name}
              </Text>
              <Text size="sm" c="dimmed">
                {formatPortion(segment.portion)}
              </Text>
            </Group>
          ))}
        </SimpleGrid>
      </Stack>
    </Card>
  )
}

/**
 * One reconciliation line as a compact ledger row: the label on the left and,
 * inline on the right, the amount per `period` (emphasised) with the portion
 * trailing as a smaller dimmed figure — each its own text node. The annual
 * figure is dropped on narrow screens so the label keeps its width rather than
 * truncating; it remains in the wide-screen table. Running figures (Available /
 * After Outgoing / After Saving) get a tinted background and a bolder label to
 * stand out from the group lines.
 */
function ReconRow({
  label,
  amounts,
  period,
  baselineCents,
  portion,
  running = false,
  signed = false,
}: {
  label: string
  amounts: Amounts
  period: PlanPeriod
  baselineCents?: number | undefined
  portion: number
  running?: boolean
  signed?: boolean | undefined
}) {
  return (
    <Group
      component="section"
      aria-label={label}
      justify="space-between"
      wrap="nowrap"
      gap="sm"
      p="xs"
      {...(running && { bg: 'var(--mantine-primary-color-light)' })}
      style={{ borderRadius: 'var(--mantine-radius-sm)' }}
    >
      <Text size="sm" fw={running ? 700 : 400} truncate style={{ flex: 1, minWidth: 0 }}>
        {label}
      </Text>
      <Group gap="sm" wrap="nowrap" justify="flex-end" style={{ flexShrink: 0 }}>
        <ComparedAmount
          baselineCents={baselineCents ?? amountIn(amounts, period)}
          proposedCents={amountIn(amounts, period)}
          colored={signed}
          fw={700}
          size="sm"
          ta="right"
        />
        <Text fw={700} size="xs" c="dimmed" w={48} ta="right">
          {formatPortion(portion)}
        </Text>
      </Group>
    </Group>
  )
}

/** One running figure's row in the wide-screen table, with its portion. */
function RunningRow({
  label,
  amounts,
  period,
  baselineCents,
  portion,
  signed = false,
}: {
  label: string
  amounts: Amounts
  period: PlanPeriod
  baselineCents?: number | undefined
  portion: number
  signed?: boolean | undefined
}) {
  return (
    <Table.Tr bg="var(--mantine-primary-color-light)">
      <Table.Th scope="row" fw={700}>
        {label}
      </Table.Th>
      <Table.Td ta="right" fw={700}>
        <ComparedAmount
          span
          baselineCents={baselineCents ?? amountIn(amounts, period)}
          proposedCents={amountIn(amounts, period)}
          colored={signed}
        />
      </Table.Td>
      <Table.Td ta="right" fw={700}>
        <MoneyText span cents={amounts.annualCents} />
      </Table.Td>
      <Table.Td ta="right" fw={700}>
        {formatPortion(portion)}
      </Table.Td>
    </Table.Tr>
  )
}

/** A non-running group's row in the wide-screen table. */
function GroupTableRow({
  row,
  period,
  baselineCents,
  portion,
}: {
  row: LedgerRow
  period: PlanPeriod
  baselineCents?: number | undefined
  portion: number
}) {
  return (
    <Table.Tr>
      <Table.Th scope="row" c="dimmed">
        {row.label}
      </Table.Th>
      <Table.Td ta="right">
        <ComparedAmount
          span
          baselineCents={baselineCents ?? amountIn(row.amounts, period)}
          proposedCents={amountIn(row.amounts, period)}
        />
      </Table.Td>
      <Table.Td ta="right">
        <MoneyText span cents={row.amounts.annualCents} />
      </Table.Td>
      <Table.Td ta="right">{formatPortion(portion)}</Table.Td>
    </Table.Tr>
  )
}

/**
 * The reconciliation ledger rows in order: on the gross basis, a Gross running
 * subtotal then Tax and salary-sacrifice deductions precede Available; then
 * Available, the outgoing groups, After Outgoing, the saving groups, and After
 * Saving.
 */
function ledgerRows(summary: BudgetSummary, mode: IncomeBasis): LedgerRow[] {
  const groupRows = (keys: (keyof BudgetSummary['groups'])[]): LedgerRow[] =>
    GROUP_ORDER.filter(({ key }) => keys.includes(key)).map(({ key, label }) => ({
      label,
      amounts: summary.groups[key],
      running: false,
    }))
  const savingKeys = GROUP_ORDER.map(({ key }) => key).filter((key) => !OUTGOING_KEYS.includes(key))

  return [
    ...(mode === 'gross'
      ? [
          { label: 'Gross', amounts: grossAmounts(summary), running: true },
          { label: 'Tax', amounts: summary.tax, running: false },
          { label: 'Salary sacrifice', amounts: summary.salarySacrifice, running: false },
        ]
      : []),
    { label: 'Available', amounts: summary.available, running: true },
    ...groupRows(OUTGOING_KEYS),
    { label: 'After Outgoing', amounts: summary.afterOutgoing, running: true },
    ...groupRows(savingKeys),
    { label: 'After Saving', amounts: summary.afterSaving, running: true, signed: true },
  ]
}

/**
 * The year's one-off money, stated beside the plan rather than inside it. Every
 * per-period figure in the ledger is money the household can count on, and a
 * payment that lands once is not: divided across the periods it would raise the
 * buffer in every one of them on the strength of one. It is an annual figure for
 * the same reason — there is no honest per-period reading of it.
 */
function OneOffNote({ oneOffCents, period }: { oneOffCents: number; period: PlanPeriod }) {
  return (
    <Text size="xs" c="dimmed">
      <MoneyText span cents={oneOffCents} /> of one-off money lands this financial year — severance,
      a bonus, a gift. It is left out of every figure above, because money that arrives once has no{' '}
      {PERIOD_COPY[period].adjective} share to plan against.
    </Text>
  )
}

/**
 * Presentational Summary reconciliation, mirroring the household's spreadsheet:
 * Available, each group's per-period/annual/portion, and the running After
 * Outgoing and After Saving (remaining buffer) figures. On the gross basis a
 * Gross subtotal and the Tax and salary-sacrifice deductions lead the ledger. A compact
 * ledger of rows shows on narrow screens; a table appears at wider breakpoints.
 * Any one-off money the year carries is reported under the ledger, outside it.
 */
export function SummaryView({
  summary,
  baseline,
  lines = [],
  sources = [],
  toReview = null,
  getStarted = null,
}: SummaryViewProps) {
  const wide = useIsWide()
  const period = useViewPeriod()
  const [mode, setMode] = useLocalStorage<IncomeBasis>({
    key: INCOME_BASIS_STORAGE_KEY,
    defaultValue: 'take-home',
    getInitialValueInEffect: false,
  })

  const basisFortnightly = basisAmounts(summary, mode).fortnightlyCents
  const portionOf = (amounts: Amounts): number =>
    portionAgainst(amounts.fortnightlyCents, basisFortnightly)
  const rows = ledgerRows(summary, mode)
  // Same ledger from the real rows, keyed by label so each row can show its move.
  const baselineByLabel = new Map(
    (baseline ? ledgerRows(baseline, mode) : []).map((row) => [
      row.label,
      amountIn(row.amounts, period),
    ]),
  )

  const hasData =
    summary.available.annualCents !== 0 ||
    summary.outgoings.annualCents !== 0 ||
    summary.savingsBlock.annualCents !== 0 ||
    summary.oneOffCents !== 0

  return (
    <PageSection title="Summary">
      {toReview !== null && <TransactionReviewCard count={toReview} />}
      {getStarted && <GetStartedCard steps={getStarted} />}
      {!hasData ? (
        !getStarted && (
          <EmptyState>
            Nothing to reconcile yet. Add inflows and budget items to see how your money is
            allocated.
          </EmptyState>
        )
      ) : (
        <>
          <PeriodSwitch />
          <AllocationDonut summary={summary} mode={mode} period={period} setMode={setMode} />
          <CashFlowSankey
            summary={summary}
            mode={mode}
            period={period}
            lines={lines}
            sources={sources}
          />
          {wide ? (
            <DataTable label="Reconciliation">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th />
                  <Table.Th scope="col" ta="right">
                    {PERIOD_COPY[period].title}
                  </Table.Th>
                  <Table.Th scope="col" ta="right">
                    Annual
                  </Table.Th>
                  <Table.Th scope="col" ta="right">
                    Portion
                  </Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {rows.map((row) =>
                  row.running ? (
                    <RunningRow
                      key={row.label}
                      label={row.label}
                      amounts={row.amounts}
                      period={period}
                      baselineCents={baselineByLabel.get(row.label)}
                      portion={portionOf(row.amounts)}
                      signed={row.signed}
                    />
                  ) : (
                    <GroupTableRow
                      key={row.label}
                      row={row}
                      period={period}
                      baselineCents={baselineByLabel.get(row.label)}
                      portion={portionOf(row.amounts)}
                    />
                  ),
                )}
              </Table.Tbody>
            </DataTable>
          ) : (
            <Card withBorder radius="md" p="xs">
              <Stack gap={2}>
                {rows.map((row) => (
                  <ReconRow
                    key={row.label}
                    label={row.label}
                    amounts={row.amounts}
                    period={period}
                    baselineCents={baselineByLabel.get(row.label)}
                    portion={portionOf(row.amounts)}
                    running={row.running}
                    signed={row.signed}
                  />
                ))}
              </Stack>
            </Card>
          )}
          {summary.oneOffCents !== 0 && (
            <OneOffNote oneOffCents={summary.oneOffCents} period={period} />
          )}
        </>
      )}
    </PageSection>
  )
}
