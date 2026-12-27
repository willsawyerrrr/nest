import { describe, expect, it } from 'vitest'
import { makeBudgetLine, makeInstalmentLine } from '../test/fixtures'
import { resolveRoute } from './budgetLineRoute'

describe('resolveRoute', () => {
  it('names the allowance a line is drawn from instead of a funding account', () => {
    const line = makeBudgetLine({
      line_group: 'discretionary',
      allowance_member_id: 'm1',
      destination_account_id: null,
    })
    expect(resolveRoute(line, [], new Map(), new Map([['m1', 'Ada’s allowance']]))).toEqual({
      iconName: 'Ada’s allowance',
      label: 'Ada’s allowance',
      title: 'Drawn from Ada’s allowance',
      drawn: true,
    })
  })

  it('names the goal a Temporary line saves for, for a member who can see it', () => {
    const goals = [{ id: 'maybuy', name: '🎮 Switch', linkedAccountId: 's1' }]
    expect(resolveRoute(makeInstalmentLine(), goals, new Map([['s1', 'Saver']]))).toEqual({
      iconName: 'Saver',
      label: 'Switch',
      title: 'Goal: Switch',
    })
    expect(resolveRoute(makeInstalmentLine(), [], new Map())).toBeUndefined()
  })

  it('names no goal that only repeats a Temporary line’s name', () => {
    const goals = [{ id: 'maybuy', name: 'Switch' }]
    expect(resolveRoute(makeInstalmentLine({ name: 'Switch' }), goals, new Map())).toBeUndefined()
  })

  it('names a Temporary line’s own funding account over its goal', () => {
    const line = makeInstalmentLine({ managed_by: null, destination_account_id: 'a1' })
    const goals = [{ id: 'maybuy', name: 'Switch' }]
    expect(resolveRoute(line, goals, new Map([['a1', 'Spending']]))).toMatchObject({
      title: 'Funded from Spending',
    })
  })

  it('falls back to the funding account when the allowance is not known', () => {
    const line = makeBudgetLine({
      line_group: 'discretionary',
      allowance_member_id: 'm1',
      destination_account_id: 'a1',
    })
    expect(resolveRoute(line, [], new Map([['a1', 'Spending']]))).toMatchObject({
      title: 'Funded from Spending',
    })
  })
})
