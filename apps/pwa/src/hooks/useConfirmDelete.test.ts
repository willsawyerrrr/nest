import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useConfirmDelete } from './useConfirmDelete'

type ModalProps = {
  onConfirm: () => void
  onCancel: () => void
  deleting: boolean
  error: string | null
}

describe('useConfirmDelete', () => {
  it('runs the queued delete on confirmation and clears it', async () => {
    const { result } = renderHook(() => useConfirmDelete())

    // With nothing queued, confirming is a no-op.
    act(() => {
      ;(result.current.modal.props as ModalProps).onConfirm()
    })

    const onConfirm = vi.fn().mockResolvedValue(undefined)
    act(() => {
      result.current.confirm({ title: 'Delete goal?', itemLabel: 'Goal', onConfirm })
    })
    expect((result.current.modal.props as ModalProps).deleting).toBe(false)

    act(() => {
      ;(result.current.modal.props as ModalProps).onConfirm()
    })
    await waitFor(() => expect(onConfirm).toHaveBeenCalledOnce())

    act(() => {
      ;(result.current.modal.props as ModalProps).onCancel()
    })
  })
  it('keeps the dialog open with a message when the delete fails', async () => {
    const { result } = renderHook(() => useConfirmDelete())
    const onConfirm = vi.fn().mockRejectedValue(new Error('boom'))

    act(() => {
      result.current.confirm({ title: 'Delete goal?', itemLabel: 'Goal', onConfirm })
    })
    act(() => {
      ;(result.current.modal.props as ModalProps).onConfirm()
    })
    await waitFor(() =>
      expect((result.current.modal.props as ModalProps).error).toBe(
        'Could not delete this. Please try again.',
      ),
    )

    act(() => {
      result.current.confirm({
        title: 'Delete goal?',
        itemLabel: 'Goal',
        onConfirm,
        errorMessage: () => 'Not this one.',
      })
    })
    expect((result.current.modal.props as ModalProps).error).toBeNull()
    act(() => {
      ;(result.current.modal.props as ModalProps).onConfirm()
    })
    await waitFor(() =>
      expect((result.current.modal.props as ModalProps).error).toBe('Not this one.'),
    )
  })
})
