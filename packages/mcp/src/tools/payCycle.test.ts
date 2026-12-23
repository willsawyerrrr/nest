import { describe, expect, it } from 'vitest'
import { failure } from '../test/failure.ts'
import { fakeContext, members } from '../test/fakeContext.ts'
import { addInflow, updateInflow } from './inflows.ts'
import { describePayCycle, payCadence, setPayCycle } from './payCycle.ts'
import { getFortnightlyBuffer } from './read.ts'

/** The fake context's household day. */
const TODAY = '2026-10-02'
const ID = '8f14e45f-ceea-4d7a-8f4e-6c1f3f6b2a10'

const cycle = (valid_from: string, cadence: string, payday_anchor: string | null = null) => ({
  household_id: 'h-1',
  valid_from,
  cadence,
  payday_anchor,
})
const START = cycle('1970-01-01', 'fortnightly')
const withCycles = (...household_pay_cycle: ReturnType<typeof cycle>[]) =>
  fakeContext({ tables: { household_pay_cycle, members } })

describe('describePayCycle', () => {
  it('reports the cycle in force, its period, and a pending change', async () => {
    const { ctx } = withCycles(
      cycle('2026-11-15', 'weekly', '2026-11-15'),
      cycle('2026-08-15', 'monthly', '2026-08-15'),
      START,
    )
    expect(await describePayCycle(ctx, TODAY)).toEqual({
      cadence: 'monthly',
      payday: '2026-08-15',
      current_period: { from: '2026-09-15', to: '2026-10-14' },
      pending: { from: '2026-11-15', cadence: 'weekly', payday: '2026-11-15' },
    })
    expect(await payCadence(ctx)).toBe('monthly')
  })

  it('reads a household with no history as fortnightly', async () => {
    expect(await payCadence(withCycles().ctx)).toBe('fortnightly')
  })
})

describe('setPayCycle', () => {
  const args = async (
    input: Parameters<typeof setPayCycle>[1],
    ...cycles: ReturnType<typeof cycle>[]
  ) => {
    const { ctx, state } = withCycles(...cycles)
    await setPayCycle(ctx, input)
    return state.rpcCalls[0]
  }

  it('changes from a coming payday, else from today, unless told otherwise', async () => {
    const fn = 'set_household_pay_cycle'
    expect(await args({ cadence: 'monthly', payday: '2026-10-15' }, START)).toEqual({
      fn,
      args: { p_cadence: 'monthly', p_payday_anchor: '2026-10-15', p_from: '2026-10-15' },
    })
    expect(await args({ cadence: 'monthly', payday: '2026-09-15' }, START)).toEqual({
      fn,
      args: { p_cadence: 'monthly', p_payday_anchor: '2026-09-15', p_from: null },
    })
    expect(
      await args({ cadence: 'weekly', payday: '2026-10-15', from: '2026-10-08' }, START),
    ).toEqual({
      fn,
      args: { p_cadence: 'weekly', p_payday_anchor: '2026-10-15', p_from: '2026-10-08' },
    })
  })

  it('keeps the stored payday of the cycle in force, clearing it only when told to', async () => {
    const monthly = cycle('2026-08-15', 'monthly', '2026-08-15')
    const anchor = async (input: Parameters<typeof setPayCycle>[1]) =>
      (await args(input, START, monthly))?.args.p_payday_anchor
    expect(await anchor({ cadence: 'monthly' })).toBe('2026-08-15')
    expect(await anchor({ cadence: 'monthly', payday: null })).toBeNull()
    expect(await anchor({ cadence: 'weekly' })).toBeNull()
  })

  it('answers each refusal with its own code and fixed copy', async () => {
    const code = async (failureMessage: string) => {
      const { ctx } = fakeContext({ rpcError: true, failureMessage })
      const error = await failure(setPayCycle(ctx, { cadence: 'weekly' }))
      expect(error.message).not.toContain(failureMessage)
      return error.code
    }
    expect(await code('pay_cycle_from_past')).toBe('pay_cycle_from_past')
    expect(await code('pay_cycle_cadence_invalid')).toBe('pay_cycle_cadence_invalid')
    expect(await code('upstream detail')).toBe('save_failed')
  })
})

