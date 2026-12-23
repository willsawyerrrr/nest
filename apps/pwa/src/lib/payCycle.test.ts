import { describe, expect, it } from 'vitest'
import type { PayCycle } from '@nest/plan'
import { makeInflow, makeOneOffInflow } from '../test/fixtures'
import {
  cadenceOn,
  cycleOn,
  nextPayday,
  nextPaydayLabel,
  offerCopy,
  pendingCycle,
  pendingLabel,
  startsLabel,
  switchFor,
} from './payCycle'

const TODAY = '2026-11-20'
const START: PayCycle = { valid_from: '1970-01-01', cadence: 'fortnightly', payday_anchor: null }
const COMING: PayCycle = {
  valid_from: '2026-12-15',
  cadence: 'monthly',
  payday_anchor: '2026-12-15',
}

describe('the cycle in force and to come', () => {
  it('takes the latest cycle begun, the earliest covering every day before it', () => {
    expect(cycleOn([COMING, START], TODAY)).toBe(START)
    expect(cycleOn([COMING, START], '2026-12-15')).toBe(COMING)
    expect(cycleOn([COMING], TODAY)).toBe(COMING)
    expect(cadenceOn([], TODAY)).toBe('fortnightly')
  })

  it('takes the first change after today', () => {
    const later = { ...COMING, valid_from: '2027-01-15' }
    expect(pendingCycle([later, START, COMING], TODAY)).toBe(COMING)
    expect(pendingCycle([START], TODAY)).toBeNull()
  })
})

describe('nextPayday', () => {
  it('is unknown until the cycle or a recurring salary or wage confirms a payday', () => {
    const payday = { pay_anchor_date: '2026-11-12' }
    expect(nextPayday([START], [], TODAY)).toBeNull()
    expect(nextPayday([START], [makeInflow({ type: 'other', ...payday })], TODAY)).toBeNull()
    expect(nextPayday([START], [makeOneOffInflow(payday)], TODAY)).toBeNull()
    expect(nextPayday([START], [makeInflow()], TODAY)).toBeNull()
    expect(nextPayday([START], [makeInflow(payday)], TODAY)).toBe('2026-11-26')
    expect(nextPayday([START], [makeInflow({ type: 'wage', ...payday })], TODAY)).toBe('2026-11-26')
    expect(nextPayday([{ ...START, payday_anchor: '2026-11-19' }], [], TODAY)).toBe('2026-12-03')
  })
})

describe('switchFor', () => {
  const monthly = makeInflow({ name: 'New job', schedule: 'annual', pay_schedule: 'monthly' })
  const offer = (...args: Parameters<typeof makeInflow>) =>
    switchFor([{ inflow: makeInflow({ ...monthly, ...args[0] }) }], [START], TODAY)

  it('offers the cadence a new salary or wage arrives on', () => {
    expect(offer()).toEqual({
      inflowName: 'New job',
      cadence: 'monthly',
      current: 'fortnightly',
      firstPayday: null,
    })
    expect(offer({ type: 'wage' })?.cadence).toBe('monthly')
  })

  it('offers nothing for a match, other income, a one-off or an ended inflow', () => {
    expect(offer({ pay_schedule: 'fortnightly' })).toBeNull()
    expect(offer({ type: 'reimbursement' })).toBeNull()
    expect(offer({ schedule: null, pay_schedule: null, paid_on: '2026-12-01' })).toBeNull()
    expect(offer({ ends_on: '2026-11-19' })).toBeNull()
    expect(offer({ ends_on: TODAY })).not.toBeNull()
  })

  it('offers for an edit only where the pay cadence changed', () => {
    const edit = (previous: Parameters<typeof makeInflow>[0], next: typeof previous = monthly) =>
      switchFor([{ inflow: makeInflow(next), previous: makeInflow(previous) }], [START], TODAY)
    expect(edit({ schedule: 'fortnightly' })?.cadence).toBe('monthly')
    expect(edit({ schedule: 'monthly' })).toBeNull()
    expect(edit({ schedule: 'every_n_months', interval_count: 1 })).toBeNull()
    expect(edit({ schedule: 'every_n_months', interval_count: 2 })?.cadence).toBe('monthly')
    expect(edit({ schedule: 'every_n_weeks', interval_count: 4 })?.cadence).toBe('monthly')
    const weekly = { schedule: 'weekly' } as const
    expect(edit({ schedule: 'every_n_weeks', interval_count: 1 }, weekly)).toBeNull()
    expect(edit({ schedule: 'every_n_weeks', interval_count: 2 }, weekly)?.cadence).toBe('weekly')
    expect(edit({ schedule: null, paid_on: '2026-09-01' })?.cadence).toBe('monthly')
  })

  it('compares with the cycle to come', () => {
    const cycles = [START, COMING]
    expect(switchFor([{ inflow: monthly }], cycles, TODAY)).toBeNull()
    expect(switchFor([{ inflow: makeInflow() }], cycles, TODAY)).toMatchObject({
      cadence: 'fortnightly',
      current: 'monthly',
    })
  })

  it('takes the first of several changes that calls for a switch', () => {
    const weekly = makeInflow({ name: 'Second', schedule: 'weekly' })
    const changes = [{ inflow: makeInflow() }, { inflow: weekly }, { inflow: monthly }]
    expect(switchFor(changes, [START], TODAY)?.inflowName).toBe('Second')
  })

  it('starts from the confirmed payday, stepped on to a later start', () => {
    expect(offer({ starts_on: '2026-12-01' })?.firstPayday).toBe('2026-12-01')
    expect(offer({ starts_on: '2026-10-01' })?.firstPayday).toBeNull()
    const anchored = { pay_anchor_date: '2026-11-15' }
    expect(offer(anchored)?.firstPayday).toBe('2026-11-15')
    expect(offer({ ...anchored, starts_on: '2026-11-01' })?.firstPayday).toBe('2026-11-15')
    expect(offer({ ...anchored, starts_on: '2026-12-16' })?.firstPayday).toBe('2027-01-15')
    expect(offer({ ...anchored, starts_on: '2026-12-15' })?.firstPayday).toBe('2026-12-15')
  })
})

describe('copy', () => {
  it('states the next payday, the change to come and when a change starts', () => {
    expect(nextPaydayLabel(null)).toBe('No payday set')
    expect(nextPaydayLabel('2027-01-07')).toBe('Next payday 7 Jan 2027')
    expect(pendingLabel(COMING, 'fortnightly')).toBe('Changes to monthly on 15 Dec 2026')
    expect(pendingLabel(COMING, 'monthly')).toBe('Payday changes on 15 Dec 2026')
    expect(startsLabel('2026-12-15', TODAY)).toBe('Starts on 15 Dec 2026')
    expect(startsLabel(TODAY, TODAY)).toBe('Starts today')
  })

  it('words an offer', () => {
    const copy = offerCopy({
      inflowName: 'New job',
      cadence: 'monthly',
      current: 'fortnightly',
      firstPayday: null,
    })
    expect(copy.title).toBe('Switch to a monthly pay cycle?')
    expect(copy.message).toMatch(
      /^New job is saved\. It is paid monthly, and your household’s pay cycle is fortnightly\./,
    )
    expect(copy.accept).toBe('Switch to monthly')
    expect(copy.decline).toBe('Stay fortnightly')
  })
})
