import { createClient } from '@supabase/supabase-js'
import type { Database } from './database.types'
import { isNativeShell } from './nativeShell'

const url = import.meta.env.VITE_SUPABASE_URL
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

if (!url || !anonKey) {
  throw new Error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY. See .env.example.')
}

// Fixed because the default key derives from the URL's hostname, which would tie
// saved sessions to whichever domain serves the project.
const storageKey = 'sb-dgfeittjtxjtgbretdkj-auth-token'

// Inside the native iOS shell the native app owns the one Supabase session and
// its refresh — a Siri intent must refresh a token with the web view unloaded,
// and two clients rotating the same refresh token evict each other. So the shell
// client neither persists nor refreshes; it runs on whatever session the native
// layer injects (see `lib/nativeAuthBridge.ts`). A browser is unaffected.
export const supabase = createClient<Database>(url, anonKey, {
  auth: isNativeShell()
    ? { storageKey, persistSession: false, autoRefreshToken: false }
    : { storageKey },
  // Tells the database this client reads the Temporary group on `budget_line` and Maybuy goals.
  global: { headers: { 'X-Client-Info': 'nest-pwa temporary-lines maybuy-goals' } },
})
