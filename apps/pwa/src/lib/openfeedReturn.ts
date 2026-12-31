/** The parameters openfeed adds to the page it returns a member to. */
const RETURN_PARAMS = [
  'code',
  'state',
  'iss',
  'error',
  'error_description',
  'grantId',
  'consented',
  'reason',
]

/** The custom scheme the native apps wait on for openfeed's answer. */
const NATIVE_RETURN = 'dev.willsawyerrrr.nest:/openfeed/return'

/**
 * Takes the parameters openfeed returned the member with off the address bar, so a
 * reload or a shared link never replays them. Null when the page was opened any
 * other way.
 */
export function takeOpenfeedReturn(): Record<string, string> | null {
  const params = new URLSearchParams(window.location.search)
  if (
    !params.has('consented') &&
    !(params.has('state') && (params.has('code') || params.has('error')))
  ) {
    return null
  }
  const returned: Record<string, string> = {}
  for (const name of RETURN_PARAMS) {
    const value = params.get(name)
    if (value !== null) {
      returned[name] = value
      params.delete(name)
    }
  }
  const search = params.toString()
  window.history.replaceState(
    window.history.state,
    '',
    window.location.pathname + (search && `?${search}`) + window.location.hash,
  )
  return returned
}

/** The URL that hands `search`, openfeed's answer, to the native app. */
export function nativeReturnUrl(search: string): string {
  return NATIVE_RETURN + search
}
