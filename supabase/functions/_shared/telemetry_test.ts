import { assertEquals } from '@std/assert'
import { SeverityNumber } from '@opentelemetry/api'
import { ExportResultCode } from '@opentelemetry/core'
import {
  BatchLogRecordProcessor,
  InMemoryLogRecordExporter,
  LoggerProvider,
  type LogRecordExporter,
} from '@opentelemetry/sdk-logs'
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace'
import {
  createProviders,
  log,
  parseHeaders,
  requestCompleted,
  SerialFlushLogRecordProcessor,
  withTelemetry,
} from './telemetry.ts'

Deno.test('parseHeaders reads comma-separated, percent-encoded pairs', () => {
  assertEquals(parseHeaders('Authorization=Basic%20abc=,X-Scope = tenant '), {
    Authorization: 'Basic abc=',
    'X-Scope': 'tenant',
  })
})

Deno.test('parseHeaders skips empty and malformed pairs', () => {
  assertEquals(parseHeaders(''), {})
  assertEquals(parseHeaders('novalue,=x'), {})
})

function captureWarnings(): { warnings: string[]; restore: () => void } {
  const warnings: string[] = []
  const original = console.warn
  console.warn = (...args: unknown[]) => warnings.push(args.join(' '))
  return { warnings, restore: () => (console.warn = original) }
}

Deno.test('withTelemetry exports the span and its log records through its own providers', async () => {
  const spans = new InMemorySpanExporter()
  const logs = new InMemoryLogRecordExporter()
  const providers = createProviders({ spans, logs }, 'test')
  const handler = withTelemetry('probe', () => {
    log.info('handled')
    return new Response(null, { status: 204 })
  }, () => providers)

  assertEquals((await handler(new Request('http://localhost/probe'))).status, 204)

  const [span] = spans.getFinishedSpans()
  assertEquals(span.name, 'probe')
  assertEquals(span.attributes['http.response.status_code'], 204)
  const [handled, completed] = logs.getFinishedLogRecords()
  assertEquals(handled.body, 'handled')
  assertEquals(handled.spanContext?.traceId, span.spanContext().traceId)
  assertEquals(completed.body, 'request completed')
  assertEquals(completed.spanContext?.spanId, span.spanContext().spanId)
  assertEquals(completed.attributes['http.route'], '/probe')
  assertEquals(completed.attributes['http.response.status_code'], 204)
})

Deno.test('withTelemetry warns when an export fails and still responds', async () => {
  const failure = { code: ExportResultCode.FAILED, error: new Error('Unauthorized') }
  const spans = new InMemorySpanExporter()
  spans.export = (_spans, done) => done(failure)
  const logs = new InMemoryLogRecordExporter()
  logs.export = (_records, done) => done(failure)
  const providers = createProviders({ spans, logs }, 'test')
  const handler = withTelemetry('probe', () => {
    log.info('handled')
    return new Response('ok')
  }, () => providers)
  const { warnings, restore } = captureWarnings()
  try {
    assertEquals(await (await handler(new Request('http://localhost/probe'))).text(), 'ok')
  } finally {
    restore()
  }
  assertEquals(warnings, [
    'Telemetry export failed: Unauthorized',
    'Telemetry flush failed: Unauthorized',
  ])
})

Deno.test('SerialFlushLogRecordProcessor exports records emitted during an in-flight flush', async () => {
  const exported: string[] = []
  let release = () => {}
  const exporter: LogRecordExporter = {
    export(records, done) {
      exported.push(...records.map((record) => String(record.body)))
      if (exported.length === 1) release = () => done({ code: ExportResultCode.SUCCESS })
      else done({ code: ExportResultCode.SUCCESS })
    },
    forceFlush: () => Promise.resolve(),
    shutdown: () => Promise.resolve(),
  }
  const provider = new LoggerProvider({
    processors: [new SerialFlushLogRecordProcessor(new BatchLogRecordProcessor({ exporter }))],
  })
  const logger = provider.getLogger('test')

  logger.emit({ body: 'first' })
  const first = provider.forceFlush()
  logger.emit({ body: 'second' })
  const second = provider.forceFlush()
  await new Promise((resolve) => setTimeout(resolve, 0))
  release()
  await Promise.all([first, second])
  assertEquals(exported, ['first', 'second'])
  await provider.shutdown()
})

Deno.test('requestCompleted grades severity by status and rounds the duration', () => {
  assertEquals(requestCompleted('POST', '/changelog', 200, 12.6), {
    severityNumber: SeverityNumber.INFO,
    severityText: 'INFO',
    body: 'request completed',
    attributes: {
      'http.request.method': 'POST',
      'http.route': '/changelog',
      'http.response.status_code': 200,
      duration_ms: 13,
    },
  })
  assertEquals(requestCompleted('GET', '/x', 404, 1).severityText, 'WARN')
  assertEquals(requestCompleted('GET', '/x', 503, 1).severityText, 'ERROR')
  const thrown = requestCompleted('GET', '/x', undefined, 1)
  assertEquals(thrown.severityText, 'ERROR')
  assertEquals('http.response.status_code' in thrown.attributes!, false)
})
