import { assertEquals } from '@std/assert'
import { accountName, amountCents, mapAccount, mapAccounts, mapAccountType } from './map.ts'

const account = {
  providerId: 'p',
  providerName: 'ANZ',
  accountId: 'a=',
  displayName: 'Everyday',
  productCategory: 'TRANS_AND_SAVINGS_ACCOUNTS',
}

Deno.test('mapAccountType reads the product category, then the name', () => {
  const type = (productCategory: string | undefined, displayName = 'Account') =>
    mapAccountType({ productCategory, displayName })
  assertEquals(type('TRANS_AND_SAVINGS_ACCOUNTS'), 'transaction')
  assertEquals(type('TRANS_AND_SAVINGS_ACCOUNTS', 'Savings Maximiser'), 'savings')
  assertEquals(type('TRANS_AND_SAVINGS_ACCOUNTS', 'Online Saver'), 'savings')
  assertEquals(type('TRANS_AND_SAVINGS_ACCOUNTS', 'GoalSaver'), 'savings')
  assertEquals(type('TRANS_AND_SAVINGS_ACCOUNTS', 'Mortgage Offset Saver'), 'offset')
  assertEquals(type('TERM_DEPOSITS'), 'savings')
  assertEquals(type('TRAVEL_CARDS'), 'transaction')
  assertEquals(type('RESIDENTIAL_MORTGAGES'), 'home_loan')
  assertEquals(type('CRED_AND_CHRG_CARDS'), 'credit')
  assertEquals(type('PERS_LOANS'), 'other')
  assertEquals(type(undefined), 'other')
})

Deno.test('accountName labels an account by its bank once, and a spending account by its member', () => {
  assertEquals(accountName(account, 'Alex', 'transaction'), "Alex's ANZ Everyday")
  assertEquals(accountName({ ...account, displayName: 'ANZ Plus' }, 'Alex', 'savings'), 'ANZ Plus')
  assertEquals(accountName(account, 'Alex', 'savings'), 'ANZ Everyday')
})

Deno.test('amountCents converts exact cents and refuses anything else', () => {
  assertEquals(amountCents('1234.56'), 1_234_56)
  assertEquals(amountCents('-1234.5'), -1_234_50)
  assertEquals(amountCents('7'), 7_00)
  assertEquals(amountCents('0.10000'), 10)
  assertEquals(amountCents('-0.00'), 0)
  for (const bad of ['1.234', '1,234.00', '', 'abc', 12, null, undefined]) {
    assertEquals(amountCents(bad), null)
  }
})

Deno.test('mapAccount keeps an unread, missing or foreign balance null', () => {
  const row = (balance: Parameters<typeof mapAccount>[1]) => mapAccount(account, balance, 'Alex')
  assertEquals(row({ accountId: 'a=', currency: 'AUD', currentBalance: '-5.25' }), {
    external_id: 'a=',
    name: "Alex's ANZ Everyday",
    institution_name: 'ANZ',
    type: 'transaction',
    currency: 'AUD',
    balance_cents: -5_25,
  })
  assertEquals(row(null).balance_cents, null)
  assertEquals(row({ accountId: 'a=', currency: 'AUD' }).balance_cents, null)
  const foreign = row({ accountId: 'a=', currency: 'USD', currentBalance: '5.00' })
  assertEquals([foreign.currency, foreign.balance_cents], ['USD', null])
})

Deno.test('mapAccounts ends names that would repeat with the last digits of the number', () => {
  const names = (...accounts: Partial<typeof account & { maskedNumber: string }>[]) =>
    mapAccounts(accounts.map((extra) => ({ ...account, ...extra })), new Map(), 'Alex')
      .map((row) => row.name)
  assertEquals(
    names(
      { displayName: 'Offset', maskedNumber: 'xxxx xxxx 1234' },
      { displayName: 'Offset', maskedNumber: 'xxxxx567' },
      { displayName: 'Offset' },
      { maskedNumber: 'xxxx 9999' },
    ),
    ['ANZ Offset 1234', 'ANZ Offset 567', 'ANZ Offset', "Alex's ANZ Everyday"],
  )
})

Deno.test('mapAccounts gives each account its own balance', () => {
  const rows = mapAccounts(
    [account, { ...account, accountId: 'b' }],
    new Map([['b', { accountId: 'b', currency: 'AUD', currentBalance: '2.00' }]]),
    'Alex',
  )
  assertEquals(rows.map((row) => row.balance_cents), [null, 2_00])
})
