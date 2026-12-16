/**
 * OpenTelemetry logs and traces for edge functions, exported over OTLP/HTTP to
 * `OTEL_EXPORTER_OTLP_ENDPOINT` with `OTEL_EXPORTER_OTLP_HEADERS`. Hosted
 * Supabase offers no way to configure Deno's built-in exporter, so the SDK is
 * set up here. With the endpoint unset, every export is a no-op and `log` only
 * writes to the console, which Supabase's own function logs keep either way.
 */

import {
  type Attributes,
  type Context,
  context,
  type LogRecord,
  propagation,
  SeverityNumber,
  SpanKind,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api'
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks'
import { setGlobalErrorHandler, W3CTraceContextPropagator } from '@opentelemetry/core'
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-proto'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto'
import { resourceFromAttributes } from '@opentelemetry/resources'
import {
  BatchLogRecordProcessor,
  LoggerProvider,
  type LogRecordExporter,
  type LogRecordProcessor,
  type ReadWriteLogRecord,
} from '@opentelemetry/sdk-logs'
import { BatchSpanProcessor, type SpanExporter, TracerProvider } from '@opentelemetry/sdk-trace'

declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void } | undefined

type Level = 'debug' | 'info' | 'warn' | 'error'

const SEVERITY: Record<Level, SeverityNumber> = {
  debug: SeverityNumber.DEBUG,
  info: SeverityNumber.INFO,
  warn: SeverityNumber.WARN,
  error: SeverityNumber.ERROR,
}

export interface Providers {
  tracer: TracerProvider
  logger: LoggerProvider
}

/** The providers built from the environment; `null` when no endpoint is configured. */
let configured: Providers | null | undefined
/** The providers of the request being served, which `log` exports through. */
let active: Providers | null = null
let globalsRegistered = false

/**
 * Register the context manager, propagator and export error handler globally,
 * once per isolate, warning when another context manager already holds the
 * slot. Export failures surface as one `console.warn` with the error message.
 */
function registerGlobals(): void {
  if (globalsRegistered) return
  globalsRegistered = true
  if (!context.setGlobalContextManager(new AsyncLocalStorageContextManager())) {
    console.warn(
      'Telemetry: a context manager is already registered; log records may lack trace IDs',
    )
  }
  propagation.setGlobalPropagator(new W3CTraceContextPropagator())
  setGlobalErrorHandler((error) => console.warn('Telemetry export failed:', errorMessage(error)))
}

/**
 * Build the trace and log providers exporting to `spans` and `logs`. Spans come
 * from these providers directly, never the global tracer provider, so a
 * provider the runtime registered first cannot divert them.
 */
export function createProviders(
  exporters: { spans: SpanExporter; logs: LogRecordExporter },
  environment: string,
): Providers {
  registerGlobals()
  const resource = resourceFromAttributes({
    'service.namespace': 'nest',
    'service.name': 'edge-functions',
    'deployment.environment': environment,
  })
  return {
    tracer: new TracerProvider({
      resource,
      spanProcessors: [new BatchSpanProcessor({ exporter: exporters.spans })],
    }),
    logger: new LoggerProvider({
      resource,
      processors: [
        new SerialFlushLogRecordProcessor(
          new BatchLogRecordProcessor({ exporter: exporters.logs }),
        ),
      ],
    }),
  }
}

/**
 * The providers configured by `OTEL_EXPORTER_OTLP_ENDPOINT` and
 * `OTEL_EXPORTER_OTLP_HEADERS`, built on first use and reporting the endpoint's
 * host once. `null`, with a warning on the hosted project, when the endpoint is
 * unset or not a URL.
 */
function fromEnv(): Providers | null {
  if (configured !== undefined) return configured
  const hosted = Deno.env.get('SUPABASE_URL')?.endsWith('.supabase.co') ?? false
  const endpoint = Deno.env.get('OTEL_EXPORTER_OTLP_ENDPOINT')
  if (!endpoint) {
    if (hosted) console.warn('Telemetry disabled: OTEL_EXPORTER_OTLP_ENDPOINT is unset')
    return (configured = null)
  }
  const base = endpoint.replace(/\/$/, '')
  if (!URL.canParse(base)) {
    console.warn('Telemetry disabled: OTEL_EXPORTER_OTLP_ENDPOINT is not a URL')
    return (configured = null)
  }
  console.info(`Telemetry exporting to ${new URL(base).host}`)
  const headers = parseHeaders(Deno.env.get('OTEL_EXPORTER_OTLP_HEADERS') ?? '')
  return (configured = createProviders({
    spans: new OTLPTraceExporter({ url: `${base}/v1/traces`, headers }),
    logs: new OTLPLogExporter({ url: `${base}/v1/logs`, headers }),
  }, hosted ? 'production' : 'development'))
}

