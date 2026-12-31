import { useEffect, useState } from 'react'
import { Anchor, Center, Stack, Text } from '@mantine/core'
import { nativeReturnUrl } from '../lib/openfeedReturn'

/**
 * Where openfeed returns a member who is connecting from a native app: hands its
 * answer to the app, whose sign-in sheet closes on it. The link covers a browser
 * that blocks the hand-over.
 */
export function OpenfeedReturnSection() {
  const [url] = useState(() => nativeReturnUrl(window.location.search))
  useEffect(() => {
    window.location.replace(url)
  }, [url])

  return (
    <Center h="100dvh" p="md">
      <Stack align="center" gap="xs">
        <Text>Returning to Nest…</Text>
        <Anchor href={url}>Open Nest</Anchor>
      </Stack>
    </Center>
  )
}
