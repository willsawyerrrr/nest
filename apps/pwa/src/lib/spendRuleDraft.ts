import { dollarsToCents } from './money'
import {
  NO_CONDITIONS,
  sameConditions,
  SpendRuleCopy,
  type SpendRuleConditions,
  type SpendRuleTextMatch,
} from './spendRules'

export type AmountMode = 'any' | 'equals' | 'range'

/** The rule form's fields as typed. */
export interface SpendRuleDraft {
  payee: string
  payeeMatch: SpendRuleTextMatch
  categoryIds: string[]
  accountIds: string[]
  amountMode: AmountMode
  amount: number | string
  minimum: number | string
  maximum: number | string
  text: string
  /** The local day an "Also apply to earlier transactions" change applies from; null applies from now. */
  applyFrom: string | null
}

export const EMPTY_DRAFT: SpendRuleDraft = {
  payee: '',
  payeeMatch: 'contains',
  categoryIds: [],
  accountIds: [],
  amountMode: 'any',
  amount: '',
  minimum: '',
  maximum: '',
  text: '',
  applyFrom: null,
}

const dollars = (cents: number) => cents / 100

/** A live rule's conditions as the form's fields. */
export function draftOf(rule: SpendRuleConditions): SpendRuleDraft {
  const ranged = rule.amount_min_cents !== null || rule.amount_max_cents !== null
  return {
    ...EMPTY_DRAFT,
    payee: rule.description_pattern ?? '',
    payeeMatch: rule.description_match ?? 'contains',
    categoryIds: rule.up_category_ids ?? [],
    accountIds: rule.account_ids ?? [],
    amountMode: rule.amount_cents !== null ? 'equals' : ranged ? 'range' : 'any',
    amount: rule.amount_cents !== null ? dollars(rule.amount_cents) : '',
    minimum: rule.amount_min_cents !== null ? dollars(rule.amount_min_cents) : '',
    maximum: rule.amount_max_cents !== null ? dollars(rule.amount_max_cents) : '',
    text: rule.text_pattern ?? '',
  }
}

type Amounts = Pick<SpendRuleConditions, 'amount_cents' | 'amount_min_cents' | 'amount_max_cents'>
type AmountsResult = { amounts: Amounts } | { problem: string }

function draftAmounts(draft: SpendRuleDraft): AmountsResult {
  const cents = (value: number | string): number | null | undefined => {
    if (String(value).trim() === '') return null
    const parsed = dollarsToCents(value)
    return parsed !== null && parsed > 0 ? parsed : undefined
  }
  const invalid = { problem: SpendRuleCopy.amountInvalid }
  switch (draft.amountMode) {
    case 'any':
      return { amounts: { amount_cents: null, amount_min_cents: null, amount_max_cents: null } }
    case 'equals': {
      const exact = cents(draft.amount)
      return exact == null
        ? invalid
        : { amounts: { amount_cents: exact, amount_min_cents: null, amount_max_cents: null } }
    }
    case 'range': {
      const min = cents(draft.minimum)
      const max = cents(draft.maximum)
      if (min === undefined || max === undefined || (min === null && max === null)) return invalid
      if (min !== null && max !== null && min > max) {
        return { problem: SpendRuleCopy.rangeReversed }
      }
      return { amounts: { amount_cents: null, amount_min_cents: min, amount_max_cents: max } }
    }
  }
}

/** Why the amount typed cannot be saved, or null when it can. */
export function amountProblem(draft: SpendRuleDraft): string | null {
  const result = draftAmounts(draft)
  return 'problem' in result ? result.problem : null
}

/** The conditions the draft sets; null until it sets a valid one. */
export function draftConditions(draft: SpendRuleDraft): SpendRuleConditions | null {
  const result = draftAmounts(draft)
  if ('problem' in result) return null
  const payee = draft.payee.trim()
  const text = draft.text.trim()
  const conditions: SpendRuleConditions = {
    description_pattern: payee || null,
    description_match: payee ? draft.payeeMatch : null,
    up_category_ids: draft.categoryIds.length ? [...draft.categoryIds].sort() : null,
    account_ids: draft.accountIds.length ? [...draft.accountIds].sort() : null,
    ...result.amounts,
    text_pattern: text || null,
  }
  return sameConditions(conditions, NO_CONDITIONS) ? null : conditions
}
