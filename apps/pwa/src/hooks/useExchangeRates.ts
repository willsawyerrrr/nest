import { useQuery } from '@tanstack/react-query'
import type { ExchangeRate } from '../lib/foreignPrice'
import { supabase } from '../lib/supabase'

/**
 * The latest rate for each currency a budget line can be priced in, by code.
 * The rates are shared by every household, so the read is not household-scoped;
 * empty until it lands or if it fails, which offers Australian dollars alone.
 */
export function useExchangeRates(): ExchangeRate[] {
  const { data } = useQuery({
    queryKey: ['exchange_rate'],
    queryFn: async () => {
      const { data, error } = await supabase.from('exchange_rate').select('*').order('currency')
      if (error) {
        throw error
      }
      return data
    },
  })
  return data ?? []
}
