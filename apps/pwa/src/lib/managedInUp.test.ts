import { describe, expect, it } from 'vitest'
import { makeGoal, makeInstalmentLine, makeMaybuy } from '../test/fixtures'
import { instalmentLabel, isManagedInUp, isMaybuy } from './managedInUp'

describe('rows Up manages', () => {
  it('tells a Maybuy and its instalments from the household’s own rows', () => {
    expect(isManagedInUp(makeInstalmentLine())).toBe(true)
    expect(isManagedInUp(makeGoal())).toBe(false)
    expect(isMaybuy(makeMaybuy())).toBe(true)
    expect(isMaybuy(makeGoal({ managed_by: 'up' }))).toBe(false)
    expect(isMaybuy({})).toBe(false)
  })

  it.each([
    ['daily', '$50.00 a day'],
    ['weekly', '$50.00 a week'],
    ['fortnightly', '$50.00 a fortnight'],
    ['monthly', '$50.00 a month'],
  ] as const)('names a %s instalment', (instalment_frequency, label) => {
    expect(instalmentLabel(makeMaybuy({ instalment_cents: 50_00, instalment_frequency }))).toBe(
      label,
    )
  })

  it('has no instalment for any other goal', () => {
    expect(instalmentLabel(makeGoal())).toBeNull()
  })
})
