import { assertEquals } from '@std/assert'
import {
  isAutomaticTransfer,
  mapAccount,
  mapCover,
  mapSaverGoal,
  mapTransaction,
  readMaybuy,
  type SyncedAccount,
} from './map.ts'
import type { UpAccount, UpMaybuyInfo, UpSaver, UpTransaction } from '../_shared/up.ts'

function account(overrides: Partial<UpAccount['attributes']> = {}): UpAccount {
  return {
    id: 'acc-1',
    attributes: {
      displayName: 'Spending',
      accountType: 'TRANSACTIONAL',
      ownershipType: 'INDIVIDUAL',
      balance: { currencyCode: 'AUD', value: '12.34', valueInBaseUnits: 1234 },
      createdAt: '2026-01-01T00:00:00+11:00',
      ...overrides,
    },
  }
}

function transaction(
  attrs: Partial<UpTransaction['attributes']> = {},
  {
    accountId = 'acc-1',
    category = 'gifts-and-charity' as string | null,
    parentCategory = 'personal' as string | null,
    transferAccount = null as string | null,
  } = {},
): UpTransaction {
  return {
    id: 'tx-1',
    attributes: {
      status: 'SETTLED',
      description: 'Coffee',
      message: null,
      isCategorizable: true,
      amount: { currencyCode: 'AUD', value: '-4.50', valueInBaseUnits: -450 },
      createdAt: '2026-01-02T08:00:00+11:00',
      settledAt: '2026-01-02T09:00:00+11:00',
      transactionType: 'Purchase',
      deepLinkURL: 'up://transaction/tx-1',
      note: null,
      performingCustomer: { displayName: 'Alex' },
      ...attrs,
    },
    relationships: {
      account: { data: { id: accountId } },
      category: { data: category === null ? null : { id: category } },
      parentCategory: { data: parentCategory === null ? null : { id: parentCategory } },
      transferAccount: { data: transferAccount === null ? null : { id: transferAccount } },
    },
  }
}

/** The member's own spending account, as the account pass landed it. */
const ownAccount: SyncedAccount = {
  external_id: 'acc-1',
  id: 'local-acc-1',
  household_id: 'h-1',
  owner_member_id: 'm-1',
}

/** A joint account: shared across the household, so attributed to no member. */
const jointAccount: SyncedAccount = {
  external_id: 'acc-2',
  id: 'local-acc-2',
  household_id: 'h-1',
  owner_member_id: null,
}

const accounts = new Map([ownAccount, jointAccount].map((a) => [a.external_id, a]))

Deno.test('mapAccount maps a transactional account with cents passed through', () => {
  assertEquals(mapAccount(account()), {
    external_id: 'acc-1',
    name: 'Spending',
    type: 'transaction',
    balance_cents: 1234,
    currency: 'AUD',
    source: 'up',
  })
})

Deno.test('mapAccount maps SAVER to savings and HOME_LOAN to home_loan', () => {
  assertEquals(mapAccount(account({ accountType: 'SAVER' })).type, 'savings')
  assertEquals(mapAccount(account({ accountType: 'HOME_LOAN' })).type, 'home_loan')
})

Deno.test('mapTransaction maps a settled expense, attributed to the account owner', () => {
  assertEquals(mapTransaction(transaction(), accounts), {
    household_id: 'h-1',
    account_id: 'local-acc-1',
    member_id: 'm-1',
    external_id: 'tx-1',
    external_category: 'gifts-and-charity',
    external_parent_category: 'personal',
    is_categorizable: true,
    transaction_type: 'Purchase',
    deep_link_url: 'up://transaction/tx-1',
    up_message: null,
    up_note: null,
    performing_customer_name: 'Alex',
    posted_at: '2026-01-02T08:00:00+11:00',
    amount_cents: -450,
    description: 'Coffee',
    kind: 'expense',
    status: 'settled',
  })
})

Deno.test('mapTransaction leaves a joint-account transaction unattributed', () => {
  const row = mapTransaction(transaction({}, { accountId: 'acc-2' }), accounts)
  assertEquals(row?.account_id, 'local-acc-2')
  assertEquals(row?.member_id, null)
})

Deno.test('mapTransaction treats a non-negative amount as income', () => {
  assertEquals(
    mapTransaction(
      transaction({ amount: { currencyCode: 'AUD', value: '10.00', valueInBaseUnits: 1000 } }),
      accounts,
    )?.kind,
    'income',
  )
})

