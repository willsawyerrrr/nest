import { useState, type ReactNode } from 'react'
import { Stack } from '@mantine/core'
import { amountIn, budgetOverview, type MemberAllowance } from '@nest/plan'
import type { BudgetLine, BudgetLineInput } from '../hooks/useBudgetLines'
import { useConfirmDelete } from '../hooks/useConfirmDelete'
import { useInlineEditing } from '../hooks/useInlineEditing'
import { useViewPeriod } from '../hooks/useViewPeriod'
import { allowanceChoices, toPlanBudgetLine } from '../lib/allowances'
import { BUDGET_GROUPS } from '../lib/budgetGroups'
import {
  activeBudgetLines,
  canKeepBudgetLine,
  changeLabel,
  defaultCandidates,
  isBudgetLineOpen,
  upcomingChange,
  upcomingStart,
  withoutUpcomingChanges,
  type BudgetLineRetirement,
} from '../lib/budgetLineLifespan'
import { resolveRoute, type LinkableGoal } from '../lib/budgetLineRoute'
import { visibleBudgetLines } from '../lib/budgetLineSort'
import type { BudgetGroup } from '../lib/domain'
import type { ExchangeRate } from '../lib/foreignPrice'
import { isManagedInUp } from '../lib/managedInUp'
import { AddButton } from './AddButton'
import { BudgetLineFilters, useBudgetLineFilters } from './BudgetLineFilters'
import { BudgetLineForm } from './BudgetLineForm'
import { BudgetLineItem, type DerivedSource } from './BudgetLineItem'
import { BudgetLineKeepForm } from './BudgetLineKeepForm'
import { BudgetLineRetireForm } from './BudgetLineRetireForm'
import { DerivedBudgetLineForm, type DerivedLineValues } from './DerivedBudgetLineForm'
import { EmptyState } from './EmptyState'
import { GroupSection } from './GroupSection'

interface BudgetLineListProps {
  /** The lines not yet retired; one not yet started is listed but not totalled. */
  lines: BudgetLine[]
  /** The household's local day the lifespans are read on. */
  today: string
  /** The lines spending has counted toward, which stop rather than delete. */
  countedSpendIds?: ReadonlySet<string> | undefined
  /** Whether the line `id` is the household default on `day` or later. */
  isDefaultFrom?: ((id: string, day: string) => boolean) | undefined
  goals: LinkableGoal[]
  /** The household's accounts, offered as the funding destination on non-savings/investments lines. */
  accounts?: { id: string; name: string }[]
  /** The rates a manual line may be priced in another currency at. */
  exchangeRates?: readonly ExchangeRate[] | undefined
  /**
   * The members who have a spending allowance, with its plan shape: offered as a
   * source on Discretionary lines, and counted into the Discretionary subtotal in
   * place of the lines drawn from them.
   */
  allowances?: { name: string; allowance: MemberAllowance }[]
  /**
   * The signed-in member, who alone may draw an item from an allowance (theirs).
   * Items drawn from their allowance are listed on the allowance page, not here;
   * items drawn from a co-member's are private to them and never reach this list.
   */
  ownAllowanceMemberId?: string | null
  /** Rendered at the top of the Discretionary group, above its lines. */
  discretionaryHeader?: ReactNode
  /** The household's generic breakdowns; a line sourced from one links through to it and seeds its editor. */
  breakdowns?: { id: string; name: string; line_group: BudgetGroup }[]
  onCreate: (input: BudgetLineInput) => Promise<void>
  onUpdate: (id: string, input: BudgetLineInput) => Promise<void>
  /**
   * Saves a derived line's edit, fanning the name/group to its breakdown and the
   * funding account to the line. Omitted in planning mode, where a derived line is
   * read-only.
   */
  onUpdateDerivedLine?: ((lineId: string, values: DerivedLineValues) => Promise<void>) | undefined
  onDelete: (id: string) => void
  /** Stops budgeting for a line spending has counted toward. Omitted in planning mode. */
  onRetire?: ((id: string, retirement: BudgetLineRetirement) => Promise<void>) | undefined
  /** Clears a line's coming end. Omitted in planning mode. */
  onKeep?: ((id: string) => Promise<void>) | undefined
  /** Changes a line from a date. Omitted in planning mode. */
  onChangeFrom?: ((id: string, day: string, input: BudgetLineInput) => Promise<void>) | undefined
}

/** Which add form is open: the top-level item form or a per-group line form. */
type AddContext = { kind: 'item' } | { kind: 'group'; group: BudgetGroup }

/**
 * The household's budget lines grouped by the six groups, each group showing a
 * subtotal in the view period, a per-group add affordance, and inline add/edit forms.
 * A derived line (a gift line or one owned by a generic breakdown) edits inline
 * like a manual line — a generic line's name and group flow to the breakdown and
 * its funding account to the line — but its amount stays roll-up-owned, so it
 * carries an edit pencil and a chevron to its source (its breakdown, or the Gifts
 * tab) rather than a delete control. A manual line spending has counted toward
 * offers Stop budgeting instead of delete (neither in planning mode), one Up
 * manages takes no change at all, and a line not yet started is listed with its start day but left out of the subtotals.
 */
