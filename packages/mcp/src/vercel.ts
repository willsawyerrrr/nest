import { waitUntil } from '@vercel/functions'
import { createHandler } from './http.ts'
import { instrument, setUpTelemetry } from './telemetry.ts'

function required(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`${name} is not set.`)
  return value
}

const alternateUrl = process.env.SUPABASE_ALTERNATE_URL?.trim()

const handler = createHandler({
  supabaseUrl: required('SUPABASE_URL'),
  anonKey: required('SUPABASE_ANON_KEY'),
  alternateUrls: alternateUrl ? [alternateUrl] : [],
  origin: process.env.MCP_ORIGIN?.trim() || 'https://mcp.nest.willsawyerrrr.dev',
})

const flush = setUpTelemetry(process.env)

export default { fetch: flush ? instrument(handler, flush, waitUntil) : handler }