Deno.test("mapTransaction keeps Up's sign on a debit", () => {
  assertEquals(mapTransaction(transaction(), accounts)?.amount_cents, -450)
})

Deno.test('mapTransaction maps a HELD transaction to pending', () => {
  assertEquals(mapTransaction(transaction({ status: 'HELD' }), accounts)?.status, 'pending')
})

Deno.test('mapTransaction dates a transaction when it was made, held or settled', () => {
  for (const attrs of [{ status: 'HELD' as const, settledAt: null }, {}]) {
    assertEquals(
      mapTransaction(transaction(attrs), accounts)?.posted_at,
      '2026-01-02T08:00:00+11:00',
    )
  }
})

Deno.test('mapTransaction skips a transaction whose account is not synced', () => {
  // The account pass has not landed it, or the token cannot see it.
  assertEquals(mapTransaction(transaction({}, { accountId: 'acc-unknown' }), accounts), null)
})

Deno.test('mapTransaction carries a null category through', () => {
  assertEquals(
    mapTransaction(transaction({}, { category: null }), accounts)?.external_category,
    null,
  )
})

Deno.test('mapTransaction carries a null parent category through', () => {
  assertEquals(
    mapTransaction(transaction({}, { category: null, parentCategory: null }), accounts)
      ?.external_parent_category,
    null,
  )
})

Deno.test('mapTransaction maps a transaction naming a transfer account to transfer', () => {
  const row = mapTransaction(
    transaction({ isCategorizable: false }, { category: null, transferAccount: 'acc-2' }),
    accounts,
  )
  assertEquals(row?.kind, 'transfer')
  assertEquals(row?.is_categorizable, false)
})

Deno.test('mapTransaction maps an incoming transfer to transfer, not income', () => {
  assertEquals(
    mapTransaction(
      transaction(
        { amount: { currencyCode: 'AUD', value: '50.00', valueInBaseUnits: 50_00 } },
        { transferAccount: 'acc-2' },
      ),
      accounts,
    )?.kind,
    'transfer',
  )
})

Deno.test("mapTransaction carries Up's message and note into their own columns", () => {
  const row = mapTransaction(
    transaction({ message: 'Rent share', note: { text: 'Split with Sam' } }),
    accounts,
  )
  assertEquals(row?.up_message, 'Rent share')
  assertEquals(row?.up_note, 'Split with Sam')
  assertEquals('notes' in (row ?? {}), false)
})

Deno.test('mapTransaction leaves the performing customer null when Up omits it', () => {
  assertEquals(
    mapTransaction(transaction({ performingCustomer: null }), accounts)?.performing_customer_name,
    null,
  )
})

Deno.test('mapTransaction maps a transfer from outside the household to income', () => {
  const row = mapTransaction(
    transaction(
      {
        description: 'Transfer from $friend',
        isCategorizable: false,
        transactionType: 'Transfer',
        amount: { currencyCode: 'AUD', value: '25.00', valueInBaseUnits: 2500 },
      },
      { category: null },
    ),
    accounts,
  )
  assertEquals(row?.kind, 'income')
  assertEquals(row?.transaction_type, 'Transfer')
})

Deno.test('mapTransaction carries the Salary and Interest transaction types through', () => {
  for (const transactionType of ['Salary', 'Interest']) {
    const row = mapTransaction(
      transaction(
        { transactionType, amount: { currencyCode: 'AUD', value: '9.00', valueInBaseUnits: 900 } },
      ),
      accounts,
    )
    assertEquals(row?.kind, 'income')
    assertEquals(row?.transaction_type, transactionType)
  }
})

Deno.test('isAutomaticTransfer flags the moves Up makes on its own', () => {
  for (
    const [transactionType, description] of [
      ['Round Up', 'Round Up'],
      ['Round Up', 'Transfer to Emergency'],
      ['Scheduled Transfer', 'Auto Transfer to Water'],
      ['Transfer', 'Cover from Discretionary'],
      ['Transfer', 'Cover to 2Up Spending'],
      ['Transfer', 'Undo Cover from Discretionary'],
      ['Transfer', 'Forward to Emergency'],
      ['Transfer', 'Final interest payment from Holiday'],
      ['Transfer', 'Saved Up'],
    ]
  ) {
    assertEquals(
      isAutomaticTransfer(transaction({ transactionType, description })),
      true,
      description,
    )
  }
})

