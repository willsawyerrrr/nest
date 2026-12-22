import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_ASSUMPTIONS } from '@nest/plan'
import {
  ASSUMPTIONS_STORAGE_KEY,
  DEFAULT_PROJECTION_HORIZON_OPTION,
  PROJECTION_HORIZON_STORAGE_KEY,
  readAssumptions,
  readProjectionHorizon,
  readProjectionOpen,
  writeAssumptions,
  writeProjectionHorizon,
  writeProjectionOpen,
} from './retirement'

afterEach(() => localStorage.clear())

describe('readAssumptions / writeAssumptions', () => {
  it('returns the defaults when nothing is stored', () => {
    expect(readAssumptions()).toEqual(DEFAULT_ASSUMPTIONS)
  })

  it('round-trips written assumptions', () => {
    const assumptions = {
      retirementAge: 65,
      expectedReturnPct: 6,
      inflationPct: 3,
      contributionGrowthPct: 2,
    }
    writeAssumptions(assumptions)
    expect(readAssumptions()).toEqual(assumptions)
  })

  it('fills missing or invalid fields from the defaults', () => {
    localStorage.setItem(
      ASSUMPTIONS_STORAGE_KEY,
      JSON.stringify({ expectedReturnPct: 8, inflationPct: 'nope' }),
    )
    expect(readAssumptions()).toEqual({
      ...DEFAULT_ASSUMPTIONS,
      expectedReturnPct: 8,
    })
  })

  it('falls back to the defaults on unparseable storage', () => {
    localStorage.setItem(ASSUMPTIONS_STORAGE_KEY, '{not json')
    expect(readAssumptions()).toEqual(DEFAULT_ASSUMPTIONS)
  })
})

describe('projection horizon', () => {
  it('defaults to "to retirement" when nothing is stored', () => {
    expect(readProjectionHorizon()).toBe(DEFAULT_PROJECTION_HORIZON_OPTION)
    expect(DEFAULT_PROJECTION_HORIZON_OPTION).toBe('retirement')
  })

  it('round-trips a written horizon option', () => {
    writeProjectionHorizon('10y')
    expect(readProjectionHorizon()).toBe('10y')
  })

  it('falls back to the default for an unrecognised stored value', () => {
    localStorage.setItem(PROJECTION_HORIZON_STORAGE_KEY, '99y')
    expect(readProjectionHorizon()).toBe(DEFAULT_PROJECTION_HORIZON_OPTION)
  })
})

describe('projection open state', () => {
  it('is collapsed by default when nothing is stored', () => {
    expect(readProjectionOpen()).toBe(false)
  })

  it('round-trips the open and collapsed states', () => {
    writeProjectionOpen(true)
    expect(readProjectionOpen()).toBe(true)
    writeProjectionOpen(false)
    expect(readProjectionOpen()).toBe(false)
  })
})
