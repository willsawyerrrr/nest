import { useState } from 'react'
import {
  configsByYear,
  financialYearInTimeZone,
  FY2027_CONFIG,
  type TaxYearConfig,
} from '@nest/tax'
import { useHouseholdTimeZone } from '../components/HouseholdProvider'

/** The time the calling component first rendered, stable across its re-renders. */
export function useNow(): Date {
  const [now] = useState(() => new Date())
  return now
}

/**
 * The financial year the calling component first rendered in, by the
 * household's local day, stable across its re-renders. Throws outside a
 * `HouseholdProvider`.
 */
export function useCurrentFinancialYear(): number {
  const timeZone = useHouseholdTimeZone()
  const [financialYear] = useState(() => financialYearInTimeZone(new Date(), timeZone))
  return financialYear
}

/** The tax config of {@link useCurrentFinancialYear}, FY2027's for a year without a published one. */
export function useCurrentTaxConfig(): TaxYearConfig {
  return configsByYear[useCurrentFinancialYear()] ?? FY2027_CONFIG
}
