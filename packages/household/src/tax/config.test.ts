import { describe, expect, it } from 'vitest'
import { FY2027_CONFIG } from '@nest/tax'
import { taxConfigFor } from '../tax.ts'

describe('taxConfigFor', () => {
  it('selects the published config for its financial year', () => {
    expect(taxConfigFor(2027)).toBe(FY2027_CONFIG)
  })

  it('falls back to FY2027 for a year without a published config', () => {
    expect(taxConfigFor(2050)).toBe(FY2027_CONFIG)
  })
})
