import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { faroSourcemaps, removeSourcemaps } from './sourcemaps.ts'

const configured = {
  VERCEL_ENV: 'production',
  GRAFANA_SOURCEMAP_TOKEN: 'token',
  FARO_APP_ID: '1',
}

describe('faroSourcemaps', () => {
  it('uploads hidden maps on a configured production build', () => {
    const { sourcemap, plugins } = faroSourcemaps(configured, 'nest-pwa', '')
    expect(sourcemap).toBe('hidden')
    expect(plugins).toHaveLength(2)
  })

  it.each([
    ['a preview build', { VERCEL_ENV: 'preview' }],
    ['a local build', { VERCEL_ENV: undefined }],
    ['no token', { GRAFANA_SOURCEMAP_TOKEN: '' }],
    ['no app ID', { FARO_APP_ID: undefined }],
  ])('leaves the build unchanged for %s', (_, overrides) => {
    expect(faroSourcemaps({ ...configured, ...overrides }, 'nest-pwa', '')).toEqual({
      sourcemap: false,
      plugins: [],
    })
  })
})

describe('removeSourcemaps', () => {
  it('deletes every map in the tree and nothing else', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sourcemaps-'))
    mkdirSync(join(dir, 'assets'))
    for (const file of ['index.html', 'sw.js', 'sw.js.map', 'assets/a.js', 'assets/a.js.map']) {
      writeFileSync(join(dir, file), '')
    }
    removeSourcemaps(dir)
    expect(readdirSync(dir, { recursive: true }).sort()).toEqual([
      'assets',
      'assets/a.js',
      'index.html',
      'sw.js',
    ])
  })
})
