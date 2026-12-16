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
import { instrument, resourceAttributes, setUpTelemetry, tracedFetch } from './telemetry.ts'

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
    expect(client.attributes['url.path']).toBe('/rest/v1/members')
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