describe('pay_cycle_offer', () => {
  const pay = { name: 'Pay', type: 'salary', member: 'Alex', amount_cents: 1_000_00 } as const
  const offer = async (
    input: Partial<Parameters<typeof addInflow>[1]>,
    ...cycles: ReturnType<typeof cycle>[]
  ) => {
    const { ctx, state } = withCycles(...(cycles.length > 0 ? cycles : [START]))
    const result = await addInflow(ctx, { ...pay, ...input })
    expect(state.rpcCalls).toEqual([])
    expect(state.inserts[0]?.row).not.toHaveProperty('pay_cycle_offer')
    return result.pay_cycle_offer
  }

  it('offers the cadence of a new salary or wage that differs from the pay cycle', async () => {
    expect(await offer({ schedule: 'annual', pay_schedule: 'monthly' })).toEqual({
      cadence: 'monthly',
      current_cadence: 'fortnightly',
      payday: null,
    })
    expect(
      await offer({
        type: 'wage',
        amount_cents: undefined,
        hourly_rate_cents: 50_00,
        hours_per_period: 10,
        schedule: 'weekly',
      }),
    ).toMatchObject({ cadence: 'weekly' })
  })

  it('names the first payday from the start of the inflow', async () => {
    const monthly = { schedule: 'monthly' } as const
    const payday = async (dates: object) => (await offer({ ...monthly, ...dates }))?.payday
    expect(await payday({ pay_anchor_date: '2026-09-15' })).toBe('2026-09-15')
    expect(await payday({ pay_anchor_date: '2026-09-15', starts_on: '2026-11-20' })).toBe(
      '2026-12-15',
    )
    expect(await payday({ starts_on: '2026-10-20' })).toBe('2026-10-20')
    expect(await payday({ starts_on: '2026-09-20' })).toBeNull()
  })

  it('offers nothing for a match, other income, a one-off, or pay that has ended', async () => {
    expect(await offer({ schedule: 'fortnightly' })).toBeNull()
    expect(await offer({ schedule: 'annual' })).toBeNull()
    expect(await offer({ type: 'other', schedule: 'monthly' })).toBeNull()
    expect(await offer({ paid_on: '2026-12-01' })).toBeNull()
    expect(await offer({ schedule: 'monthly', ends_on: '2026-10-01' })).toBeNull()
    expect(await offer({ schedule: 'monthly' }, START, cycle('2026-11-01', 'monthly'))).toBeNull()
  })

  it('offers on an edit only when it changes the pay cadence', async () => {
    const stored = {
      id: ID,
      household_id: 'h-1',
      ...pay,
      taxable: true,
      member_id: 'm-self',
      schedule: 'fortnightly',
      interval_count: null,
      paid_on: null,
      pay_schedule: null,
      pay_interval_count: null,
      starts_on: null,
      ends_on: null,
      pay_anchor_date: null,
    }
    const edit = async (from: object, changes: object) => {
      const { ctx } = fakeContext({
        tables: { inflows: [{ ...stored, ...from }], household_pay_cycle: [START], members },
      })
      return (await updateInflow(ctx, { id: ID, ...changes })).pay_cycle_offer
    }
    expect(await edit({}, { schedule: 'monthly' })).toMatchObject({ cadence: 'monthly' })
    expect(await edit({ schedule: 'monthly' }, { amount_cents: 2_000_00 })).toBeNull()
    expect(await edit({ schedule: 'monthly' }, { schedule: 'weekly' })).toMatchObject({
      cadence: 'weekly',
    })
  })
})

describe('getFortnightlyBuffer', () => {
  it('states every period and names the pay cycle, keeping the fortnightly fields', async () => {
    const { ctx } = fakeContext({
      tables: {
        members,
        household_pay_cycle: [cycle('1970-01-01', 'monthly')],
        budget_line: [
          {
            line_group: 'needs',
            amount_cents: 600_00,
            frequency: 'fortnightly',
            interval_count: null,
          },
        ],
      },
    })
    expect(await getFortnightlyBuffer(ctx)).toMatchObject({
      pay_cadence: 'monthly',
      weekly_buffer_cents: -300_00,
      fortnightly_buffer_cents: -600_00,
      monthly_buffer_cents: -1_300_00,
      outgoings_weekly_cents: 300_00,
      outgoings_fortnightly_cents: 600_00,
      outgoings_monthly_cents: 1_300_00,
      groups_monthly_cents: { needs: 1_300_00 },
    })
  })
})
