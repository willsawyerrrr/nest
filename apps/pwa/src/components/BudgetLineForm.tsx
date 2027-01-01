import { useState } from 'react'
import { NumberInput, Select, Switch, Text, TextInput } from '@mantine/core'
import { DateInput } from '@mantine/dates'
import { annualCents, lastActiveDay, retiredOnAfter } from '@nest/plan'
import type { BudgetLine, BudgetLineInput } from '../hooks/useBudgetLines'
import { useFormSubmit } from '../hooks/useFormSubmit'
import {
  ALLOWANCE_SOLE_MEMBER,
  isAllowanceOverdrawn,
  ITEM_OVERDRAWS_ALLOWANCE,
  SOLE_MEMBER_ALLOWANCE,
  type AllowanceChoice,
} from '../lib/allowances'
import { BUDGET_GROUPS } from '../lib/budgetGroups'
import { isBudgetLineOpen, LIFESPAN_COPY, refusal } from '../lib/budgetLineLifespan'
import type { LinkableGoal } from '../lib/budgetLineRoute'
import type { BudgetGroup, Frequency } from '../lib/domain'
import {
  AUD,
  audCents,
  conversionNote,
  currencyOptions,
  type ExchangeRate,
} from '../lib/foreignPrice'
import { FREQUENCY_OPTIONS } from '../lib/frequency'
import { isMaybuy, MANAGED_IN_UP_COPY } from '../lib/managedInUp'
import { isManagementUrlValid, normaliseManagementUrl } from '../lib/managementUrl'
import { centsToDollars, dollarsToCents } from '../lib/money'
import { EnumSelect } from './EnumSelect'
import { FormShell } from './FormShell'
import { MoneyInput } from './MoneyInput'

interface BudgetLineFormProps {
  initial?: BudgetLine
  /**
   * Seeds a new line from a wishlist item, or from the savings goal it is to fund
   * (`goalId`), which offers only the groups that can link one; ignored when editing.
   */
  draft?: { name: string; amountCents?: number | undefined; goalId?: string } | undefined
  defaultGroup?: BudgetGroup
  /** The allowance a new item is drawn from by default; ignored when editing. */
  defaultAllowanceMemberId?: string
  /** The household's goals, offered as a link target on savings/investments lines, bar Maybuys. */
  goals?: LinkableGoal[]
  /** The household's accounts, offered as the funding destination on non-savings/investments lines. */
  accounts?: { id: string; name: string }[]
  /** The members who have a spending allowance, offered as a source on Discretionary lines. */
  allowances?: AllowanceChoice[]
  /** The rates a line may be priced in another currency at; none offers AUD alone. */
  exchangeRates?: readonly ExchangeRate[] | undefined
  /** The household's local day: a new line's default start and the default change day. */
  today: string
  onSubmit: (input: BudgetLineInput) => void | Promise<void>
  /**
   * On an edit, offers "Change from a date": the save then stops the line that
   * day and starts a replacement with the form's fields. Omitted in planning mode.
   */
  onChangeFrom?: ((day: string, input: BudgetLineInput) => Promise<void>) | undefined
  /** The line whose coming change `initial` is: the save replaces that change, from its day by default. */
  changing?: BudgetLine | undefined
  onCancel?: () => void
}

/** The copy a failed save shows: a guard's refusal's own, else the generic. */
function saveFailureMessage(thrown: unknown): string {
  if (isAllowanceOverdrawn(thrown)) {
    return ITEM_OVERDRAWS_ALLOWANCE
  }
  switch (refusal(thrown)) {
    case 'budget_line_retire_before_start':
      return LIFESPAN_COPY.changeBeforeStart
    case 'budget_line_retired':
      return LIFESPAN_COPY.alreadyRetired
    case 'budget_line_managed':
      return MANAGED_IN_UP_COPY.item
    case 'savings_goal_funded_by_up':
      return MANAGED_IN_UP_COPY.funding
    case ALLOWANCE_SOLE_MEMBER:
      return SOLE_MEMBER_ALLOWANCE
    default:
      return 'Could not save this budget item. Please try again.'
  }
}

/** Whether lines in a group may link to a savings goal (the DB CHECK allows only these). */
function groupLinksGoal(group: BudgetGroup): boolean {
  return group === 'savings' || group === 'investments'
}

