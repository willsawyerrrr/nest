/**
 * The leave flow, with its I/O injected so the decision logic is unit-tested
 * without a network or database. `index.ts` wires the real RPC and Storage.
 */

/** A stored file whose key moved to the new household's prefix. */
import { log } from '../_shared/telemetry.ts'

export interface FileMove {
  bucket: string
  from: string
  to: string
}

/** What `leave_household` returns. */
export interface LeaveResult {
  household_id: string
  files: FileMove[]
}

export type LeaveOutcome =
  | { result: LeaveResult }
  | { code: 'household_sole_member' | 'not_a_member' | 'leave_failed' }

export interface LeaveDeps {
  /** Calls `leave_household` as the caller. */
  leave: () => Promise<LeaveOutcome>
  /** Moves one stored object; true on success. */
  move: (file: FileMove) => Promise<boolean>
}

export interface LeaveResponse {
  status: number
  body: Record<string, unknown>
}

const COPY = {
  household_sole_member: 'You are the only member of this household, so there is nothing to leave.',
  not_a_member: 'You are not a member of a household.',
  leave_failed: 'Could not leave the household. Please try again.',
} as const

/** Attempts per file before it is reported as not moved. */
const MOVE_ATTEMPTS = 3

/**
 * Leaves the household, then moves each of the member's stored files to the
 * new household's prefix, which the database already names. A file that will
 * not move is logged and counted; the leave itself has already happened.
 */
export async function runLeave(deps: LeaveDeps): Promise<LeaveResponse> {
  const outcome = await deps.leave()
  if (!('result' in outcome)) {
    const status = outcome.code === 'leave_failed' ? 500 : 409
    return { status, body: { code: outcome.code, error: COPY[outcome.code] } }
  }

  let unmoved = 0
  for (const file of outcome.result.files) {
    let moved = false
    for (let attempt = 0; attempt < MOVE_ATTEMPTS && !moved; attempt++) {
      moved = await deps.move(file)
    }
    if (!moved) {
      unmoved++
      log.error(`Could not move ${file.bucket}/${file.from} to ${file.to}`)
    }
  }

  return {
    status: 200,
    body: { household_id: outcome.result.household_id, unmoved_files: unmoved },
  }
}