/**
 * Wraps a log record processor so flushes run one after another.
 * `BatchLogRecordProcessor` returns at once from a `forceFlush` called while
 * another is in flight, leaving records emitted since that flush began
 * unexported until a timer the frozen isolate never fires.
 */
export class SerialFlushLogRecordProcessor implements LogRecordProcessor {
  private flushed: Promise<void> = Promise.resolve()

  constructor(private readonly processor: LogRecordProcessor) {}

  onEmit(logRecord: ReadWriteLogRecord, context?: Context): void {
    this.processor.onEmit(logRecord, context)
  }

  /** Flushes the wrapped processor once every earlier flush has settled, exporting every record emitted before now. */
  forceFlush(): Promise<void> {
    const flush = this.flushed.then(() => this.processor.forceFlush())
    this.flushed = flush.catch(() => {})
    return flush
  }

  shutdown(): Promise<void> {
    return this.processor.shutdown()
  }
}

/**
 * The `request completed` log record for a request to `route`: `INFO`, `WARN`
 * for a 4xx `status`, `ERROR` for a 5xx one or none (a thrown error). It never
 * carries the query string, headers or body.
 */
export function requestCompleted(
  method: string,
  route: string,
  status: number | undefined,
  durationMs: number,
): LogRecord {
  const level: Level = status === undefined || status >= 500
    ? 'error'
    : status >= 400
    ? 'warn'
    : 'info'
  return {
    severityNumber: SEVERITY[level],
    severityText: level.toUpperCase(),
    body: 'request completed',
    attributes: {
      'http.request.method': method,
      'http.route': route,
      ...(status === undefined ? {} : { 'http.response.status_code': status }),
      duration_ms: Math.round(durationMs),
    },
  }
}

/** An error's message; the SDK's providers reject with an array of their processors' errors. */
function errorMessage(error: unknown): string {
  if (Array.isArray(error)) return error.map(errorMessage).join('; ')
  return error instanceof Error ? error.message : String(error)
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
  active?.logger.getLogger('nest').emit({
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
 * caller's `traceparent`, and export a `request completed` log record in that
 * span (see `requestCompleted`). The span and any logs are flushed after the response
 * through `EdgeRuntime.waitUntil`, or awaited outside the Edge Runtime; a failed
 * flush logs one `console.warn`. A thrown error is recorded on the span and
 * rethrown. `providers` defaults to those configured by the environment.
 */
export function withTelemetry(
  name: string,
  handler: (request: Request) => Response | Promise<Response>,
  providers: () => Providers | null = fromEnv,
): (request: Request) => Promise<Response> {
  return async (request) => {
    const telemetry = (active = providers())
    if (!telemetry) return await handler(request)
    const started = performance.now()
    const parent = propagation.extract(context.active(), Object.fromEntries(request.headers))
    const span = telemetry.tracer.getTracer('nest').startSpan(name, {
      kind: SpanKind.SERVER,
      attributes: {
        'faas.name': name,
        'http.request.method': request.method,
        'url.path': new URL(request.url).pathname,
      },
    }, parent)
    const spanContext = trace.setSpan(parent, span)
    let status: number | undefined
    try {
      const response = await context.with(spanContext, () => Promise.resolve(handler(request)))
      status = response.status
      span.setAttribute('http.response.status_code', status)
      if (status >= 500) span.setStatus({ code: SpanStatusCode.ERROR })
      return response
    } catch (error) {
      span.recordException(error as Error)
      span.setStatus({ code: SpanStatusCode.ERROR })
      throw error
    } finally {
      telemetry.logger.getLogger('nest').emit({
        ...requestCompleted(request.method, `/${name}`, status, performance.now() - started),
        context: spanContext,
      })
      span.end()
      const flush = Promise.all([telemetry.tracer.forceFlush(), telemetry.logger.forceFlush()])
        .catch((error) => console.warn('Telemetry flush failed:', errorMessage(error)))
      if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(flush)
      else await flush
    }
  }
}
