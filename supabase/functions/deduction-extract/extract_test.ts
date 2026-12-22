import { assertEquals } from '@std/assert'
import { type RawDeductionFields } from './fields.ts'
import {
  type ExtractDeps,
  householdSegment,
  normaliseCategory,
  normaliseFinancialYear,
  normaliseMemberId,
  normalisePath,
  runExtract,
} from './extract.ts'
import type { CandidateGroup, GroupScope } from './groups.ts'
import { DEDUCTION_MODEL, MAX_IMAGE_BYTES } from './model.ts'

const HOUSEHOLD = 'hh-1'
const PATH = `${HOUSEHOLD}/deduction-1/receipt.pdf`
const FINANCIAL_YEAR = 2026
const MEMBER = '3f0c2f5e-6a3b-4a53-9d3e-0a4f6f1b2c3d'
const GROUP: CandidateGroup = { id: 'group-1', name: 'Adobe', payments: [] }

/** Reported fields for a receipt with everything on it, overridable per test. */
function fields(overrides: Partial<RawDeductionFields> = {}): RawDeductionFields {
  return {
    is_receipt: true,
    not_receipt_reason: null,
    description: 'Officeworks',
    deduction_date: '2026-07-06',
    amount: '124.50',
    ...overrides,
  }
}

/**
 * Default happy-path deps, overridable per test. `calls` records every dependency
 * the flow reaches, so a test can assert both the ordering and that nothing was
 * touched after a failure.
 */
function deps(overrides: Partial<ExtractDeps> = {}): ExtractDeps & { calls: string[] } {
  const calls: string[] = []
  // Records the call, then delegates to the override or the happy-path default,
  // so an overridden dependency still shows up in `calls`.
  const wrap = <T extends (...args: never[]) => unknown>(
    name: string,
    fallback: T,
  ): T => (((...args: never[]) => {
    calls.push(name)
    return (overrides[name as keyof ExtractDeps] as T | undefined ?? fallback)(...args)
  }) as T)

  return {
    calls,
    resolveHousehold: wrap('resolveHousehold', () => Promise.resolve({ householdId: HOUSEHOLD })),
    apiKey: wrap('apiKey', () => Promise.resolve('sk-ant-test')),
    downloadObject: wrap(
      'downloadObject',
      () => Promise.resolve({ bytes: new Uint8Array([1, 2, 3]), contentType: 'application/pdf' }),
    ),
    loadGroups: wrap('loadGroups', () => Promise.resolve([])),
    extract: wrap('extract', () => Promise.resolve({ ok: true as const, fields: fields() })),
  }
}

Deno.test('normalisePath accepts a household-prefixed object path', () => {
  assertEquals(normalisePath(PATH), PATH)
  assertEquals(normalisePath(`  ${PATH}  `), PATH)
  assertEquals(householdSegment(PATH), HOUSEHOLD)
})

Deno.test('normalisePath rejects an absent, rooted, or traversing path', () => {
  assertEquals(normalisePath(undefined), '')
  assertEquals(normalisePath(''), '')
  assertEquals(normalisePath(42), '')
  assertEquals(normalisePath('receipt.pdf'), '') // No household prefix.
  assertEquals(normalisePath(`/${PATH}`), '')
  assertEquals(normalisePath(`${HOUSEHOLD}/../hh-2/receipt.pdf`), '')
  assertEquals(normalisePath(`${HOUSEHOLD}//receipt.pdf`), '')
})

Deno.test('normaliseCategory accepts every deduction category', () => {
  assertEquals(normaliseCategory('work_expense'), 'work_expense')
  assertEquals(normaliseCategory('donation'), 'donation')
  assertEquals(normaliseCategory('tax_agent_fees'), 'tax_agent_fees')
})

Deno.test('normaliseCategory defaults an absent or unrecognised category to work_expense', () => {
  assertEquals(normaliseCategory(undefined), 'work_expense')
  assertEquals(normaliseCategory(null), 'work_expense')
  assertEquals(normaliseCategory('personal_deductible'), 'work_expense')
  assertEquals(normaliseCategory(42), 'work_expense')
})

Deno.test('normaliseFinancialYear accepts a whole number', () => {
  assertEquals(normaliseFinancialYear(2026), 2026)
})

