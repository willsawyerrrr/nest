import { useState, type FormEvent } from 'react'
import { Group, MultiSelect, SegmentedControl, Stack, Switch, Text, TextInput } from '@mantine/core'
import { DateInput } from '@mantine/dates'
import type { SpendRulesData, UseSpendRulesResult } from '../hooks/useSpendRules'
import { formatCents } from '../lib/money'
import { financialYearStart, spendTarget, type SpendTarget } from '../lib/spend'
import {
  amountProblem,
  draftConditions,
  draftOf,
  EMPTY_DRAFT,
  type AmountMode,
  type SpendRuleDraft,
} from '../lib/spendRuleDraft'
import {
  describeMove,
  matchesHeading,
  ruleMatches,
  rulesAhead,
  rulesAheadHeading,
} from '../lib/spendRulePreview'
import {
  accountOptions,
  describeConditions,
  SpendRuleCopy,
  spendRuleFailure,
  targetName,
  type CurrentSpendRule,
  type SpendRuleMove,
  type SpendRuleTextMatch,
} from '../lib/spendRules'
import { categoryGroups } from '../lib/transactionReview'
import { FormShell } from './FormShell'
import { MoneyInput } from './MoneyInput'

/** The backdate switch and its day, shared by the rule form and the stop form. */
function BackdateFields({
  applyFrom,
  today,
  onChange,
}: {
  applyFrom: string | null
  today: string
  onChange: (applyFrom: string | null) => void
}) {
  return (
    <>
      <Switch
        label={SpendRuleCopy.backdateLabel}
        description={SpendRuleCopy.backdateDescription}
        checked={applyFrom !== null}
        onChange={(event) =>
          onChange(event.currentTarget.checked ? financialYearStart(today) : null)
        }
      />
      {applyFrom !== null && (
        <DateInput
          label="From"
          size="sm"
          valueFormat="D MMM YYYY"
          value={applyFrom}
          onChange={(value) => value && onChange(value)}
          error={applyFrom > today ? SpendRuleCopy.futureDay : undefined}
        />
      )}
    </>
  )
}

/** What a backdated change would move, once previewed. */
function MovesPreview({ data, moves }: { data: SpendRulesData; moves: SpendRuleMove[] }) {
  return (
    <Stack gap={4} data-testid="spend-rule-moves">
      <Text size="sm" fw={500}>
        {moves.length === 0
          ? 'No earlier transactions would move.'
          : `${moves.length} earlier transaction${moves.length === 1 ? '' : 's'} would move:`}
      </Text>
      {moves.slice(0, 20).map((move) => (
        <Group key={move.transaction_id} justify="space-between" wrap="nowrap" gap="xs">
          <Text size="xs" c="dimmed">
            {describeMove(data.names, move, data.localDay)}
          </Text>
          <Text size="xs" ff="monospace">
            {formatCents(move.amount_cents)}
          </Text>
        </Group>
      ))}
      {moves.length > 20 && (
        <Text size="xs" c="dimmed">
          and {moves.length - 20} more
        </Text>
      )}
    </Stack>
  )
}

/** A save after any backdate's preview: a backdated save first shows what would move, and saves on the second press. */
interface PreviewedSave<Key> {
  moves: SpendRuleMove[] | null
  previewedFor: Key | null
  submitting: boolean
  error: string | null
}

function isPreviewed<Key>(save: PreviewedSave<Key>, key: Key): boolean {
  return save.moves !== null && JSON.stringify(save.previewedFor) === JSON.stringify(key)
}

const IDLE = { moves: null, previewedFor: null, submitting: false, error: null }

/**
 * A rule's add and edit form: payee, Up categories, accounts, amount and note
 * text, ANDed; the recent spend the draft matches and the rules ahead taking
 * some of it; and the backdate, previewed before it saves.
 */