Deno.test('isAutomaticTransfer leaves transfers someone made, and other payments', () => {
  for (
    const [transactionType, description] of [
      ['Transfer', 'Transfer to Small Emergency'],
      ['Transfer', 'Transfer from $friend'],
      ['Transfer', 'Quick save transfer to Emergency'],
      ['Transfer', 'Top Up to Maybuy'],
      ['Purchase', 'Cover from Discretionary'],
      [null, 'Saved Up'],
    ] as const
  ) {
    assertEquals(
      isAutomaticTransfer(transaction({ transactionType, description })),
      false,
      description,
    )
  }
})

Deno.test('mapTransaction skips an automatic transfer', () => {
  const accounts = new Map([[ownAccount.external_id, ownAccount]])
  const cover = transaction({
    transactionType: 'Transfer',
    description: 'Cover from Discretionary',
  }, {
    transferAccount: 'acc-2',
  })
  assertEquals(mapTransaction(cover, accounts), null)
})

Deno.test('mapCover reads a spending-side cover and its undo', () => {
  const cover = (description: string, valueInBaseUnits: number) =>
    transaction(
      {
        description,
        transactionType: 'Transfer',
        isCategorizable: false,
        amount: { currencyCode: 'AUD', value: String(valueInBaseUnits / 100), valueInBaseUnits },
      },
      { category: null, parentCategory: null, transferAccount: 'saver-1' },
    )
  assertEquals(mapCover(cover('Cover from Holidays', 4500)), {
    external_id: 'tx-1',
    from_external_account_id: 'saver-1',
    amount_cents: 4500,
    posted_at: '2026-01-02T08:00:00+11:00',
  })
  assertEquals(mapCover(cover('Undo Cover from Holidays', -4500))?.amount_cents, -4500)
  assertEquals(mapCover(cover('Cover to 2Up Spending', -4500)), null, "the saver's mirror")
  assertEquals(mapCover(cover('Undo Cover to 2Up Spending', 4500)), null)
  assertEquals(mapCover(cover('Cover from Holidays', -4500)), null, 'a cover moves money in')
  assertEquals(mapCover(cover('Forward from Holidays', 4500)), null)
  assertEquals(
    mapCover(transaction({ description: 'Cover from Holidays' })),
    null,
    'not a transfer',
  )
  assertEquals(
    mapCover(transaction({ description: 'Cover from Holidays', transactionType: 'Transfer' })),
    null,
    'no saver named',
  )
})

/** An Up saver with a target and a date. */
function saver(
  saverInfo: Partial<UpSaver['attributes']['saverInfo']> = {},
  saverType: UpSaver['attributes']['saverType'] = 'SAVER',
  accountId: string | null = 'acc-1',
): UpSaver {
  return {
    id: 'saver-1',
    attributes: {
      saverType,
      saverInfo: {
        name: 'Car',
        goalAmount: { currencyCode: 'AUD', value: '12000.00', valueInBaseUnits: 12_000_00 },
        goalDate: '2027-04-30',
        ...saverInfo,
      },
    },
    relationships: { account: { data: accountId === null ? null : { id: accountId } } },
  }
}

Deno.test('mapSaverGoal carries the name, target and date onto the saver account', () => {
  assertEquals(mapSaverGoal(saver()), {
    external_id: 'acc-1',
    name: 'Car',
    target_amount_cents: 12_000_00,
    target_date: '2027-04-30',
  })
  assertEquals(mapSaverGoal(saver({ goalDate: null }))?.target_date, null)
  assertEquals(mapSaverGoal(saver({}, 'HOME_DEPOSIT'))?.name, 'Car')
})

Deno.test('mapSaverGoal skips a saver with no target or account, and a Maybuy', () => {
  assertEquals(mapSaverGoal(saver({ goalAmount: null })), null)
  assertEquals(
    mapSaverGoal(
      saver({ goalAmount: { currencyCode: 'AUD', value: '0.00', valueInBaseUnits: 0 } }),
    ),
    null,
  )
  assertEquals(mapSaverGoal(saver({}, 'SAVER', null)), null)
  assertEquals(mapSaverGoal(saver({}, 'MAYBUY')), null)
})

const aud = (cents: number) => ({
  currencyCode: 'AUD',
  value: (cents / 100).toFixed(2),
  valueInBaseUnits: cents,
})