Deno.test('normaliseFinancialYear rejects anything else', () => {
  assertEquals(normaliseFinancialYear(undefined), null)
  assertEquals(normaliseFinancialYear(null), null)
  assertEquals(normaliseFinancialYear('2026'), null)
  assertEquals(normaliseFinancialYear(2026.5), null)
})

Deno.test('runExtract rejects a missing or malformed financial year before resolving the caller', async () => {
  const d = deps()
  const result = await runExtract(PATH, 'work_expense', undefined, d)

  assertEquals(result.status, 400)
  assertEquals(d.calls, [])
})

Deno.test('runExtract threads the category to the model', async () => {
  const seen: string[] = []
  const d = deps({
    extract: (_file, _apiKey, category) => {
      seen.push(category)
      return Promise.resolve({ ok: true as const, fields: fields() })
    },
  })
  await runExtract(PATH, 'donation', FINANCIAL_YEAR, d)

  assertEquals(seen, ['donation'])
})

Deno.test('runExtract threads the financial year to the model', async () => {
  const seen: number[] = []
  const d = deps({
    extract: (_file, _apiKey, _category, financialYear) => {
      seen.push(financialYear)
      return Promise.resolve({ ok: true as const, fields: fields() })
    },
  })
  await runExtract(PATH, 'work_expense', FINANCIAL_YEAR, d)

  assertEquals(seen, [FINANCIAL_YEAR])
})

Deno.test('runExtract normalises an unrecognised category to work_expense before sending it', async () => {
  const seen: string[] = []
  const d = deps({
    extract: (_file, _apiKey, category) => {
      seen.push(category)
      return Promise.resolve({ ok: true as const, fields: fields() })
    },
  })
  await runExtract(PATH, 'not-a-real-category', FINANCIAL_YEAR, d)

  assertEquals(seen, ['work_expense'])
})

Deno.test('runExtract rejects a non-receipt document with its category-specific message', async () => {
  const result = await runExtract(
    PATH,
    'donation',
    FINANCIAL_YEAR,
    deps({
      extract: () =>
        Promise.resolve({
          ok: true as const,
          fields: fields({ is_receipt: false, not_receipt_reason: 'A bank statement.' }),
        }),
    }),
  )

  assertEquals(result.status, 422)
  assertEquals(result.body, {
    error: 'That file does not look like a donation tax receipt.',
    notReceipt: true,
    reason: 'A bank statement.',
  })
})

Deno.test('runExtract returns the fields as integer cents alongside what was read', async () => {
  const result = await runExtract(PATH, 'work_expense', FINANCIAL_YEAR, deps())

  assertEquals(result.status, 200)
  const body = result.body as Record<string, Record<string, unknown> | unknown>
  assertEquals(body.model, DEDUCTION_MODEL)
  assertEquals((body.fields as Record<string, unknown>).amount_cents, 12450)
  assertEquals((body.fields as Record<string, unknown>).description, 'Officeworks')
  assertEquals((body.fields as Record<string, unknown>).deduction_date, '2026-07-06')
  assertEquals((body.text as Record<string, unknown>).amount, '124.50')
  assertEquals(body.missing, [])
  assertEquals(body.unreadable, [])
})

Deno.test('runExtract threads the Vault key to the model and reads the object once', async () => {
  const seen: string[] = []
  const d = deps({
    extract: (_file, apiKey) => {
      seen.push(apiKey)
      return Promise.resolve({ ok: true as const, fields: fields() })
    },
  })
  await runExtract(PATH, 'work_expense', FINANCIAL_YEAR, d)

  assertEquals(seen, ['sk-ant-test'])
  assertEquals(d.calls, ['resolveHousehold', 'apiKey', 'downloadObject', 'extract'])
})

Deno.test('runExtract succeeds on a partial receipt, reporting every null field', async () => {
  const empty = fields({ description: null, deduction_date: null, amount: null })
  const result = await runExtract(
    PATH,
    'work_expense',
    FINANCIAL_YEAR,
    deps({ extract: () => Promise.resolve({ ok: true as const, fields: empty }) }),
  )

  assertEquals(result.status, 200)
  const body = result.body as Record<string, unknown>
  assertEquals(Object.values(body.fields as Record<string, unknown>).every((v) => v === null), true)
  assertEquals((body.missing as string[]).length, 3)
})

Deno.test('runExtract rejects a path outside the caller household before reading anything', async () => {
  const d = deps()
  const result = await runExtract('hh-2/deduction-1/receipt.pdf', 'work_expense', FINANCIAL_YEAR, d)

  assertEquals(result.status, 403)
  assertEquals(d.calls, ['resolveHousehold'])
})

