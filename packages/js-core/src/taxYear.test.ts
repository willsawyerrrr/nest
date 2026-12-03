import { describe, expect, it } from 'vitest'
import { previewOneOffPaymentSplit, type InflowRow } from '@nest/household'
import { FY2026_CONFIG, FY2027_CONFIG } from '@nest/tax'
import { previewInflowDraft } from './inflows.ts'
import { summariseSuper } from './super.ts'

/** 00:30 on 1 July 2026 in Sydney, still 30 June in UTC. */
const SYDNEY_NEW_YEAR = '2026-06-30T14:30:00Z'

const salary: InflowRow = {
  member_id: 'm1',
  taxable: true,
  attracts_super: true,
  type: 'salary',
  schedule: 'annual',
  interval_count: null,
  amount_cents: 120_000_00,
  hourly_rate_cents: null,
  hours_per_period: null,
  starts_on: null,
  ends_on: null,
  paid_on: null,
  one_off_tax_treatment: null,
  years_of_service: null,
  is_joint: false,
  member_split_percent: null,
}

describe('summariseSuper', () => {
  const capAt = (timeZone: string) =>
    summariseSuper({
      inflows: [salary],
      profiles: [{ member_id: 'm1', carry_forward_cap_cents: 0 }],
      contributions: [],
      members: [{ id: 'm1' }],
      baselines: [],
      now: SYDNEY_NEW_YEAR,
      timeZone,
    }).members[0]!.caps?.concessionalCapCents

  it("reads the financial year's caps by the household's day", () => {
    expect(capAt('Australia/Sydney')).toBe(FY2027_CONFIG.super.concessionalCapCents)
    expect(capAt('UTC')).toBe(FY2026_CONFIG.super.concessionalCapCents)
  })
})

describe('previewInflowDraft', () => {
  const oneOff = {
    treatment: 'employment_termination' as const,
    amountCents: 300_000_00,
    dateOfBirth: null,
    paidOn: '2026-07-01',
  }
  const splitAt = (timeZone: string) =>
    previewInflowDraft({
      now: SYDNEY_NEW_YEAR,
      timeZone,
      isWage: false,
      schedule: 'annual',
      amountCents: 300_000_00,
      payCadence: null,
      oneOff,
    }).split

  it("reads a one-off's split against the household's financial year", () => {
    expect(splitAt('Australia/Sydney')).toEqual(previewOneOffPaymentSplit(oneOff, FY2027_CONFIG))
    expect(splitAt('UTC')).toEqual(previewOneOffPaymentSplit(oneOff, FY2026_CONFIG))
  })
})