export function SpendRuleForm({
  data,
  rules,
  target,
  rule,
  onMoveFailure,
  onDone,
}: {
  data: SpendRulesData
  rules: Pick<UseSpendRulesResult, 'create' | 'update' | 'preview'>
  target: SpendTarget
  /** The rule edited; null adds one. */
  rule: CurrentSpendRule | null
  onMoveFailure: (failure: string | null) => void
  onDone: () => void
}) {
  const [draft, setDraft] = useState<SpendRuleDraft>(() => (rule ? draftOf(rule) : EMPTY_DRAFT))
  const [save, setSave] = useState<PreviewedSave<SpendRuleDraft>>(IDLE)
  const [putAhead, setPutAhead] = useState(false)
  const set = (fields: Partial<SpendRuleDraft>) =>
    setDraft((current) => ({ ...current, ...fields }))

  const conditions = draftConditions(draft)
  const editing = rule?.id ?? null
  const ahead = conditions ? rulesAhead(data, target, conditions, editing) : null
  const aheadOf = new Set(putAhead && ahead ? ahead.rules.map((candidate) => candidate.id) : [])
  const matches = conditions ? ruleMatches(data, target, conditions, editing, aheadOf) : []
  const needsPreview = draft.applyFrom !== null && !isPreviewed(save, draft)
  const backdateValid = draft.applyFrom === null || draft.applyFrom <= data.today

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!conditions || save.submitting) return
    const key = draft
    setSave((current) => ({ ...current, submitting: true, error: null }))
    try {
      if (draft.applyFrom !== null && !isPreviewed(save, key)) {
        const moves = await rules.preview({
          id: rule?.id,
          target: rule ? undefined : target,
          conditions,
          applyFrom: draft.applyFrom,
        })
        setSave({ moves, previewedFor: key, submitting: false, error: null })
        return
      }
      const failure = rule
        ? await rules.update(rule.id, conditions, draft.applyFrom, aheadOf)
        : await rules.create(target, conditions, draft.applyFrom, aheadOf)
      onMoveFailure(failure)
      onDone()
    } catch (error) {
      setSave((current) => ({ ...current, submitting: false, error: spendRuleFailure(error) }))
    }
  }

  return (
    <FormShell
      onSubmit={(event) => void submit(event)}
      error={save.error ?? amountProblem(draft)}
      submitting={save.submitting}
      canSubmit={conditions !== null && backdateValid}
      submitLabel={needsPreview ? 'Preview changes' : rule ? 'Save rule' : 'Add rule'}
      onCancel={onDone}
    >
      <Stack gap={4}>
        <Text size="sm" fw={500}>
          Payee
        </Text>
        <SegmentedControl
          aria-label="Payee match"
          size="xs"
          data={[
            { value: 'contains', label: 'Contains' },
            { value: 'equals', label: 'Is' },
          ]}
          value={draft.payeeMatch}
          onChange={(value) => set({ payeeMatch: value as SpendRuleTextMatch })}
        />
        <TextInput
          aria-label="Payee"
          value={draft.payee}
          onChange={(event) => set({ payee: event.currentTarget.value })}
        />
      </Stack>
      <MultiSelect
        label="Up category is one of"
        placeholder={draft.categoryIds.length ? undefined : 'Any category'}
        data={categoryGroups(data.words.categories)}
        value={draft.categoryIds}
        onChange={(categoryIds) => set({ categoryIds })}
        searchable
        clearable
      />
      <MultiSelect
        label="Account is one of"
        placeholder={draft.accountIds.length ? undefined : 'Any account'}
        data={accountOptions(data.words)}
        value={draft.accountIds}
        onChange={(accountIds) => set({ accountIds })}
        clearable
      />
      <Stack gap={4}>
        <Text size="sm" fw={500}>
          Amount
        </Text>
        <SegmentedControl
          aria-label="Amount match"
          size="xs"
          data={[
            { value: 'any', label: 'Any' },
            { value: 'equals', label: 'Exactly' },
            { value: 'range', label: 'Between' },
          ]}
          value={draft.amountMode}
          onChange={(value) => set({ amountMode: value as AmountMode })}
        />
        {draft.amountMode === 'equals' && (
          <MoneyInput
            aria-label="Amount"
            value={draft.amount}
            onChange={(amount) => set({ amount })}
          />
        )}
        {draft.amountMode === 'range' && (
          <Group gap="xs" wrap="nowrap" grow>
            <MoneyInput
              aria-label="Lowest amount"
              value={draft.minimum}
              onChange={(minimum) => set({ minimum })}
            />
            <MoneyInput
              aria-label="Highest amount"
              value={draft.maximum}
              onChange={(maximum) => set({ maximum })}
            />
          </Group>
        )}
      </Stack>
      <TextInput
        label="Up message, Up note or Nest note contains"
        value={draft.text}
        onChange={(event) => set({ text: event.currentTarget.value })}
      />
      {conditions && (
        <Stack gap={4} data-testid="spend-rule-matches">
          <Text size="sm" fw={500}>
            {matchesHeading(matches.length)}
          </Text>
          {matches.slice(0, 8).map((match) => (
            <Group key={match.id} justify="space-between" wrap="nowrap" gap="xs">
              <Stack gap={0} style={{ minWidth: 0 }}>
                <Text size="xs" truncate>
                  {match.title}
                </Text>
                <Text size="xs" c="dimmed" truncate>
                  {match.detail}
                </Text>
              </Stack>
              <Text size="xs" ff="monospace" style={{ flexShrink: 0 }}>
                {formatCents(match.amountCents)}
              </Text>
            </Group>
          ))}
        </Stack>
      )}
      {ahead && ahead.rules.length > 0 && (
        <Stack gap={4} data-testid="spend-rules-ahead">
          <Text size="sm" fw={500}>
            {rulesAheadHeading(ahead)}
          </Text>
          {ahead.rules.map((candidate) => (
            <Stack key={candidate.id} gap={0}>
              <Text size="xs">{targetName(data.names, spendTarget(candidate))}</Text>
              <Text size="xs" c="dimmed">
                {describeConditions(data.words, candidate).join(' · ')}
              </Text>
            </Stack>
          ))}
          <Switch
            label={SpendRuleCopy.putAheadLabel}
            description={SpendRuleCopy.putAheadDescription}
            checked={putAhead}
            onChange={(event) => setPutAhead(event.currentTarget.checked)}
          />
        </Stack>
      )}
      <BackdateFields
        applyFrom={draft.applyFrom}
        today={data.today}
        onChange={(applyFrom) => set({ applyFrom })}
      />
      {save.moves && isPreviewed(save, draft) && <MovesPreview data={data} moves={save.moves} />}
    </FormShell>
  )
}

