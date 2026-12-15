/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL: string
  readonly VITE_SUPABASE_ANON_KEY: string
  readonly VITE_COMMIT_SHA: string
  readonly VITE_DEPLOYMENT_ENVIRONMENT: string
  readonly VITE_FARO_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
