import { context, propagation, trace } from '@opentelemetry/api'
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks'
import { W3CTraceContextPropagator } from '@opentelemetry/core'
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { instrument, setUpTelemetry, tracedFetch } from './telemetry.ts'

const exporter = new InMemorySpanExporter()

beforeAll(() => {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable())
  propagation.setGlobalPropagator(new W3CTraceContextPropagator())
  trace.setGlobalTracerProvider(
    new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] }),
  )
})

afterAll(() => {
  trace.disable()
  propagation.disable()
  context.disable()
})

beforeEach(() => exporter.reset())

const TRACE_ID = '0af7651916cd43dd8448eb211c80319c'

describe('setUpTelemetry', () => {
  it('registers nothing without an endpoint', () => {
    expect(setUpTelemetry({})).toBeNull()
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
    expect(sent[0]).toBe(`00-${TRACE_ID}-${client.spanContext().spanId}-01`)
  })
})
