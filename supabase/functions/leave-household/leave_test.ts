import { assertEquals } from '@std/assert'
import { type LeaveDeps, runLeave } from './leave.ts'

const files = [
  { bucket: 'payslips', from: 'old/p/slip.pdf', to: 'new/p/slip.pdf' },
  { bucket: 'receipts', from: 'old/d/r.pdf', to: 'new/d/r.pdf' },
]

function deps(overrides: Partial<LeaveDeps> = {}): LeaveDeps {
  return {
    leave: () => Promise.resolve({ result: { household_id: 'new', files } }),
    move: () => Promise.resolve(true),
    ...overrides,
  }
}

Deno.test('runLeave moves every file and reports the new household', async () => {
  const moved: string[] = []
  const result = await runLeave(deps({
    move: (file) => {
      moved.push(`${file.bucket}:${file.from}->${file.to}`)
      return Promise.resolve(true)
    },
  }))
  assertEquals(result, { status: 200, body: { household_id: 'new', unmoved_files: 0 } })
  assertEquals(moved, [
    'payslips:old/p/slip.pdf->new/p/slip.pdf',
    'receipts:old/d/r.pdf->new/d/r.pdf',
  ])
})

Deno.test('runLeave retries a file and counts one that never moves', async () => {
  let calls = 0
  const result = await runLeave(deps({
    move: (file) => {
      if (file.bucket === 'receipts') calls++
      return Promise.resolve(file.bucket !== 'receipts')
    },
  }))
  assertEquals(calls, 3)
  assertEquals(result.body.unmoved_files, 1)
  assertEquals(result.status, 200)
})

Deno.test('runLeave refuses the only member with a stable code', async () => {
  let moved = false
  const result = await runLeave(deps({
    leave: () => Promise.resolve({ code: 'household_sole_member' }),
    move: () => {
      moved = true
      return Promise.resolve(true)
    },
  }))
  assertEquals(result.status, 409)
  assertEquals(result.body.code, 'household_sole_member')
  assertEquals(moved, false)
})

Deno.test('runLeave reports a failed leave without detail', async () => {
  const result = await runLeave(deps({ leave: () => Promise.resolve({ code: 'leave_failed' }) }))
  assertEquals(result, {
    status: 500,
    body: { code: 'leave_failed', error: 'Could not leave the household. Please try again.' },
  })
})
