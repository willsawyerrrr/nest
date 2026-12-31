/** Where a member started connecting from, which decides where openfeed sends them back to. */
export type OpenfeedPlatform = 'web' | 'native'

/**
 * The page openfeed returns the member to. The client names its platform, never
 * a URL, so openfeed only ever sends a member back to Nest. The native page
 * hands the result to the app.
 */
export function openfeedReturnUrl(appUrl: string, platform: OpenfeedPlatform): string {
  const path = platform === 'native' ? '/openfeed/return' : '/settings/connections'
  return `${appUrl.replace(/\/+$/, '')}${path}`
}