/** The example Maybuy in Up's API specification, with `info` changed. */
function maybuy(info: Partial<UpMaybuyInfo> | null = {}): UpSaver {
  return {
    id: '76614907-841a-479a-b975-91902986f5a3',
    attributes: {
      saverType: 'MAYBUY',
      saverInfo: { name: 'Nintendo Switch OLED', goalAmount: aud(539_01), goalDate: null },
      maybuyInfo: info && {
        price: aud(539_01),
        installmentFrequency: 'FORTNIGHTLY',
        installmentAmount: aud(134_75),
        status: 'ACTIVE',
        createdAt: '2026-12-01T10:39:52+11:00',
        remainingInstallments: 3,
        nextScheduledAt: '2026-12-15T10:39:52+11:00',
        ...info,
      },
    },
    relationships: { account: { data: { id: 'acc-1' } } },
  }
}

const read = (info?: Partial<UpMaybuyInfo> | null) => readMaybuy(maybuy(info), 'acc-1')

Deno.test('readMaybuy carries the price and the instalments still to come', () => {
  assertEquals(read(), {
    kind: 'goal',
    target: {
      external_id: 'acc-1',
      name: 'Nintendo Switch OLED',
      target_amount_cents: 539_01,
      target_date: null,
      maybuy: {
        status: 'active',
        instalment_cents: 134_75,
        instalment_frequency: 'fortnightly',
        instalments_remaining: 3,
        next_instalment_at: '2026-12-14T23:39:52.000Z',
        created_at: '2026-11-30T23:39:52.000Z',
      },
    },
  })
})

Deno.test('readMaybuy takes no more instalments once a Maybuy is saved or paused', () => {
  const plan = (info: Partial<UpMaybuyInfo>) => {
    const reading = read(info)
    return reading.kind === 'goal' ? reading.target.maybuy : reading
  }
  const stopped = {
    instalment_cents: 134_75,
    instalment_frequency: 'fortnightly' as const,
    instalments_remaining: null,
    next_instalment_at: null,
    created_at: '2026-11-30T23:39:52.000Z',
  }
  assertEquals(plan({ status: 'SAVED', nextScheduledAt: null }), { ...stopped, status: 'saved' })
  assertEquals(plan({ status: 'PAUSED' }), { ...stopped, status: 'paused' })
  assertEquals(plan({ remainingInstallments: 0, nextScheduledAt: null }), {
    ...stopped,
    status: 'saved',
  }, 'active with nothing left')
})

Deno.test('readMaybuy ends one bought, declined or cancelled, whatever else it says', () => {
  for (const status of ['BOUGHT', 'NOT_BOUGHT', 'DELETED']) {
    assertEquals(read({ status, price: null, installmentAmount: null }), { kind: 'over' })
  }
})

Deno.test('readMaybuy leaves alone what it cannot read', () => {
  const unnamed = maybuy()
  assertEquals(
    readMaybuy({
      ...unnamed,
      attributes: {
        ...unnamed.attributes,
        saverInfo: { name: '', goalAmount: null, goalDate: null },
      },
    }, 'acc-1'),
    { kind: 'unreadable', reason: 'no name' },
  )
  const cases: [Partial<UpMaybuyInfo> | null, string][] = [
    [null, 'no maybuyInfo'],
    [{ price: null }, 'no price'],
    [{ price: aud(0) }, 'no price'],
    [{ installmentAmount: aud(1.5) }, 'no installmentAmount'],
    [{ installmentFrequency: 'YEARLY' }, 'unknown installmentFrequency'],
    [{ installmentFrequency: 'toString' }, 'unknown installmentFrequency'],
    [{ installmentFrequency: undefined }, 'unknown installmentFrequency'],
    [{ status: 'SNOOZED' }, 'unknown status'],
    [{ status: null }, 'unknown status'],
    [{ remainingInstallments: -1 }, 'no remainingInstallments'],
    [{ remainingInstallments: undefined }, 'no remainingInstallments'],
    [{ remainingInstallments: 1e9 }, 'no remainingInstallments'],
    [{ nextScheduledAt: null }, 'no nextScheduledAt'],
    [{ nextScheduledAt: 'soon' }, 'no nextScheduledAt'],
  ]
  for (const [info, reason] of cases) assertEquals(read(info), { kind: 'unreadable', reason })
})

Deno.test('readMaybuy does without a start day', () => {
  const reading = read({ createdAt: undefined })
  assertEquals(reading.kind === 'goal' && reading.target.maybuy?.created_at, null)
})
