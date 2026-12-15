/**
 * Refreshes the exchange rates that budget lines priced in another currency
 * convert at. The `exchange-rate-sync` `pg_cron` schedule invokes it with the
 * service-role key; any other caller is refused. It stores the latest daily
 * rates and reprices those lines through the `apply_exchange_rates` RPC.
 */

import { createClient } from '@supabase/supabase-js'
import { handlePreflight, json, requirePost } from '../_shared/http.ts'
import { isServiceRoleToken } from '../up-sync/auth.ts'
import { fetchRates } from './rates.ts'
import { log, withTelemetry } from '../_shared/telemetry.ts'

Deno.serve(withTelemetry('exchange-rate-sync', async (request) => {
  const preflight = handlePreflight(request)
  if (preflight) return preflight
  const methodError = requirePost(request)
  if (methodError) return methodError

  const bearer = (request.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  if (!isServiceRoleToken(bearer)) return json({ error: 'Forbidden' }, 403)

  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!supabaseUrl || !serviceRoleKey) {
    return json({ error: 'Service-role credentials not configured' }, 500)
  }

  try {
    const { date, rates } = await fetchRates()
    const supabase = createClient(supabaseUrl, serviceRoleKey)
    const { data, error } = await supabase.rpc('apply_exchange_rates', {
      p_rates: rates,
      p_rate_on: date,
    })
    if (error) throw new Error(`Failed to apply exchange rates: ${error.message}`)
    return json({ date, currencies: Object.keys(rates).length, repriced: data })
  } catch (error) {
    log.error('Refreshing exchange rates failed:', error)
    return json({ error: 'Could not refresh exchange rates', code: 'rates_unavailable' }, 502)
  }
}))