/**
 * Presentational add/edit form for a single manual budget line, with its start
 * date, a Temporary item's required end and, on an edit with `onChangeFrom`, "Change from a date". Once rates are
 * known, the amount may be priced in another currency, shown converted at the
 * latest rate. Persistence lives in the caller.
 */
export function BudgetLineForm({
  initial,
  draft,
  defaultGroup,
  defaultAllowanceMemberId,
  goals = [],
  accounts = [],
  allowances = [],
  exchangeRates = [],
  today,
  onSubmit,
  onChangeFrom,
  changing,
  onCancel,
}: BudgetLineFormProps) {
  const [group, setGroup] = useState<BudgetGroup>(initial?.line_group ?? defaultGroup ?? 'needs')
  const [name, setName] = useState(initial?.name ?? draft?.name ?? '')
  const [frequency, setFrequency] = useState<Frequency>(initial?.frequency ?? 'fortnightly')
  const [interval, setInterval] = useState<number | string>(initial?.interval_count ?? '')
  // The currency the amount is typed in, or null for Australian dollars.
  const [currency, setCurrency] = useState<string | null>(initial?.foreign_currency ?? null)
  const [amount, setAmount] = useState<number | string>(
    centsToDollars(initial?.foreign_amount_cents ?? initial?.amount_cents ?? draft?.amountCents),
  )
  const [goalId, setGoalId] = useState<string | null>(initial?.goal_id ?? draft?.goalId ?? null)
  const [destinationAccountId, setDestinationAccountId] = useState<string | null>(
    initial?.destination_account_id ?? null,
  )
  const [allowanceMemberId, setAllowanceMemberId] = useState<string | null>(
    initial?.allowance_member_id ?? defaultAllowanceMemberId ?? null,
  )
  const [managementUrl, setManagementUrl] = useState(initial?.management_url ?? '')
  const [startsOn, setStartsOn] = useState<string | null>(initial?.starts_on ?? today)
  // The day an edit applies from, or null to edit in place (correcting the line for every period).
  const [changeFrom, setChangeFrom] = useState<string | null>(
    changing && initial ? initial.starts_on : null,
  )
  // A Temporary item's last active day; every other group is open-ended.
  const [endsOn, setEndsOn] = useState<string | null>(
    initial?.line_group === 'temporary' && initial.retired_on
      ? lastActiveDay(initial.retired_on)
      : null,
  )
  const isTemporary = group === 'temporary'
  const changingFromADate = onChangeFrom !== undefined && changeFrom !== null
  const canChangeFrom =
    onChangeFrom !== undefined && initial != null && !changing && isBudgetLineOpen(initial, today)
  // A start before the line's retirement, where it has one the form does not set.
  const startValid =
    !startsOn ||
    !initial?.retired_on ||
    initial.line_group === 'temporary' ||
    startsOn < initial.retired_on
  // The day a change is refused for: before the line's own run, or after it.
  const changeFromError =
    !changeFrom || !initial
      ? undefined
      : changeFrom <= (changing ?? initial).starts_on
        ? LIFESPAN_COPY.changeBeforeStart
        : initial.retired_on && changeFrom >= initial.retired_on
          ? LIFESPAN_COPY.changeAfterEnd
          : undefined
  // The saved item's first day, which its end cannot come before.
  const firstDay = (changingFromADate ? changeFrom : startsOn) ?? initial?.starts_on ?? today
  const endValid = !isTemporary || (endsOn !== null && endsOn >= firstDay)
  const showGoalPicker = groupLinksGoal(group)
  const groups =
    !initial && draft?.goalId
      ? BUDGET_GROUPS.filter(({ value }) => groupLinksGoal(value))
      : BUDGET_GROUPS
  // Only a Discretionary item can be drawn from a member's allowance (the DB CHECK
  // allows only these), and one that is takes its funding from the allowance.
  const showAllowancePicker = group === 'discretionary' && allowances.length > 0
  const drawnFrom = showAllowancePicker
    ? allowances.find((allowance) => allowance.memberId === allowanceMemberId)
    : undefined
  // Savings/Investments lines route to their goal's account, so they carry no
  // direct destination; every other group offers a "Funded from" picker, unless
  // the item is drawn from an allowance, which routes it.
  const showAccountPicker = !groupLinksGoal(group) && !drawnFrom
  const isEveryN = frequency === 'every_n_weeks' || frequency === 'every_n_months'
  const intervalUnit = frequency === 'every_n_months' ? 'months' : 'weeks'
  const intervalValid = Number.isInteger(Number(interval)) && Number(interval) >= 1

  const changeGroup = (next: BudgetGroup) => {
    setGroup(next)
    if (groupLinksGoal(next)) {
      // Savings/Investments carry no direct destination (the DB CHECK bars it).
      setDestinationAccountId(null)
    } else {
      setGoalId(null)
    }
    if (next !== 'discretionary') {
      setAllowanceMemberId(null)
    }
  }

  const managementUrlValid = isManagementUrlValid(managementUrl)
  // An item cannot draw more over a year than its allowance has left, counting
  // back what this item already draws when editing; the database enforces the same.
  const typedCents = dollarsToCents(amount) ?? 0
  const rate = currency ? exchangeRates.find((candidate) => candidate.currency === currency) : null
  // Typed, or converted at the latest rate, or the line's own figure when no rate
  // is known for its currency.
  const amountCents = !currency
    ? typedCents
    : rate
      ? audCents(typedCents, rate)
      : (initial?.amount_cents ?? 0)
  const itemAnnualCents = annualCents(
    amountCents,
    frequency,
    isEveryN && intervalValid ? Number(interval) : undefined,
  )
  const drawing = changing ?? initial
  const alreadyDrawnCents =
    drawing?.allowance_member_id && drawing.allowance_member_id === drawnFrom?.memberId
      ? annualCents(drawing.amount_cents, drawing.frequency, drawing.interval_count ?? undefined)
      : 0
  const overdraws =
    drawnFrom !== undefined && itemAnnualCents > drawnFrom.remainingAnnualCents + alreadyDrawnCents
  const canSubmit =
    name.trim() !== '' &&
    amount !== '' &&
    (isEveryN ? interval !== '' && intervalValid : true) &&
    managementUrlValid &&
    (changingFromADate ? changeFromError === undefined : startValid) &&
    endValid &&
    !overdraws

  const { submitting, error, handleSubmit } = useFormSubmit({
    canSubmit,
    errorMessage: saveFailureMessage,
    onSubmit: (input) => (changingFromADate ? onChangeFrom(changeFrom, input) : onSubmit(input)),
    buildInput: (): BudgetLineInput => ({
      line_group: group,
      name: name.trim(),
      amount_cents: amountCents,
      frequency,
      interval_count: isEveryN ? Number(interval) : null,
      goal_id: showGoalPicker ? goalId : null,
      breakdown_id: null,
      destination_account_id: showAccountPicker ? destinationAccountId : null,
      allowance_member_id: drawnFrom ? drawnFrom.memberId : null,
      gift_recipient_member_id: null,
      is_gift_line: false,
      management_url: normaliseManagementUrl(managementUrl),
      // Stated only for a line priced, or once priced, in another currency.
      ...((currency || initial?.foreign_currency) && {
        foreign_currency: currency,
        foreign_amount_cents: currency ? typedCents : null,
      }),
      // Written only when moved: a new line starts today and an edit keeps its own start by default.
      ...(startsOn && startsOn !== (initial?.starts_on ?? today) && { starts_on: startsOn }),
      ...(isTemporary && endsOn
        ? { retired_on: retiredOnAfter(endsOn) }
        : initial?.line_group === 'temporary' && { retired_on: null }),
    }),
  })

  return (
    <FormShell
      onSubmit={handleSubmit}
      error={error}
      submitting={submitting}
      canSubmit={canSubmit}
      editing={Boolean(initial)}
      submitLabel={changingFromADate ? 'Save change' : undefined}
      addLabel="item"
      onCancel={onCancel}
    >
      <EnumSelect
        label="Group"
        size="sm"
        data={groups}
        value={group}
        onChange={(value) => value && changeGroup(value)}
        allowDeselect={false}
      />

      <TextInput
        label="Name"
        size="sm"
        value={name}
        onChange={(event) => setName(event.currentTarget.value)}
      />

      <EnumSelect
        label="Frequency"
        size="sm"
        description="Enter it however you pay it. Nest works out the other periods."
        data={FREQUENCY_OPTIONS}
        value={frequency}
        onChange={(value) => value && setFrequency(value)}
        allowDeselect={false}
      />

      {isEveryN && (
        <NumberInput
          label={`${intervalUnit === 'months' ? 'Months' : 'Weeks'} between allocations`}
          size="sm"
          description={`How many ${intervalUnit} apart each allocation lands (e.g. 4 for once every four ${intervalUnit}).`}
          min={1}
          step={1}
          allowDecimal={false}
          hideControls
          value={interval}
          onChange={setInterval}
        />
      )}

      {(exchangeRates.length > 0 || initial?.foreign_currency) && (
        <Select
          label="Currency"
          size="sm"
          description="A foreign price is converted to Australian dollars at the latest rate."
          data={currencyOptions(exchangeRates, initial?.foreign_currency ?? null)}
          value={currency ?? AUD}
          onChange={(value) => setCurrency(value && value !== AUD ? value : null)}
          allowDeselect={false}
          searchable
        />
      )}

      <MoneyInput
        label="Amount"
        size="sm"
        min={0}
        hideControls
        prefix={currency ? `${currency} ` : '$'}
        value={amount}
        onChange={setAmount}
        description={rate && amount !== '' ? conversionNote(amountCents, rate) : undefined}
        inputWrapperOrder={['label', 'input', 'description', 'error']}
        error={overdraws ? ITEM_OVERDRAWS_ALLOWANCE : undefined}
      />

      {showGoalPicker && (
        <>
          <Select
            label="Goal"
            size="sm"
            description="Optional. Links this line's contribution to a savings goal."
            placeholder="No goal"
            data={goals
              .filter((goal) => !isMaybuy(goal))
              .map((goal) => ({ value: goal.id, label: goal.name }))}
            value={goalId}
            onChange={setGoalId}
            clearable
            nothingFoundMessage="No goals yet"
          />
          <Text size="xs" c="dimmed">
            This line's pay split is routed to its goal's linked synced saver.
          </Text>
        </>
      )}

      {showAllowancePicker && (
        <>
          <Select
            label="Draw from allowance"
            size="sm"
            description="Optional. Counts this item against someone's allowance instead of adding to the budget on top of it."
            placeholder="Not drawn from an allowance"
            data={allowances.map((allowance) => ({
              value: allowance.memberId,
              label: allowance.name,
            }))}
            value={allowanceMemberId}
            onChange={setAllowanceMemberId}
            clearable
          />
          {drawnFrom && (
            <Text size="xs" c="dimmed">
              Paid from {drawnFrom.name}, so it is funded with the allowance.
            </Text>
          )}
        </>
      )}

      {showAccountPicker && (
        <Select
          label="Funded from"
          size="sm"
          description="Optional. The account or synced saver whose pay split funds this line."
          placeholder="Not routed"
          data={accounts.map((account) => ({ value: account.id, label: account.name }))}
          value={destinationAccountId}
          onChange={setDestinationAccountId}
          clearable
          searchable
          nothingFoundMessage="No matching accounts"
        />
      )}

      <TextInput
        label="Management link"
        size="sm"
        description="Optional. Where to manage or cancel this subscription."
        placeholder="netflix.com/account"
        inputMode="url"
        value={managementUrl}
        onChange={(event) => setManagementUrl(event.currentTarget.value)}
        error={
          managementUrlValid ? undefined : 'Enter a web address starting with http:// or https://'
        }
      />

      {canChangeFrom && (
        <Switch
          size="sm"
          label={LIFESPAN_COPY.changeFromLabel}
          description={LIFESPAN_COPY.changeFromDescription}
          checked={changeFrom !== null}
          onChange={(event) => setChangeFrom(event.currentTarget.checked ? today : null)}
        />
      )}

      {changingFromADate ? (
        <DateInput
          label="From"
          size="sm"
          valueFormat="D MMM YYYY"
          value={changeFrom}
          onChange={(value) => value && setChangeFrom(value)}
          error={changeFromError}
        />
      ) : (
        <DateInput
          label="Starts"
          size="sm"
          description={LIFESPAN_COPY.startsDescription}
          placeholder="Today"
          valueFormat="D MMM YYYY"
          clearable
          value={startsOn}
          onChange={setStartsOn}
          error={startValid ? undefined : LIFESPAN_COPY.startAfterStop}
        />
      )}

      {isTemporary && (
        <DateInput
          label="Ends"
          size="sm"
          description={LIFESPAN_COPY.endsDescription}
          placeholder="Pick a day"
          valueFormat="D MMM YYYY"
          required
          value={endsOn}
          onChange={setEndsOn}
          error={endsOn !== null && !endValid ? LIFESPAN_COPY.endBeforeStart : undefined}
        />
      )}
    </FormShell>
  )
}
