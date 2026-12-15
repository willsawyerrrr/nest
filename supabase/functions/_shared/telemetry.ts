/**
 * OpenTelemetry logs and traces for edge functions, exported over OTLP/HTTP to
 * `OTEL_EXPORTER_OTLP_ENDPOINT` with `OTEL_EXPORTER_OTLP_HEADERS`. Hosted
 * Supabase offers no way to configure Deno's built-in exporter, so the SDK is
 * set up here. With the endpoint unset, every export is a no-op and `log` only
 * writes to the console, which Supabase's own function logs keep either way.
 */

import {
  type Attributes,
  context,
  propagation,
  SeverityNumber,
  SpanKind,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api'
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks'
import { W3CTraceContextPropagator } from '@opentelemetry/core'
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-proto'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto'
import { resourceFromAttributes } from '@opentelemetry/resources'
import { BatchLogRecordProcessor, LoggerProvider } from '@opentelemetry/sdk-logs'
import { BatchSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace'

declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void } | undefined

type Level = 'debug' | 'info' | 'warn' | 'error'

const SEVERITY: Record<Level, SeverityNumber> = {
  debug: SeverityNumber.DEBUG,
  info: SeverityNumber.INFO,
  warn: SeverityNumber.WARN,
  error: SeverityNumber.ERROR,
}

interface Providers {
  tracer: TracerProvider
  logger: LoggerProvider
}

let providers: Providers | null | undefined

/** The SDK providers, built on first use; `null` when no endpoint is configured. */
function setUp(): Providers | null {
  if (providers !== undefined) return providers
  const endpoint = Deno.env.get('OTEL_EXPORTER_OTLP_ENDPOINT')
  if (!endpoint) return (providers = null)
  const base = endpoint.replace(/\/$/, '')
  const headers = parseHeaders(Deno.env.get('OTEL_EXPORTER_OTLP_HEADERS') ?? '')
  const resource = resourceFromAttributes({
    'service.namespace': 'nest',
    'service.name': 'edge-functions',
    'deployment.environment': Deno.env.get('SUPABASE_URL')?.endsWith('.supabase.co')
      ? 'production'
      : 'development',
  })
  context.setGlobalContextManager(new AsyncLocalStorageContextManager())
  propagation.setGlobalPropagator(new W3CTraceContextPropagator())
  const tracer = new TracerProvider({
    resource,
    spanProcessors: [
      new BatchSpanProcessor({
        exporter: new OTLPTraceExporter({ url: `${base}/v1/traces`, headers }),
      }),
    ],
  })
  trace.setGlobalTracerProvider(tracer)
  const logger = new LoggerProvider({
    resource,
    processors: [
      new BatchLogRecordProcessor({
        exporter: new OTLPLogExporter({ url: `${base}/v1/logs`, headers }),
      }),
    ],
  })
  return (providers = { tracer, logger })
}

/** Parse the `key=value,key=value` form of `OTEL_EXPORTER_OTLP_HEADERS`. */
export function parseHeaders(raw: string): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const pair of raw.split(',')) {
    const at = pair.indexOf('=')
    if (at > 0) headers[pair.slice(0, at).trim()] = decodeURIComponent(pair.slice(at + 1).trim())
  }
  return headers
}

function emit(level: Level, message: string, detail?: unknown): void {
  if (detail === undefined) console[level](message)
  else console[level](message, detail)
  providers?.logger.getLogger('nest').emit({
    severityNumber: SEVERITY[level],
    severityText: level.toUpperCase(),
    body: message,
    attributes: detailAttributes(detail),
  })
}

/** OTLP attributes for a log line's `detail`: an error's type and message, else its JSON. */
function detailAttributes(detail: unknown): Attributes | undefined {
  if (detail === undefined) return undefined
  if (detail instanceof Error) {
    return { 'exception.type': detail.name, 'exception.message': detail.message }
  }
  return { detail: typeof detail === 'string' ? detail : JSON.stringify(detail) }
}

/**
 * Writes `message` and any `detail` to the console and, inside `withTelemetry`,
 * exports them as an OTLP log record carrying the active span's trace and span
 * IDs. Never pass secrets, tokens or financial values.
 */
export const log = {
  debug: (message: string, detail?: unknown) => emit('debug', message, detail),
  info: (message: string, detail?: unknown) => emit('info', message, detail),
  warn: (message: string, detail?: unknown) => emit('warn', message, detail),
  error: (message: string, detail?: unknown) => emit('error', message, detail),
}

/**
 * Wrap a `Deno.serve` handler in a server span named `name`, continuing the
 * caller's `traceparent`. The span and any logs are flushed after the response
 * through `EdgeRuntime.waitUntil`. A thrown error is recorded on the span and
 * rethrown.
 */
export function withTelemetry(
  name: string,
  handler: (request: Request) => Response | Promise<Response>,
): (request: Request) => Promise<Response> {
  return async (request) => {
    const telemetry = setUp()
    if (!telemetry) return await handler(request)
    const parent = propagation.extract(context.active(), Object.fromEntries(request.headers))
    const span = trace.getTracer('nest').startSpan(name, {
      kind: SpanKind.SERVER,
      attributes: {
        'faas.name': name,
        'http.request.method': request.method,
        'url.path': new URL(request.url).pathname,
      },
    }, parent)
    try {
      const response = await context.with(
        trace.setSpan(parent, span),
        () => Promise.resolve(handler(request)),
      )
      span.setAttribute('http.response.status_code', response.status)
      if (response.status >= 500) span.setStatus({ code: SpanStatusCode.ERROR })
      return response
    } catch (error) {
      span.recordException(error as Error)
      span.setStatus({ code: SpanStatusCode.ERROR })
      throw error
    } finally {
      span.end()
      const flush = Promise.all([telemetry.tracer.forceFlush(), telemetry.logger.forceFlush()])
        .catch(() => {})
      if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(flush)
      else await flush
    }
  }
}
