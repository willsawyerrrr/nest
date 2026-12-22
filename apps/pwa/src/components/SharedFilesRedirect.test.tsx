import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { installNativeShareBridge, resetNativeShare } from '../lib/nativeShare'
import { SharedFilesRedirect } from './SharedFilesRedirect'

afterEach(() => {
  resetNativeShare()
  delete window.__NEST_NATIVE_SHELL__
  delete window.__nestShare
})

function Where() {
  const navigate = useNavigate()
  return (
    <>
      <div data-testid="where">{useLocation().pathname}</div>
      <button onClick={() => navigate('/summary')}>Leave</button>
    </>
  )
}

function renderAt(path: string) {
  window.__NEST_NATIVE_SHELL__ = true
  installNativeShareBridge()
  render(
    <MemoryRouter initialEntries={[path]}>
      <SharedFilesRedirect />
      <Where />
    </MemoryRouter>,
  )
}

function share(id = 'a') {
  window.__nestShare!.begin(id, `${id}.pdf`, 'application/pdf')
  window.__nestShare!.finish(id)
}

describe('SharedFilesRedirect', () => {
  it('opens the deductions screen when a file is shared in', () => {
    renderAt('/summary')
    expect(screen.getByTestId('where')).toHaveTextContent('/summary')

    act(() => share())

    expect(screen.getByTestId('where')).toHaveTextContent('/deductions')
  })

  it('lets the member leave while a file still waits, until another arrives', () => {
    renderAt('/summary')
    act(() => share())

    fireEvent.click(screen.getByText('Leave'))
    expect(screen.getByTestId('where')).toHaveTextContent('/summary')

    act(() => share('b'))
    expect(screen.getByTestId('where')).toHaveTextContent('/deductions')
  })

  it('stays put while nothing is shared', () => {
    renderAt('/summary')
    expect(screen.getByTestId('where')).toHaveTextContent('/summary')
  })

  it('stays on the deductions screen', () => {
    renderAt('/deductions')
    act(() => share())
    expect(screen.getByTestId('where')).toHaveTextContent('/deductions')
  })
})
