import { context, logs, propagation, SeverityNumber, trace } from '@opentelemetry/api'
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks'
import { W3CTraceContextPropagator } from '@opentelemetry/core'
import {
  InMemoryLogRecordExporter,
  LoggerProvider,
  SimpleLogRecordProcessor,
} from '@opentelemetry/sdk-logs'
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  instrument,
  resourceAttributes,
  routeTemplate,
  setUpTelemetry,
  tracedFetch,
} from './telemetry.ts'

const exporter = new InMemorySpanExporter()
const logExporter = new InMemoryLogRecordExporter()

beforeAll(() => {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable())
  propagation.setGlobalPropagator(new W3CTraceContextPropagator())
  logs.setGlobalLoggerProvider(
    new LoggerProvider({ processors: [new SimpleLogRecordProcessor({ exporter: logExporter })] }),
  )
  trace.setGlobalTracerProvider(
    new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] }),
  )
})

afterAll(() => {
  logs.disable()
  trace.disable()
  propagation.disable()
  context.disable()
})

beforeEach(() => {
  exporter.reset()
  logExporter.reset()
})

const TRACE_ID = '0af7651916cd43dd8448eb211c80319c'

describe('setUpTelemetry', () => {
  it('registers nothing without an endpoint', () => {
    expect(setUpTelemetry({})).toBeNull()
  })
})

describe('resourceAttributes', () => {
  it('identifies Vercel as serverless', () => {
    expect(resourceAttributes({ VERCEL: '1', VERCEL_ENV: 'production' })).toMatchObject({
      'deployment.environment.name': 'production',
      'cloud.platform': 'aws_lambda',
    })
  })

  it('claims no platform off Vercel', () => {
    expect(resourceAttributes({})).not.toHaveProperty('cloud.platform')
  })
})

describe('routeTemplate', () => {
  it('keeps fixed PostgREST, RPC, auth and function paths', () => {
    expect(routeTemplate('/rest/v1/members')).toBe('/rest/v1/members')
    expect(routeTemplate('/rest/v1/rpc/split_gift_purchase')).toBe(
      '/rest/v1/rpc/split_gift_purchase',
    )
    expect(routeTemplate('/auth/v1/.well-known/jwks.json')).toBe('/auth/v1/.well-known/jwks.json')
    expect(routeTemplate('/functions/v1/trade-extract')).toBe('/functions/v1/trade-extract')
  })

  it('keeps a Storage object path only up to its bucket', () => {
    expect(routeTemplate('/storage/v1/object/receipts/h1/d1/u1-receipt.pdf')).toBe(
      '/storage/v1/object/receipts/{path}',
    )
    expect(routeTemplate('/storage/v1/object/sign/payslips/h1/p1.pdf')).toBe(
      '/storage/v1/object/sign/payslips/{path}',
    )
    expect(routeTemplate('/storage/v1/object/receipts')).toBe('/storage/v1/object/receipts')
    expect(routeTemplate('/storage/v1/object')).toBe('/storage/v1/object')
  })

  it('has no template for any other path', () => {
    expect(routeTemplate('/storage/v1/bucket/receipts')).toBeNull()
    expect(routeTemplate('/v1/projects/abc')).toBeNull()
  })
})

describe('tracedFetch', () => {
  it('names a span by method and host when the path has no template', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'))
    await tracedFetch('https://db.example/v1/things/42?x=1', { method: 'DELETE' })
    fetchMock.mockRestore()

    const span = exporter.getFinishedSpans().find((s) => s.name === 'DELETE db.example')!
    expect(span.attributes['server.address']).toBe('db.example')
    expect(span.attributes).not.toHaveProperty('url.template')
  })

  it('keeps Storage object paths out of the span name', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'))
    await tracedFetch('https://db.example/storage/v1/object/receipts/h1/d1/u1.pdf', {
      method: 'POST',
    })
    fetchMock.mockRestore()

    expect(exporter.getFinishedSpans().map((s) => s.name)).toContain(
      'POST /storage/v1/object/receipts/{path}',
    )
  })
})

describe('instrument', () => {
  it('continues the caller trace and sends it on outgoing fetches', async () => {
    const sent: (string | null)[] = []
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      sent.push(new Headers(init?.headers).get('traceparent'))
      return new Response('{}')
    })
    const flushed = vi.fn()
    const handler = instrument(
      async () => {
        await tracedFetch('https://db.example/rest/v1/members?id=eq.1', { method: 'GET' })
        return new Response('ok', { status: 200 })
      },
      async () => flushed(),
      (promise) => void promise,
    )
    const response = await handler(
      new Request('https://mcp.example/mcp', {
        method: 'POST',
        headers: { traceparent: `00-${TRACE_ID}-b7ad6b7169203331-01` },
        body: JSON.stringify({ method: 'tools/call', params: { name: 'list_members' } }),
      }),
    )
    fetchMock.mockRestore()

    expect(response.status).toBe(200)
    expect(flushed).toHaveBeenCalledOnce()
    const spans = exporter.getFinishedSpans()
    const server = spans.find((span) => span.name === 'POST /mcp')!
    const client = spans.find((span) => span.name === 'GET /rest/v1/members')!
    expect(server.spanContext().traceId).toBe(TRACE_ID)
    expect(server.attributes['mcp.tool.name']).toBe('list_members')
    expect(client.spanContext().traceId).toBe(TRACE_ID)
    expect(client.attributes['url.template']).toBe('/rest/v1/members')
    expect(client.attributes).not.toHaveProperty('url.path')
    expect(client.attributes['peer.service']).toBe('db.example')
    expect(sent[0]).toBe(`00-${TRACE_ID}-${client.spanContext().spanId}-01`)
  })

  it('logs each request in its span without the query string', async () => {
    const handler = instrument(
      async () => new Response('missing', { status: 404 }),
      async () => {},
      (promise) => void promise,
    )
    await handler(new Request('https://mcp.example/mcp?token=secret'))

    const [record] = logExporter.getFinishedLogRecords()
    const [server] = exporter.getFinishedSpans()
    expect(record!.body).toBe('request completed')
    expect(record!.severityNumber).toBe(SeverityNumber.WARN)
    expect(record!.attributes).toMatchObject({
      'http.request.method': 'GET',
      'http.route': '/mcp',
      'http.response.status_code': 404,
    })
    expect(record!.attributes['duration_ms']).toBeTypeOf('number')
    expect(JSON.stringify(record!.attributes)).not.toContain('secret')
    expect(record!.spanContext?.spanId).toBe(server!.spanContext().spanId)
  })

  it('logs a thrown error as a failed request', async () => {
    const handler = instrument(
      async () => {
        throw new Error('boom')
      },
      async () => {},
      (promise) => void promise,
    )
    await expect(handler(new Request('https://mcp.example/mcp'))).rejects.toThrow('boom')

    const record = logExporter.getFinishedLogRecords().find((r) => r.body === 'request completed')
    expect(record!.severityNumber).toBe(SeverityNumber.ERROR)
    expect(record!.attributes['http.response.status_code']).toBe(500)
  })
})
