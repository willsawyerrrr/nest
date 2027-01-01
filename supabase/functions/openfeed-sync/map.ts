/**
 * Pure mappers from openfeed resources to household ledger rows. Kept in a
 * server-free module so they can be unit-tested without starting the function.
 */

import type { OpenfeedAccount, OpenfeedBalance } from '../_shared/openfeed.ts'

export type AccountType =
  | 'transaction'
  | 'savings'
  | 'credit'
  | 'offset'
  | 'home_loan'
  | 'other'

/** A row for the `save_openfeed_accounts` RPC. */
export interface AccountRow {
  external_id: string
  name: string
  /** The bank the account is held with. */
  institution_name: string
  type: AccountType
  currency: string
  /** Null when no balance could be read, which leaves any known balance as it is. */
  balance_cents: number | null
}

/**
 * Maps the Consumer Data Right product category to an account type. The
 * category covering both everyday and savings accounts is told apart by name.
 */
export function mapAccountType(
  account: Pick<OpenfeedAccount, 'productCategory' | 'productName' | 'displayName'>,
): AccountType {
  switch (account.productCategory) {
    case 'TRANS_AND_SAVINGS_ACCOUNTS': {
      const name = `${account.displayName} ${account.productName ?? ''}`
      if (/offset/i.test(name)) return 'offset'
      return /sav(e|er|ers|ing|ings)\b/i.test(name) ? 'savings' : 'transaction'
    }
    case 'TERM_DEPOSITS':
      return 'savings'
    case 'TRAVEL_CARDS':
      return 'transaction'
    case 'RESIDENTIAL_MORTGAGES':
      return 'home_loan'
    case 'CRED_AND_CHRG_CARDS':
      return 'credit'
    default:
      return 'other'
  }
}

/**
 * The stored name: the bank's name, then the account's, without repeating a
 * bank the account's name already opens with. A `transaction` account is
 * prefixed with its member's name (`Alex's ANZ Everyday`), as a co-member sees
 * it by name.
 */
export function accountName(
  account: Pick<OpenfeedAccount, 'providerName' | 'displayName'>,
  memberName: string,
  type: AccountType,
): string {
  const bank = account.providerName.trim()
  const display = account.displayName.trim()
  const named = display.toLowerCase().startsWith(bank.toLowerCase())
    ? display
    : `${bank} ${display}`.trim()
  return type === 'transaction' ? `${memberName}'s ${named}` : named
}

/**
 * Converts a decimal amount string (`-1234.5`) to integer cents, or `null` when
 * it is malformed or finer than a cent. Integer arithmetic on the digits.
 */
export function amountCents(amount: unknown): number | null {
  if (typeof amount !== 'string') return null
  const match = /^([+-]?)(\d{1,13})(?:\.(\d{0,2})0*)?$/.exec(amount.trim())
  if (!match) return null
  const cents = Number(match[2]) * 100 + Number((match[3] ?? '').padEnd(2, '0'))
  return match[1] === '-' && cents !== 0 ? -cents : cents
}

/**
 * Maps an account and its balance, `null` when unread, to a ledger row. The
 * balance is the current one, negative when owing. Nest totals dollars alone,
 * so a balance in another currency counts as unread.
 */
export function mapAccount(
  account: OpenfeedAccount,
  balance: OpenfeedBalance | null,
  memberName: string,
): AccountRow {
  const type = mapAccountType(account)
  const currency = balance?.currency?.toUpperCase() ?? 'AUD'
  return {
    external_id: account.accountId,
    name: accountName(account, memberName, type),
    institution_name: account.providerName.trim(),
    type,
    currency,
    balance_cents: balance && currency === 'AUD' ? amountCents(balance.currentBalance) : null,
  }
}

/** Up to the last four digits of a masked account number; `null` when it ends in none. */
function lastDigits(maskedNumber: string | undefined): string | null {
  return /\d{1,4}$/.exec(maskedNumber?.trim() ?? '')?.[0] ?? null
}

/**
 * Maps every account a member shares, with the balances read by account id.
 * Accounts that would share a name, as two of one bank product do, each end
 * with the last digits of their number (`CommBank Everyday Offset 1234`).
 */
export function mapAccounts(
  accounts: readonly OpenfeedAccount[],
  balances: ReadonlyMap<string, OpenfeedBalance>,
  memberName: string,
): AccountRow[] {
  const rows = accounts.map((account) =>
    mapAccount(account, balances.get(account.accountId) ?? null, memberName)
  )
  const uses = new Map<string, number>()
  for (const { name } of rows) uses.set(name, (uses.get(name) ?? 0) + 1)
  return rows.map((row, index) => {
    const digits = lastDigits(accounts[index].maskedNumber)
    return digits && uses.get(row.name)! > 1 ? { ...row, name: `${row.name} ${digits}` } : row
  })
}
