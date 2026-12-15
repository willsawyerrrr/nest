import { getWebInstrumentations, initializeFaro, type TransportItem } from '@grafana/faro-web-sdk'
import { TracingInstrumentation } from '@grafana/faro-web-tracing'

/** Characters with a special meaning in a regular expression, escaped to match literally. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Redact bearer secrets from a URL or any text quoting one: the EOFY share
 * link's token path segment, and the auth tokens and codes Supabase puts in a
 * redirect's query or fragment.
 */
export function scrubUrls(text: string): string {
  return text
    .replace(/(\/share\/eofy\/)[^/?#"'\s]+/g, '$1[redacted]')
    .replace(
      /([?#&](?:access_token|refresh_token|provider_token|provider_refresh_token|code|token|token_hash|apikey)=)[^&#"'\s]+/g,
      '$1[redacted]',
    )
}

/** A transport item with every string in it passed through `scrubUrls`. */
export function scrubItem(item: TransportItem): TransportItem {
  return JSON.parse(scrubUrls(JSON.stringify(item))) as TransportItem
}

/**
 * Start Grafana Faro (errors, Web Vitals, sessions, navigation, and fetch
 * traces) when `VITE_FARO_URL` names a collector; otherwise do nothing. Console
 * output is not captured, and traces propagate only to the edge functions,
 * whose CORS allows `traceparent`.
 */
export function initFaro(): void {
  const url = import.meta.env.VITE_FARO_URL
  if (!url) return
  initializeFaro({
    url,
    app: {
      name: 'nest-pwa',
      version: import.meta.env.VITE_COMMIT_SHA,
      environment: import.meta.env.VITE_DEPLOYMENT_ENVIRONMENT,
    },
    instrumentations: [
      ...getWebInstrumentations({ captureConsole: false }),
      new TracingInstrumentation({
        instrumentationOptions: {
          propagateTraceHeaderCorsUrls: [
            new RegExp(`^${escapeRegExp(import.meta.env.VITE_SUPABASE_URL)}/functions/v1/`),
          ],
        },
      }),
    ],
    beforeSend: scrubItem,
  })
}
