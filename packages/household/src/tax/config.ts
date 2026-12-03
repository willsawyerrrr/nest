/**
 * The verified per-financial-year tax + super config the household shaping runs
 * against, and the set of years a config is published for.
 */

import { configsByYear, FY2027_CONFIG, type TaxYearConfig } from '@nest/tax'

/**
 * The verified tax + super config for `financialYear`, falling back to FY2027
 * for a year without a published config.
 */
export function taxConfigFor(financialYear: number): TaxYearConfig {
  return configsByYear[financialYear] ?? FY2027_CONFIG
}

/** Every financial year with a published tax config, most recent first. */
export const availableFinancialYears: readonly number[] = Object.keys(configsByYear)
  .map(Number)
  .sort((a, b) => b - a)
