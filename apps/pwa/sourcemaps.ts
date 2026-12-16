import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import faroUploader from '@grafana/faro-rollup-plugin'
import type { PluginOption } from 'vite'

/** Faro's source map API for the Grafana Cloud stack's region (`au-southeast-1`). */
const FARO_SOURCEMAP_ENDPOINT = 'https://faro-api-prod-au-southeast-1.grafana.net/faro/api/v1'
/** The Grafana Cloud stack's ID. */
const GRAFANA_STACK_ID = '1964423'

/** Delete every `.map` file under `dir`, recursively. */
export function removeSourcemaps(dir: string): void {
  for (const entry of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    if (entry.endsWith('.map')) rmSync(join(dir, entry))
  }
}

/**
 * Build settings that upload the PWA's source maps to Faro, so Frontend
 * Observability symbolicates its stack traces. Active only on a production
 * build (`VERCEL_ENV=production`) with `GRAFANA_SOURCEMAP_TOKEN` and
 * `FARO_APP_ID` set; otherwise it emits no maps and adds no plugins.
 *
 * When active, Vite emits hidden maps (no `sourceMappingURL` comment), the Faro
 * plugin prefixes every chunk with a bundle ID global that the Web SDK reports
 * as `app.bundleId` and uploads the maps under that ID, and a final step
 * deletes any map left in the output so none is ever served. Upload failures
 * are logged by the plugin and never fail the build.
 */
export function faroSourcemaps(
  env: NodeJS.ProcessEnv,
  appName: string,
  gitHash: string,
): { sourcemap: 'hidden' | false; plugins: PluginOption[] } {
  const { VERCEL_ENV, GRAFANA_SOURCEMAP_TOKEN, FARO_APP_ID } = env
  if (VERCEL_ENV !== 'production' || !GRAFANA_SOURCEMAP_TOKEN || !FARO_APP_ID) {
    return { sourcemap: false, plugins: [] }
  }
  let outDir = 'dist'
  return {
    sourcemap: 'hidden',
    plugins: [
      faroUploader({
        appName,
        endpoint: FARO_SOURCEMAP_ENDPOINT,
        apiKey: GRAFANA_SOURCEMAP_TOKEN,
        appId: FARO_APP_ID,
        stackId: GRAFANA_STACK_ID,
        gitHash,
        gzipContents: true,
        verbose: true,
      }),
      {
        name: 'nest:remove-sourcemaps',
        apply: 'build',
        configResolved(config) {
          outDir = config.build.outDir
        },
        closeBundle: {
          sequential: true,
          order: 'post',
          handler() {
            removeSourcemaps(outDir)
          },
        },
      },
    ],
  }
}