Deno.test('runExtract rejects a missing path before resolving the caller', async () => {
  const d = deps()
  const result = await runExtract(undefined, 'work_expense', FINANCIAL_YEAR, d)

  assertEquals(result.status, 400)
  assertEquals(d.calls, [])
})

Deno.test('runExtract surfaces a caller-resolution error', async () => {
  const result = await runExtract(
    PATH,
    'work_expense',
    FINANCIAL_YEAR,
    deps({
      resolveHousehold: () => Promise.resolve({ error: { status: 401, message: 'nope' } }),
    }),
  )

  assertEquals(result, { status: 401, body: { error: 'nope' } })
})

Deno.test('runExtract degrades to manual entry when the API key is unset', async () => {
  const d = deps({ apiKey: () => Promise.resolve(null) })
  const result = await runExtract(PATH, 'work_expense', FINANCIAL_YEAR, d)

  assertEquals(result.status, 503)
  const body = result.body as Record<string, unknown>
  assertEquals(body.configured, false)
  assertEquals(
    body.error,
    'Receipt extraction is not configured. Enter the details by hand.',
  )
  // The three "switched off" outcomes never carry each other's flag: the operator
  // sets a Vault secret for this one, tops an account up for the second, and
  // rotates the secret for the third.
  assertEquals(body.outOfCredit, undefined)
  assertEquals(body.keyRejected, undefined)
  // Nothing is downloaded or sent when the feature is not configured.
  assertEquals(d.calls, ['resolveHousehold', 'apiKey'])
})

Deno.test('runExtract reports an exhausted credit balance as reading being off, not broken', async () => {
  const result = await runExtract(
    PATH,
    'work_expense',
    FINANCIAL_YEAR,
    deps({
      extract: () =>
        Promise.resolve({
          ok: false as const,
          failure: 'no_credit' as const,
          message: '400 Your credit balance is too low to access the Anthropic API.',
          status: 400,
        }),
    }),
  )

  assertEquals(result.status, 503)
  const body = result.body as Record<string, unknown>
  assertEquals(body.outOfCredit, true)
  assertEquals(body.configured, undefined)
  assertEquals(body.keyRejected, undefined)
  const error = String(body.error)
  assertEquals(error.includes('topped up'), true)
  assertEquals(error.includes('Nothing is wrong with your file'), true)
  assertEquals(error.toLowerCase().includes('try again'), false)
})

Deno.test('runExtract reports a refused key as reading being off, not broken', async () => {
  const result = await runExtract(
    PATH,
    'work_expense',
    FINANCIAL_YEAR,
    deps({
      extract: () =>
        Promise.resolve({
          ok: false as const,
          failure: 'key_rejected' as const,
          message: '401 invalid x-api-key',
          status: 401,
        }),
    }),
  )

  assertEquals(result.status, 503)
  const body = result.body as Record<string, unknown>
  assertEquals(body.keyRejected, true)
  assertEquals(body.configured, undefined)
  assertEquals(body.outOfCredit, undefined)
  const error = String(body.error)
  assertEquals(error.includes('API key is fixed'), true)
  assertEquals(error.includes('Nothing is wrong with your file'), true)
  assertEquals(error.toLowerCase().includes('try again'), false)
})

Deno.test('runExtract reports a file that is not in the bucket', async () => {
  const d = deps({ downloadObject: () => Promise.resolve(null) })
  const result = await runExtract(PATH, 'work_expense', FINANCIAL_YEAR, d)

  assertEquals(result.status, 404)
  assertEquals(d.calls, ['resolveHousehold', 'apiKey', 'downloadObject'])
})

Deno.test('runExtract rejects an empty file', async () => {
  const result = await runExtract(
    PATH,
    'work_expense',
    FINANCIAL_YEAR,
    deps({
      downloadObject: () =>
        Promise.resolve({ bytes: new Uint8Array(), contentType: 'application/pdf' }),
    }),
  )

  assertEquals(result.status, 400)
  assertEquals((result.body as Record<string, unknown>).error, 'That receipt file is empty.')
})

