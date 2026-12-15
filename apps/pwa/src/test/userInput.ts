import type userEvent from '@testing-library/user-event'

type User = ReturnType<typeof userEvent.setup>

/**
 * Focuses `element` and pastes `text` into it: one input event for the whole
 * value, where `user.type` fires one per character. Every input event
 * re-renders the form, so on a large Mantine form keystroke-by-keystroke entry
 * is most of a test's CPU time; use `user.type` only where the test is about
 * the keystrokes themselves.
 */
export async function enter(user: User, element: HTMLElement, text: string) {
  await user.click(element)
  await user.paste(text)
}
