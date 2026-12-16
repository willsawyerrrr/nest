import {
  context,
  logs,
  propagation,
  SeverityNumber,
  SpanKind,
  SpanStatusCode,
  trace,
  type Attributes,
} from '@opentelemetry/api'
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks'
import { W3CTraceContextPropagator } from '@opentelemetry/core'
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-proto'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto'
import { resourceFromAttributes } from '@opentelemetry/resources'
import { BatchLogRecordProcessor, LoggerProvider } from '@opentelemetry/sdk-logs'
import { BatchSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace'

type Handler = (request: Request) => Promise<Response>
type Level = 'warn' | 'error'

const SEVERITY: Record<Level, SeverityNumber> = {
  warn: SeverityNumber.WARN,
  error: SeverityNumber.ERROR,
}

const tracer = () => trace.getTracer('nest-mcp')

/**
 * Resource attributes identifying this process. On Vercel, `cloud.platform` is
 * `aws_lambda`, the platform Vercel Functions run on, so Grafana Application
 * Observability recognises the service as serverless.
 */
export const resourceAttributes = (env: NodeJS.ProcessEnv): Attributes => ({
  'service.namespace': 'nest',
  'service.name': 'mcp-server',
  'deployment.environment': env.VERCEL_ENV ?? 'development',
  'deployment.environment.name': env.VERCEL_ENV ?? 'development',
  ...(env.VERCEL_GIT_COMMIT_SHA ? { 'service.version': env.VERCEL_GIT_COMMIT_SHA } : {}),
  ...(env.VERCEL ? { 'cloud.platform': 'aws_lambda' } : {}),
})

/**
 * Sets up OpenTelemetry logs and traces exported over OTLP/HTTP protobuf to
 * `OTEL_EXPORTER_OTLP_ENDPOINT` (with `OTEL_EXPORTER_OTLP_HEADERS`, which the
 * exporters read themselves), and returns a function that flushes both.
 * Returns `null`, registering nothing, when the endpoint is unset.
 */
export function setUpTelemetry(env: NodeJS.ProcessEnv): (() => Promise<void>) | null {
  if (!env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim()) return null
  const resource = resourceFromAttributes(resourceAttributes(env))
  context.setGlobalContextManager(new AsyncLocalStorageContextManager())
  propagation.setGlobalPropagator(new W3CTraceContextPropagator())
  const tracerProvider = new TracerProvider({
    resource,
    spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter() })],
  })
  const loggerProvider = new LoggerProvider({
    resource,
    processors: [new BatchLogRecordProcessor({ exporter: new OTLPLogExporter() })],
  })
  trace.setGlobalTracerProvider(tracerProvider)
  logs.setGlobalLoggerProvider(loggerProvider)
  return async () => {
    await Promise.all([tracerProvider.forceFlush(), loggerProvider.forceFlush()]).catch(() => {})
  }
}

function emit(level: Level, message: string, attributes?: Attributes): void {
  console[level](message, ...(attributes ? [attributes] : []))
  logs.getLogger('nest-mcp').emit({
    severityNumber: SEVERITY[level],
    severityText: level.toUpperCase(),
    body: message,
    ...(attributes ? { attributes } : {}),
  })
}

/**
 * Writes to stderr (stdout carries the stdio transport) and exports an OTLP log record carrying the active
 * span's trace and span IDs. Never pass tokens or household data.
 */
export const log = {
  warn: (message: string, attributes?: Attributes) => emit('warn', message, attributes),
  error: (message: string, attributes?: Attributes) => emit('error', message, attributes),
}

/**
 * Exports, without writing to the console, one `request completed` record for a
 * request: method, path (the route; every reachable path is fixed), status and
 * duration, never the query, headers or body.
 */
function logRequest(method: string, path: string, status: number, durationMs: number): void {
  const [severityNumber, severityText] =
    status >= 500
      ? [SeverityNumber.ERROR, 'ERROR']
      : status >= 400
        ? [SeverityNumber.WARN, 'WARN']
        : [SeverityNumber.INFO, 'INFO']
  logs.getLogger('nest-mcp').emit({
    severityNumber,
    severityText,
    body: 'request completed',
    attributes: {
      'http.request.method': method,
      'http.route': path,
      'http.response.status_code': status,
      duration_ms: Math.round(durationMs),
    },
  })
}