Deno.test('runExtract reports an unsupported file type with its stable code', async () => {
  const d = deps({
    downloadObject: () =>
      Promise.resolve({ bytes: new Uint8Array([1]), contentType: 'image/heic' }),
  })
  const result = await runExtract(
    `${HOUSEHOLD}/deduction-1/receipt.heic`,
    'work_expense',
    FINANCIAL_YEAR,
    d,
  )

  assertEquals(result.status, 415)
  assertEquals((result.body as Record<string, string>).code, 'unsupported_type')
  assertEquals(d.calls, ['resolveHousehold', 'apiKey', 'downloadObject'])
})

Deno.test('runExtract rejects an oversized file with its size and the limit', async () => {
  const d = deps({
    downloadObject: () =>
      Promise.resolve({
        bytes: new Uint8Array(MAX_IMAGE_BYTES + 1),
        contentType: 'image/jpeg',
      }),
  })
  const result = await runExtract(
    `${HOUSEHOLD}/deduction-1/receipt.jpg`,
    'work_expense',
    FINANCIAL_YEAR,
    d,
  )

  assertEquals(result.status, 413)
  const error = (result.body as Record<string, string>).error
  assertEquals(error.includes('too large'), true)
  assertEquals(error.includes('5.0 MB'), true)
  // The oversized file is never sent, so the request cannot be truncated upstream.
  assertEquals(d.calls, ['resolveHousehold', 'apiKey', 'downloadObject'])
})

Deno.test('runExtract reports a document the model says is not a receipt', async () => {
  const result = await runExtract(
    PATH,
    'work_expense',
    FINANCIAL_YEAR,
    deps({
      extract: () =>
        Promise.resolve({
          ok: true as const,
          fields: fields({ is_receipt: false, not_receipt_reason: 'A bank statement.' }),
        }),
    }),
  )

  assertEquals(result.status, 422)
  assertEquals(result.body, {
    error: 'That file does not look like a receipt.',
    notReceipt: true,
    reason: 'A bank statement.',
  })
})

Deno.test('runExtract turns malformed model output into a clean error', async () => {
  const d = deps({
    extract: () =>
      Promise.resolve({
        ok: false as const,
        failure: 'malformed' as const,
        message: 'The model returned unreadable fields.',
      }),
  })
  const result = await runExtract(PATH, 'work_expense', FINANCIAL_YEAR, d)

  assertEquals(result.status, 502)
  assertEquals(
    (result.body as Record<string, unknown>).error,
    'The receipt could not be read. Enter the details by hand.',
  )
  assertEquals(d.calls, ['resolveHousehold', 'apiKey', 'downloadObject', 'extract'])
})

Deno.test('runExtract reports a model refusal as a content problem, not a server error', async () => {
  const result = await runExtract(
    PATH,
    'work_expense',
    FINANCIAL_YEAR,
    deps({
      extract: () =>
        Promise.resolve({
          ok: false as const,
          failure: 'refused' as const,
          message: 'The model declined to read that file.',
        }),
    }),
  )

  assertEquals(result.status, 422)
  assertEquals(
    (result.body as Record<string, unknown>).error,
    'That file could not be read. Enter the details by hand.',
  )
})

Deno.test('runExtract maps a model API failure to a bad gateway, offering a retry when one could work', async () => {
  const result = await runExtract(
    PATH,
    'work_expense',
    FINANCIAL_YEAR,
    deps({
      extract: () =>
        Promise.resolve({
          ok: false as const,
          failure: 'api_error' as const,
          message: 'overloaded',
          status: 529,
        }),
    }),
  )

  assertEquals(result.status, 502)
  assertEquals(
    (result.body as Record<string, unknown>).error,
    'The receipt could not be read right now. Try again, or enter it by hand.',
  )
})

Deno.test('runExtract still reads an unrelated bad request as a server fault, with no retry', async () => {
  const result = await runExtract(
    PATH,
    'work_expense',
    FINANCIAL_YEAR,
    deps({
      extract: () =>
        Promise.resolve({
          ok: false as const,
          failure: 'api_error' as const,
          message: '400 messages.0.content.1: unexpected block',
          status: 400,
        }),
    }),
  )

  assertEquals(result.status, 502)
  assertEquals(
    (result.body as Record<string, unknown>).error,
    'The receipt could not be read. Enter the details by hand.',
  )
})

Deno.test('runExtract passes an upstream rate limit through so the client can back off', async () => {
  const result = await runExtract(
    PATH,
    'work_expense',
    FINANCIAL_YEAR,
    deps({
      extract: () =>
        Promise.resolve({
          ok: false as const,
          failure: 'api_error' as const,
          message: 'rate limited',
          status: 429,
        }),
    }),
  )

  assertEquals(result.status, 429)
})

