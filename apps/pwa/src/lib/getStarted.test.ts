import { describe, expect, it } from 'vitest'
import { makeBudgetLine, makeInflow, makeMember } from '../test/fixtures'
import { getStartedSteps } from './getStarted'

const nothing = {
  inflows: [],
  budgetLines: [],
  members: [makeMember()],
  redbarkConnections: [],
  openfeedConnections: [],
}
const income = [makeInflow()]
const budget = [makeBudgetLine({ amount_cents: 100_00 })]

/** Each step's done state, in order. */
const doneStates = (input: Partial<Parameters<typeof getStartedSteps>[0]>) =>
  getStartedSteps({ ...nothing, ...input })?.map((step) => step.done)

describe('getStartedSteps', () => {
  it('lists income, budget and bank in order, none done for a new household', () => {
    expect(getStartedSteps(nothing)).toEqual([
      {
        title: 'Add your income',
        description: 'Your pay and any other money coming in. Nest works out the tax.',
        to: '/inflows',
        done: false,
      },
      {
        title: 'Add your budget',
        description: "Your bills, spending and savings, to see what's left over.",
        to: '/budget',
        done: false,
      },
      {
        title: 'Connect your bank',
        description: 'Optional. Brings in your balances and transactions.',
        to: '/settings/connections',
        done: false,
      },
    ])
  })

  it('marks income done once there is an inflow', () => {
    expect(doneStates({ inflows: income })).toEqual([true, false, false])
  })

  it('marks the budget done only once a line has an amount', () => {
    const unfunded = makeBudgetLine({ amount_cents: 0, is_gift_line: true })
    expect(doneStates({ budgetLines: [unfunded] })).toEqual([false, false, false])
    expect(doneStates({ budgetLines: [unfunded, ...budget] })).toEqual([false, true, false])
  })

  it('marks the bank done for any member’s Up, Redbark or openfeed connection', () => {
    const connected = makeMember({ id: 'm2', up_connected_at: '2027-01-01T00:00:00Z' })
    expect(doneStates({ members: [makeMember(), connected] })).toEqual([false, false, true])
    expect(doneStates({ redbarkConnections: [{ id: 'c1' }] })).toEqual([false, false, true])
    expect(doneStates({ openfeedConnections: [{ member_id: 'm1' }] })).toEqual([false, false, true])
  })

  it('is null once income and a budget are in place, whether or not a bank is connected', () => {
    expect(getStartedSteps({ ...nothing, inflows: income, budgetLines: budget })).toBeNull()
  })

  it('is null when the income or budget could not be loaded', () => {
    expect(getStartedSteps({ ...nothing, inflows: null })).toBeNull()
    expect(getStartedSteps({ ...nothing, budgetLines: null })).toBeNull()
  })
})
