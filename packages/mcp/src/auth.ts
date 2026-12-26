import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { CLIENT_HEADERS } from './context.ts'
import { tracedFetch } from './telemetry.ts'

/** A verified Supabase access token and a client that acts as its member. */
export interface VerifiedToken {
  userId: string
  /** The anon-key client carrying the member's token, so row-level security applies. */
  supabase: SupabaseClient
}

export interface AuthConfig {
  supabaseUrl: string
  anonKey: string
  /** Other URLs that serve the same project, whose issuer is trusted too. */
  alternateUrls?: string[]
}

/** The issuer Supabase Auth stamps on tokens when it serves the project at `url`. */
export function issuer(url: string): string {
  return `${url.replace(/\/$/, '')}/auth/v1`
}

/** The bearer token of an `Authorization` header, if it carries one. */
export function bearerToken(header: string | null): string | null {
  const match = /^Bearer +(\S+)$/i.exec(header ?? '')
  return match?.[1] ?? null
}

/**
 * Verifies `token` as an access token issued by this project's Supabase Auth
 * (signature against the project's JWKS, expiry, and issuer) and returns a
 * per-request client acting as its member with the anon key. Returns `null`
 * for any token that does not verify.
 */
export async function verifyToken(
  config: AuthConfig,
  token: string,
): Promise<VerifiedToken | null> {
  const supabase = createClient(config.supabaseUrl, config.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      headers: { ...CLIENT_HEADERS, Authorization: `Bearer ${token}` },
      fetch: tracedFetch,
    },
  })
  try {
    const { data, error } = await supabase.auth.getClaims(token)
    const claims = data?.claims
    if (error || !claims?.sub || claims.role !== 'authenticated') return null
    const issuers = [config.supabaseUrl, ...(config.alternateUrls ?? [])].map(issuer)
    if (!issuers.includes(claims.iss)) return null
    return { userId: claims.sub, supabase }
  } catch {
    return null
  }
}