Deno.test('runExtract maps a model timeout to a gateway timeout', async () => {
  const result = await runExtract(
    PATH,
    'work_expense',
    FINANCIAL_YEAR,
    deps({
      extract: () =>
        Promise.resolve({
          ok: false as const,
          failure: 'timeout' as const,
          message: 'The model did not answer in time.',
        }),
    }),
  )

  assertEquals(result.status, 504)
  assertEquals(
    (result.body as Record<string, unknown>).error,
    'Reading the receipt took too long. Try again, or enter it by hand.',
  )
})

Deno.test('normaliseMemberId accepts a uuid and nothing else', () => {
  assertEquals(normaliseMemberId(MEMBER), MEMBER)
  for (const raw of [undefined, null, 42, '', 'member-1', `${MEMBER} `]) {
    assertEquals(normaliseMemberId(raw), null)
  }
})

Deno.test('runExtract offers the member groups to the model and returns the matched one', async () => {
  const scopes: GroupScope[] = []
  const offered: CandidateGroup[][] = []
  const d = deps({
    loadGroups: (scope) => {
      scopes.push(scope)
      return Promise.resolve([GROUP])
    },
    extract: (_file, _apiKey, _category, _financialYear, groups) => {
      offered.push(groups)
      return Promise.resolve({ ok: true as const, fields: fields(), groupId: GROUP.id })
    },
  })
  const result = await runExtract(PATH, 'work_expense', FINANCIAL_YEAR, d, MEMBER)

  // The household is the caller's own, never anything the request named.
  assertEquals(scopes, [{
    householdId: HOUSEHOLD,
    memberId: MEMBER,
    financialYear: FINANCIAL_YEAR,
  }])
  assertEquals(offered, [[GROUP]])
  assertEquals((result.body as { fields: Record<string, unknown> }).fields, {
    description: 'Officeworks',
    deduction_date: '2026-07-06',
    amount_cents: 12450,
    group_id: GROUP.id,
  })
})

Deno.test('runExtract leaves group_id out when no group matched', async () => {
  const d = deps({ loadGroups: () => Promise.resolve([GROUP]) })
  const result = await runExtract(PATH, 'work_expense', FINANCIAL_YEAR, d, MEMBER)

  assertEquals(result.status, 200)
  assertEquals('group_id' in (result.body as { fields: object }).fields, false)
})

Deno.test('runExtract looks up no groups for a donation or without a usable member', async () => {
  for (
    const [category, member] of [
      ['donation', MEMBER],
      ['work_expense', undefined],
      ['work_expense', 'not-a-uuid'],
    ]
  ) {
    const d = deps()
    const result = await runExtract(PATH, category, FINANCIAL_YEAR, d, member)
    assertEquals(result.status, 200)
    assertEquals(d.calls, ['resolveHousehold', 'apiKey', 'downloadObject', 'extract'])
  }
})

Deno.test('runExtract looks up no groups for a request rejected before the download', async () => {
  const foreign = deps()
  await runExtract('hh-2/d/r.pdf', 'work_expense', FINANCIAL_YEAR, foreign, MEMBER)
  assertEquals(foreign.calls, ['resolveHousehold'])

  const unconfigured = deps({ apiKey: () => Promise.resolve(null) })
  await runExtract(PATH, 'work_expense', FINANCIAL_YEAR, unconfigured, MEMBER)
  assertEquals(unconfigured.calls, ['resolveHousehold', 'apiKey'])
})

Deno.test('runExtract reads the receipt without a suggestion when the group lookup fails', async () => {
  const offered: CandidateGroup[][] = []
  const logged: unknown[][] = []
  const original = console.error
  console.error = (...args: unknown[]) => logged.push(args)
  try {
    const d = deps({
      loadGroups: () => Promise.reject(new Error('timeout')),
      extract: (_file, _apiKey, _category, _financialYear, groups) => {
        offered.push(groups)
        return Promise.resolve({ ok: true as const, fields: fields() })
      },
    })
    const result = await runExtract(PATH, 'work_expense', FINANCIAL_YEAR, d, MEMBER)
    assertEquals(result.status, 200)
  } finally {
    console.error = original
  }
  assertEquals(offered, [[]])
  assertEquals(logged.length, 1)
})
