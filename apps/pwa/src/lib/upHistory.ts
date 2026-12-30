/** How far back `up-connect` can sync a member's Up history, by the code it takes. */
export type UpHistoryRange =
  | 'none'
  | 'this_month'
  | 'last_3_months'
  | 'this_financial_year'
  | 'last_financial_year'
  | 'all_time'

/** The choices in the order they are offered. */
export const UP_HISTORY_OPTIONS: { value: UpHistoryRange; label: string }[] = [
  { value: 'none', label: 'Don’t go back' },
  { value: 'this_month', label: 'This month' },
  { value: 'last_3_months', label: 'Last 3 months' },
  { value: 'this_financial_year', label: 'This financial year' },
  { value: 'last_financial_year', label: 'Last financial year' },
  { value: 'all_time', label: 'All time' },
]

/** The choice a connect form starts on. */
export const DEFAULT_UP_HISTORY: UpHistoryRange = 'last_financial_year'