/** The JSON-RPC method and tool a request calls, read from a copy of its body. */
async function rpcAttributes(request: Request): Promise<Attributes> {
  if (request.method !== 'POST') return {}
  try {
    const body = (await request.clone().json()) as { method?: unknown; params?: { name?: unknown } }
    return {
      ...(typeof body.method === 'string' ? { 'rpc.method': body.method } : {}),
      ...(typeof body.params?.name === 'string' ? { 'mcp.tool.name': body.params.name } : {}),
    }
  } catch {
    return {}
  }
}

/**
 * Wraps `handler` in a server span per request, continuing an incoming
 * `traceparent`, logs one `request completed` record per request, and hands the
 * flush of that request's spans and logs to `waitUntil` once the response is
 * ready. A thrown error is recorded, logged and rethrown.
 */
export function instrument(
  handler: Handler,
  flush: () => Promise<void>,
  waitUntil: (promise: Promise<unknown>) => void,
): Handler {
  return async (request) => {
    const start = performance.now()
    const { pathname } = new URL(request.url)
    const parent = propagation.extract(context.active(), Object.fromEntries(request.headers))
    const span = tracer().startSpan(
      `${request.method} ${pathname}`,
      {
        kind: SpanKind.SERVER,
        attributes: {
          'http.request.method': request.method,
          'url.path': pathname,
          ...(await rpcAttributes(request)),
        },
      },
      parent,
    )
    const active = trace.setSpan(parent, span)
    let status = 500
    try {
      const response = await context.with(active, () => handler(request))
      status = response.status
      span.setAttribute('http.response.status_code', response.status)
      if (response.status >= 500) span.setStatus({ code: SpanStatusCode.ERROR })
      return response
    } catch (error) {
      span.recordException(error as Error)
      span.setStatus({ code: SpanStatusCode.ERROR })
      context.with(active, () =>
        log.error('Request failed', {
          'exception.message': error instanceof Error ? error.message : String(error),
        }),
      )
      throw error
    } finally {
      context.with(active, () =>
        logRequest(request.method, pathname, status, performance.now() - start),
      )
      span.end()
      waitUntil(flush())
    }
  }
}

/** Supabase prefixes whose paths are fixed: table, RPC, auth endpoint and function names. */
const FIXED_PREFIXES = ['/rest/v1/', '/auth/v1/', '/functions/v1/']

/** Storage action segments that precede an object's bucket. */
const STORAGE_ACTIONS = new Set([
  'sign',
  'public',
  'authenticated',
  'info',
  'list',
  'upload',
  'move',
  'copy',
])

/**
 * The route template of a Supabase request path: fixed paths as they are, a
 * Storage object path up to its bucket with the object path as `{path}`
 * (object paths hold household and record IDs), and `null` for any other path,
 * which may hold IDs.
 */
export function routeTemplate(pathname: string): string | null {
  if (FIXED_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return pathname
  const storage = '/storage/v1/object'
  if (pathname !== storage && !pathname.startsWith(`${storage}/`)) return null
  const segments = pathname
    .slice(storage.length + 1)
    .split('/')
    .filter(Boolean)
  const kept: string[] = []
  while (segments.length > 0 && STORAGE_ACTIONS.has(segments[0]!)) kept.push(segments.shift()!)
  if (segments.length > 0) kept.push(segments.shift()!)
  if (segments.length > 0) kept.push('{path}')
  return [storage, ...kept].join('/')
}

/**
 * `fetch` that records a client span and sends its `traceparent`, so the
 * Supabase API and edge function spans join the request's trace. The span is
 * named `<METHOD> <route template>` (see `routeTemplate`), else `<METHOD> <host>`,
 * never the raw path or query string, so span metrics get one series per
 * route; its `peer.service` (the host) names the dependency on Grafana's
 * service map. Without a registered tracer and propagator it is plain `fetch`.
 */
export const tracedFetch: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
  const template = routeTemplate(url.pathname)
  const span = tracer().startSpan(`${method} ${template ?? url.hostname}`, {
    kind: SpanKind.CLIENT,
    attributes: {
      'http.request.method': method,
      'server.address': url.hostname,
      'peer.service': url.hostname,
      ...(template ? { 'url.template': template } : {}),
    },
  })
  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  )
  propagation.inject(trace.setSpan(context.active(), span), headers, {
    set: (carrier, key, value) => carrier.set(key, value),
  })
  try {
    const response = await fetch(input, { ...init, headers })
    span.setAttribute('http.response.status_code', response.status)
    if (response.status >= 500) span.setStatus({ code: SpanStatusCode.ERROR })
    return response
  } catch (error) {
    span.recordException(error as Error)
    span.setStatus({ code: SpanStatusCode.ERROR })
    throw error
  } finally {
    span.end()
  }
}