/** Stopping a rule: from now, or backdated after a preview of what would move. */
export function SpendRuleRetireForm({
  data,
  rules,
  rule,
  onDone,
}: {
  data: SpendRulesData
  rules: Pick<UseSpendRulesResult, 'retire' | 'preview'>
  rule: CurrentSpendRule
  onDone: () => void
}) {
  const [applyFrom, setApplyFrom] = useState<string | null>(null)
  const [save, setSave] = useState<PreviewedSave<string | null>>(IDLE)
  const needsPreview = applyFrom !== null && !isPreviewed(save, applyFrom)

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (save.submitting) return
    const key = applyFrom
    setSave((current) => ({ ...current, submitting: true, error: null }))
    try {
      if (key !== null && !isPreviewed(save, key)) {
        const moves = await rules.preview({ id: rule.id, retire: true, applyFrom: key })
        setSave({ moves, previewedFor: key, submitting: false, error: null })
        return
      }
      await rules.retire(rule.id, key)
      onDone()
    } catch (error) {
      setSave((current) => ({ ...current, submitting: false, error: spendRuleFailure(error) }))
    }
  }

  return (
    <FormShell
      onSubmit={(event) => void submit(event)}
      error={save.error}
      submitting={save.submitting}
      canSubmit={applyFrom === null || applyFrom <= data.today}
      submitLabel={needsPreview ? 'Preview changes' : 'Stop rule'}
      onCancel={onDone}
    >
      <Text size="sm" fw={600}>
        Stop this rule
      </Text>
      {describeConditions(data.words, rule).map((condition) => (
        <Text key={condition} size="sm" c="dimmed">
          {condition}
        </Text>
      ))}
      <BackdateFields applyFrom={applyFrom} today={data.today} onChange={setApplyFrom} />
      {save.moves && isPreviewed(save, applyFrom) && (
        <MovesPreview data={data} moves={save.moves} />
      )}
    </FormShell>
  )
}