export function BudgetLineList({
  lines,
  today,
  countedSpendIds = new Set(),
  isDefaultFrom = () => false,
  goals,
  accounts = [],
  exchangeRates = [],
  allowances = [],
  ownAllowanceMemberId = null,
  discretionaryHeader,
  breakdowns = [],
  onCreate,
  onUpdate,
  onUpdateDerivedLine,
  onDelete,
  onRetire,
  onKeep,
  onChangeFrom,
}: BudgetLineListProps) {
  const period = useViewPeriod()
  // Account name lookup for each line's route badge and its icon.
  const accountNames = new Map(accounts.map((account) => [account.id, account.name]))
  const allowanceNames = new Map(
    allowances.map(({ name, allowance }) => [allowance.memberId, name]),
  )
  const planAllowances = allowances.map(({ allowance }) => allowance)
  const drawChoices = allowanceChoices(
    allowances,
    activeBudgetLines(lines, today),
    ownAllowanceMemberId,
  )
  const ownAllowance = allowances.find(
    ({ allowance }) => allowance.memberId === ownAllowanceMemberId,
  )
  const overview = budgetOverview(lines.map(toPlanBudgetLine), planAllowances, today)
  const breakdownsById = new Map(breakdowns.map((breakdown) => [breakdown.id, breakdown]))
  const inline = useInlineEditing<AddContext>()
  const { editingId, adding } = inline
  // The line whose coming change is being replaced, exclusive with the others.
  const [changingId, setChangingId] = useState<string | null>(null)
  // The line whose Stop or Keep budgeting form is open, exclusive with the add and edit forms.
  const [retiringId, setRetiringId] = useState<string | null>(null)
  const startAddingContext = (context: AddContext) => {
    setRetiringId(null)
    setChangingId(null)
    inline.startAdding(context)
  }
  const startEditing = (id: string) => {
    setRetiringId(null)
    setChangingId(null)
    inline.startEditing(id)
  }
  const startRetiring = (id: string) => {
    inline.close()
    setChangingId(null)
    setRetiringId(id)
  }
  const closeForms = () => {
    setRetiringId(null)
    setChangingId(null)
    inline.close()
  }
  const { confirm, modal } = useConfirmDelete()
  const addingItem = adding?.kind === 'item'
  const addingGroup = adding?.kind === 'group' ? adding.group : null
  const filters = useBudgetLineFilters()
  const { search } = filters

  const startAdding = (group: BudgetGroup) => startAddingContext({ kind: 'group', group })
  const startAddingItem = () => startAddingContext({ kind: 'item' })

  const searching = search !== ''
  const isOwnAllowanceLine = (line: BudgetLine) =>
    ownAllowance != null && line.allowance_member_id === ownAllowanceMemberId

  const routeOf = (line: BudgetLine) =>
    resolveRoute(line, goals, accountNames, allowanceNames)?.label

  const renderLine = (line: BudgetLine) => {
    const change = upcomingChange(line, lines, today)
    const changeText = change && changeLabel(line, change, routeOf)
    const breakdown = line.breakdown_id ? breakdownsById.get(line.breakdown_id) : undefined
    // A gift line is derived off `is_gift_line` (no breakdown); a generic
    // line is derived off its owning breakdown. Either edits inline: a
    // generic line's name and group flow to the breakdown and its funding
    // account to the line, while a gift line owns its own group and its
    // partition-derived name; the amount stays roll-up-owned in both.
    const isGift = line.is_gift_line
    const source: DerivedSource | undefined = isGift
      ? { isGift: true }
      : breakdown
        ? { isGift: false, breakdownId: breakdown.id }
        : undefined
    if (source) {
      return editingId === line.id && onUpdateDerivedLine ? (
        <DerivedBudgetLineForm
          key={line.id}
          initial={{
            id: line.id,
            breakdown_id: breakdown?.id ?? null,
            // A gift line's name is partition-derived, owned by the line;
            // a generic line's name is the breakdown's own name.
            name: isGift ? line.name : (breakdown?.name ?? line.name),
            // A gift line owns its own group; a generic line's group is the breakdown's.
            line_group: isGift ? line.line_group : (breakdown?.line_group ?? line.line_group),
            destination_account_id: line.destination_account_id,
            amount_cents: line.amount_cents,
            frequency: line.frequency,
            interval_count: line.interval_count,
            gift_recipient_member_id: line.gift_recipient_member_id,
          }}
          accounts={accounts}
          nameEditable={!isGift}
          onSave={async (values) => {
            await onUpdateDerivedLine(line.id, values)
            closeForms()
          }}
          onCancel={closeForms}
        />
      ) : (
        <BudgetLineItem
          key={line.id}
          line={line}
          route={resolveRoute(line, goals, accountNames, allowanceNames)}
          source={source}
          startsOn={upcomingStart(line, today)}
          onEdit={onUpdateDerivedLine ? () => startEditing(line.id) : undefined}
        />
      )
    }
    if (isManagedInUp(line)) {
      return (
        <BudgetLineItem
          key={line.id}
          line={line}
          route={resolveRoute(line, goals, accountNames)}
          startsOn={upcomingStart(line, today)}
          retiredOn={line.retired_on ?? undefined}
        />
      )
    }
    if (editingId === line.id) {
      return (
        <BudgetLineForm
          key={line.id}
          initial={line}
          goals={goals}
          accounts={accounts}
          allowances={drawChoices}
          exchangeRates={exchangeRates}
          today={today}
          onSubmit={async (input) => {
            await onUpdate(line.id, input)
            closeForms()
          }}
          onChangeFrom={
            onChangeFrom &&
            (async (day, input) => {
              await onChangeFrom(line.id, day, input)
              closeForms()
            })
          }
          onCancel={closeForms}
        />
      )
    }
    if (changingId === line.id && change && onChangeFrom) {
      return (
        <BudgetLineForm
          key={line.id}
          initial={change}
          changing={line}
          goals={goals}
          accounts={accounts}
          allowances={drawChoices}
          exchangeRates={exchangeRates}
          today={today}
          onSubmit={closeForms}
          onChangeFrom={async (day, input) => {
            await onChangeFrom(line.id, day, input)
            closeForms()
          }}
          onCancel={closeForms}
        />
      )
    }
    if (retiringId === line.id && onRetire && !change && isBudgetLineOpen(line, today)) {
      return (
        <BudgetLineRetireForm
          key={line.id}
          line={line}
          today={today}
          isDefaultFrom={(day) => isDefaultFrom(line.id, day)}
          defaultCandidates={(day) => defaultCandidates(lines, line.id, day)}
          onSubmit={async (retirement) => {
            await onRetire(line.id, retirement)
            closeForms()
          }}
          onCancel={closeForms}
        />
      )
    }
    const canKeep = change !== undefined || canKeepBudgetLine(line, today)
    if (retiringId === line.id && onKeep && canKeep) {
      return (
        <BudgetLineKeepForm
          key={line.id}
          line={line}
          change={changeText}
          onEditChange={
            onChangeFrom &&
            (() => {
              setRetiringId(null)
              setChangingId(line.id)
            })
          }
          onSubmit={async () => {
            await onKeep(line.id)
            closeForms()
          }}
          onCancel={closeForms}
        />
      )
    }
    // A line spending has counted toward is stopped, never deleted; planning
    // mode offers neither, as stopping is a real, dated change.
    const hasCountedSpend = countedSpendIds.has(line.id)
    return (
      <BudgetLineItem
        key={line.id}
        line={line}
        route={resolveRoute(line, goals, accountNames, allowanceNames)}
        startsOn={upcomingStart(line, today)}
        retiredOn={line.retired_on ?? undefined}
        onEdit={() => startEditing(line.id)}
        onDelete={
          hasCountedSpend
            ? undefined
            : () =>
                confirm({
                  title: 'Delete budget item?',
                  itemLabel: line.name,
                  onConfirm: () => onDelete(line.id),
                })
        }
        onRetire={
          hasCountedSpend && onRetire && !change && isBudgetLineOpen(line, today)
            ? () => startRetiring(line.id)
            : undefined
        }
        onKeep={onKeep && canKeep ? () => startRetiring(line.id) : undefined}
        change={changeText}
      />
    )
  }

  return (
    <Stack gap="lg">
      <AddButton label="Add item" onClick={startAddingItem} />
      <BudgetLineFilters filters={filters} />

      {addingItem && (
        <BudgetLineForm
          goals={goals}
          accounts={accounts}
          allowances={drawChoices}
          exchangeRates={exchangeRates}
          today={today}
          onSubmit={async (input) => {
            await onCreate(input)
            closeForms()
          }}
          onCancel={closeForms}
        />
      )}

      {BUDGET_GROUPS.map(({ value: group, label }) => {
        const groupLines = withoutUpcomingChanges(lines, today).filter(
          (line) => line.line_group === group && !isOwnAllowanceLine(line),
        )
        const visibleLines = visibleBudgetLines(groupLines, search, filters.key, filters.direction)
        if (searching && visibleLines.length === 0) {
          return null
        }
        return (
          <GroupSection
            key={group}
            title={label}
            subtotalCents={amountIn(overview.groupAmounts[group], period)}
            period={period}
          >
            {group === 'discretionary' && !searching && discretionaryHeader}
            {!searching && groupLines.length === 0 && addingGroup !== group && (
              <EmptyState>No {label.toLowerCase()} items yet.</EmptyState>
            )}

            {visibleLines.map(renderLine)}

            {!searching &&
              (addingGroup === group ? (
                <BudgetLineForm
                  defaultGroup={group}
                  goals={goals}
                  accounts={accounts}
                  allowances={drawChoices}
                  exchangeRates={exchangeRates}
                  today={today}
                  onSubmit={async (input) => {
                    await onCreate(input)
                    closeForms()
                  }}
                  onCancel={closeForms}
                />
              ) : (
                <AddButton label={`Add ${label} item`} onClick={() => startAdding(group)} />
              ))}
          </GroupSection>
        )
      })}

      {modal}
    </Stack>
  )
}
