import type { Member } from '../hooks/useMembers'
import type { Account, AccountType } from './domain'
import { memberName } from './members'

/** The human label for every account type; `transaction` is Up's Spending account. */
const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  transaction: 'Spending',
  savings: 'Savings',
  offset: 'Offset',
  credit: 'Credit',
  home_loan: 'Home loan',
  other: 'Other',
}

/** The account types in display order: everyday money, then debts, then the rest. */
export const ACCOUNT_TYPE_ORDER: readonly AccountType[] = [
  'transaction',
  'savings',
  'offset',
  'credit',
  'home_loan',
  'other',
]

/** The human label for an account type. */
export function accountTypeLabel(type: AccountType): string {
  return ACCOUNT_TYPE_LABELS[type]
}

/** Where an account comes from: its bank, or `Manual` for one entered by hand. */
export function accountSourceLabel(account: Pick<Account, 'source' | 'institution_name'>): string {
  switch (account.source) {
    case 'up':
      return 'Up'
    case 'openfeed':
      return account.institution_name ?? 'Bank'
    case 'manual':
      return 'Manual'
  }
}

/** Who an account belongs to: its owner's name, or `Joint` for a shared account. */
export function accountOwnerLabel(account: Account, members: Member[]): string {
  return account.owner_member_id === null ? 'Joint' : memberName(members, account.owner_member_id)
}

/** A run of accounts of one type, with the sum of their balances. */
export interface AccountTypeGroup {
  type: AccountType
  label: string
  accounts: Account[]
  totalCents: number
}

/**
 * The accounts grouped by type in {@link ACCOUNT_TYPE_ORDER}, keeping their
 * incoming order within each group and omitting empty types. Each total sums
 * every balance in the group, whether or not it counts toward net worth.
 */
export function groupAccountsByType(accounts: Account[]): AccountTypeGroup[] {
  return ACCOUNT_TYPE_ORDER.flatMap((type) => {
    const inType = accounts.filter((account) => account.type === type)
    if (inType.length === 0) {
      return []
    }
    return [
      {
        type,
        label: accountTypeLabel(type),
        accounts: inType,
        totalCents: inType.reduce((sum, account) => sum + account.balance_cents, 0),
      },
    ]
  })
}

/** The longest name a member can give an account. */
export const ACCOUNT_NAME_LIMIT = 60

/**
 * Whether `memberId` can rename an account: only their own openfeed accounts. An
 * Up account takes its name from Up.
 */
export function canRenameAccount(account: Account, memberId: string | null): boolean {
  return (
    account.source === 'openfeed' &&
    account.source_name !== null &&
    memberId !== null &&
    account.owner_member_id === memberId
  )
}
