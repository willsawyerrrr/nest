/** Opens the Up app itself: Up documents no link to one saver. */
export const UP_APP_URL = 'up://'

/** Whether the browser runs on a phone or tablet, where the Up app can be installed. */
export function canHaveUpApp(): boolean {
  const { userAgent, maxTouchPoints } = navigator
  return (
    /Android|iPad|iPhone|iPod/.test(userAgent) ||
    (/Macintosh/.test(userAgent) && maxTouchPoints > 1)
  )
}
