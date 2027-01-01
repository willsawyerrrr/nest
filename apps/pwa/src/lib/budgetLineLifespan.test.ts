import { describe, expect, it } from 'vitest'
import { makeBudgetLine, makeInstalmentLine } from '../test/fixtures'
import {
  activeBudgetLines,
  defaultCandidates,
  isDefaultBudgetLineFrom,
  LIFESPAN_COPY,
  lifespanNote,
  linesEndingBefore,
  liveBudgetLines,
  refusal,
  retireFailureMessage,
  startsLabel,
  upcomingStart,
} from './budgetLineLifespan'

const TODAY = '2026-06-01'

describe('budget line lifespans', () => {
  const current = makeBudgetLine({ id: 'current', starts_on: '2026-01-01' })
  const upcoming = makeBudgetLine({ id: 'upcoming', starts_on: '2026-07-01' })
  const stopped = makeBudgetLine({ id: 'stopped', starts_on: '2026-01-01', retired_on: TODAY })
  const stopping = makeBudgetLine({
    id: 'stopping',
    starts_on: '2026-01-01',
    retired_on: '2026-06-02',
  })

  it('names the lines ending before a pay, soonest first then by name', () => {
    const ending = (id: string, overrides: Partial<Parameters<typeof makeBudgetLine>[0]>) =>
      makeBudgetLine({ id, name: id, retired_on: '2026-06-10', ...overrides })
    const lines = [
      ending('Storage', {}),
      ending('Gym', {}),
      ending('Parking', { retired_on: '2026-06-05' }),
      ending('Later', { retired_on: '2026-08-01' }),
      ending('Runna', {}),
      makeBudgetLine({ id: 'next', name: 'Runna', starts_on: '2026-06-10' }),
      ending('Coffee', { allowance_member_id: 'm1' }),
      makeInstalmentLine({ retired_on: '2026-06-10' }),
    ]
    expect(linesEndingBefore(lines, '2026-07-01', TODAY).map((line) => line.id)).toEqual([
      'Parking',
      'Gym',
      'Storage',
    ])
  })

  it('lists every line not yet retired, and plans only those started', () => {
    const lines = [current, upcoming, stopped, stopping]
    expect(liveBudgetLines(lines, TODAY).map((line) => line.id)).toEqual([
      'current',
      'upcoming',
      'stopping',
    ])
    expect(activeBudgetLines(lines, TODAY).map((line) => line.id)).toEqual(['current', 'stopping'])
  })

  it('notes a line’s start today, and its start or stop within an earlier fortnight', () => {
    expect(lifespanNote(upcoming, TODAY, null)).toBe('Starts 1 July 2026')
    expect(lifespanNote(current, TODAY, null)).toBeNull()
    const fortnight = { periodStart: '2026-01-01', periodEnd: '2026-01-14' }
    expect(lifespanNote(current, TODAY, fortnight)).toBeNull()
    expect(
      lifespanNote(
        makeBudgetLine({ starts_on: '2026-01-05', retired_on: '2026-01-10' }),
        TODAY,
        fortnight,
      ),
    ).toBe('Started 5 Jan 2026 · Stopped 10 Jan 2026')
    expect(lifespanNote(stopped, TODAY, fortnight)).toBeNull()
    expect(
      lifespanNote(
        makeBudgetLine({
          line_group: 'temporary',
          starts_on: '2026-01-01',
          retired_on: '2026-01-10',
        }),
        TODAY,
        fortnight,
      ),
    ).toBe('Ended 9 Jan 2026')
  })

  it('names the start of a line not yet started only', () => {
    expect(upcomingStart(upcoming, TODAY)).toBe('2026-07-01')
    expect(upcomingStart(current, TODAY)).toBeUndefined()
    expect(startsLabel('2027-03-01')).toBe('Starts 1 Mar 2027')
  })

  it('reads the default in force on a day, or handed to the line later', () => {
    const history = [
      { valid_from: '2026-01-01', budget_line_id: 'a' },
      { valid_from: '2026-05-01', budget_line_id: 'b' },
      { valid_from: '2026-08-01', budget_line_id: 'c' },
    ]
    expect(isDefaultBudgetLineFrom(history, 'b', TODAY)).toBe(true)
    expect(isDefaultBudgetLineFrom(history, 'a', TODAY)).toBe(false)
    expect(isDefaultBudgetLineFrom(history, 'c', TODAY)).toBe(true)
    expect(isDefaultBudgetLineFrom([], 'a', TODAY)).toBe(false)
  })

  it('offers live, started, undrawn lines other than the one stopping, by name', () => {
    const lines = [
      makeBudgetLine({ id: 'x', name: 'Rent', starts_on: '2026-01-01' }),
      makeBudgetLine({ id: 'y', name: 'Groceries', starts_on: '2026-01-01' }),
      makeBudgetLine({ id: 'z', name: 'Utilities', starts_on: '2026-06-01' }),
      makeBudgetLine({ id: 'later', name: 'Gym', starts_on: '2026-07-01' }),
      makeBudgetLine({ id: 'drawn', name: 'Coffee', allowance_member_id: 'm1' }),
      makeBudgetLine({ id: 'gone', name: 'Old', retired_on: '2026-07-01' }),
      makeBudgetLine({
        id: 'course',
        name: 'Course',
        line_group: 'temporary',
        retired_on: '2026-06-02',
      }),
      makeInstalmentLine(),
      makeBudgetLine({ id: 'ended', name: 'Ended', line_group: 'temporary', retired_on: TODAY }),
    ]
    expect(defaultCandidates(lines, 'x', TODAY)).toEqual([
      { id: 'course', name: 'Course' },
      { id: 'y', name: 'Groceries' },
      { id: 'z', name: 'Utilities' },
    ])
  })

  it('names each refusal of Stop budgeting', () => {
    expect(retireFailureMessage({ message: 'budget_line_retire_before_start' })).toBe(
      LIFESPAN_COPY.changeBeforeStart,
    )
    expect(retireFailureMessage({ message: 'budget_line_retired' })).toBe(
      LIFESPAN_COPY.alreadyRetired,
    )
    expect(retireFailureMessage({ message: 'default_budget_line_invalid' })).toBe(
      LIFESPAN_COPY.newDefaultInvalid,
    )
    expect(retireFailureMessage({ message: 'budget_line_default_replacement_required' })).toBe(
      LIFESPAN_COPY.newDefaultInvalid,
    )
    expect(retireFailureMessage(new Error('boom'))).toMatch(/could not stop budgeting/i)
  })

  it('reads a refusal only from an error carrying a message', () => {
    expect(refusal({ message: 'budget_line_retired' })).toBe('budget_line_retired')
    expect(refusal({})).toBeUndefined()
    expect(refusal(null)).toBeUndefined()
    expect(refusal('budget_line_retired')).toBeUndefined()
  })
})
