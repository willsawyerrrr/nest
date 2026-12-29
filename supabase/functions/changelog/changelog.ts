/**
 * The changelog flow, with its HTTP injected so the parsing and filtering logic
 * is unit-tested without a network. `index.ts` wires the real GitHub fetch and
 * reads the token from the environment; here we only turn commits and pull
 * requests into user-facing entries.
 *
 * The repo `willsawyerrrr/nest` is private, so the token stays server-side: this
 * function proxies the GitHub REST API and returns only the shaped changelog.
 */

export const OWNER = 'willsawyerrrr'
export const REPO = 'nest'

const API_BASE = 'https://api.github.com'

/** The tap's cask, whose `version` is the macOS release `brew upgrade` installs. */
const CASK_URL = 'https://raw.githubusercontent.com/willsawyerrrr/homebrew-tap/main/Casks/nest.rb'

const CHANNELS = ['testflight', 'homebrew'] as const

/** How a native app is distributed, and so which build is its newest published one. */
export type Channel = (typeof CHANNELS)[number]

/** `value` as a `Channel`, or `undefined` when it names none. */
export function parseChannel(value: unknown): Channel | undefined {
  return CHANNELS.find((channel) => channel === value)
}

/** Conventional Commit types that describe a user-facing change. */
const CHANGELOG_TYPES = new Set(['feat', 'fix', 'perf'])

export interface ParsedSubject {
  type: string
  scope: string | null
  description: string
}

export interface ImplementedEntry extends ParsedSubject {
  date: string
  sha: string
}

export interface InProgressEntry extends ParsedSubject {
  number: number
  url: string
}

export interface ChangelogResult {
  configured: boolean
  available: ImplementedEntry[]
  implemented: ImplementedEntry[]
  inProgress: InProgressEntry[]
}

export interface FlowResult {
  status: number
  body: ChangelogResult | { error: string }
}

interface GitHubCommit {
  sha: string
  commit: { message: string; committer: { date: string } }
}

interface GitHubPull {
  number: number
  title: string
  html_url: string
}

/**
 * Parses a Conventional Commit subject (`type(scope): description` or
 * `type: description`) into its parts, keeping only user-facing types
 * (feat/fix/perf) and returning `null` for everything else. The type is
 * lowercased, the scope is optional, and a trailing squash-merge PR-number
 * suffix (` (#123)`) is stripped from the description for display.
 *
 * A `ci`-scoped entry (case-insensitive) is dropped: those are CI/plumbing
 * changes, not user-facing.
 */
export function parseChangelogSubject(subject: string): ParsedSubject | null {
  const match = /^(\w+)(?:\(([^)]*)\))?:\s*(.+)$/.exec(subject.trim())
  if (!match) {
    return null
  }
  const type = match[1].toLowerCase()
  if (!CHANGELOG_TYPES.has(type)) {
    return null
  }
  const scope = match[2]?.trim() ? match[2].trim() : null
  if (scope?.toLowerCase() === 'ci') {
    return null
  }
  const description = match[3]
    .trim()
    .replace(/\s*\(#\d+\)$/, '')
    .trim()
  if (!description) {
    return null
  }
  return { type, scope, description }
}

/**
 * Splits the raw newest-first commit list at the running build's commit into the
 * commits newer than the build (`newer`) and that commit and everything older
 * (`current`). The match accepts a prefix (`startsWith`) to tolerate short SHAs.
 * Fails open: an empty `buildSha`, or one not present in the list, yields no
 * `newer` commits and the whole list as `current` — we cannot tell what the
 * build is missing, so we claim nothing rather than blanking or misreporting.
 */
export function splitCommitsAtSha<T extends { sha: string }>(
  commits: T[],
  buildSha: string | undefined,
): { newer: T[]; current: T[] } {
  if (!buildSha) {
    return { newer: [], current: commits }
  }
  const index = commits.findIndex((commit) => commit.sha.startsWith(buildSha))
  if (index === -1) {
    return { newer: [], current: commits }
  }
  return { newer: commits.slice(0, index), current: commits.slice(index) }
}

/**
 * Reads the 100 newest commits reachable from `ref`: the commits, `null` when
 * GitHub has no such ref, or `undefined` when the request failed.
 */
type CommitReader = (ref: string) => Promise<GitHubCommit[] | null | undefined>

/** The git ref of the channel's newest published build, `null` when unknown. */
async function publishedRef(channel: Channel, fetchImpl: typeof fetch): Promise<string | null> {
  if (channel === 'testflight') {
    return 'tags/testflight'
  }
  const response = await fetchImpl(CASK_URL)
  const version = response.ok
    ? /^\s*version\s+"(\d+(?:\.\d+)*)"/m.exec(await response.text())?.[1]
    : undefined
  return version ? `tags/v${version}` : null
}

/** The channel's published commits, `null` when they cannot be read for any reason. */
async function publishedCommits(
  channel: Channel,
  readCommits: CommitReader,
  fetchImpl: typeof fetch,
): Promise<GitHubCommit[] | null> {
  try {
    const ref = await publishedRef(channel, fetchImpl)
    return ref ? ((await readCommits(ref)) ?? null) : null
  } catch {
    return null
  }
}

/**
 * Splits a native app's history: `newer` holds the commits in the channel's
 * newest published build that the running build lacks, `current` those the running
 * build contains. Each history is read from its own ref, so a commit whose build is
 * unpublished is in neither, and a build of any age is placed exactly. An unknown
 * published build yields no `newer`; an unknown running build yields no `newer` and
 * the published history (else `main`'s) as `current`. `null` when GitHub failed.
 */
async function splitForChannel(
  channel: Channel,
  buildSha: string | undefined,
  readCommits: CommitReader,
  fetchImpl: typeof fetch,
): Promise<{ newer: GitHubCommit[]; current: GitHubCommit[] } | null> {
  const [published, running] = await Promise.all([
    publishedCommits(channel, readCommits, fetchImpl),
    buildSha && /^[0-9a-f]{40}$/i.test(buildSha) ? readCommits(buildSha) : null,
  ])
  if (running === undefined) {
    return null
  }
  if (running === null) {
    const current = published ?? (await readCommits('main'))
    return current ? { newer: [], current } : null
  }
  const contained = new Set(running.map((commit) => commit.sha))
  const shared = (published ?? []).findIndex((commit) => contained.has(commit.sha))
  const newer = shared === -1 ? (published ?? []) : (published ?? []).slice(0, shared)
  return { newer, current: running }
}

/**
 * Builds the changelog from GitHub. When the token is missing the function
 * degrades gracefully — a `200` marked `configured: false` with empty lists —
 * so the UI can show a "not configured yet" note rather than an error. A GitHub
 * failure surfaces as a `502` so the client can show an error state.
 *
 * `buildSha` is the running build's commit. Without a `channel` (the PWA, whose
 * deploys follow `main`) the raw commit list is split at it, so `implemented` (that
 * commit and older) never includes changes newer than the loaded build, and
 * `available` reports the merged-and-deployed changes the build is missing (newer
 * than it). When `buildSha` is absent or unknown, `available` is empty and
 * `implemented` is the full list. With a `channel`, `available` stops at the
 * channel's newest published build (see `splitForChannel`).
 */
export async function runChangelog(
  token: string | undefined,
  buildSha?: string,
  channel?: Channel,
  fetchImpl: typeof fetch = fetch,
): Promise<FlowResult> {
  if (!token) {
    return {
      status: 200,
      body: { configured: false, available: [], implemented: [], inProgress: [] },
    }
  }

  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'nest-changelog',
  }
  const repo = `${API_BASE}/repos/${OWNER}/${REPO}`
  const readCommits: CommitReader = async (ref) => {
    const response = await fetchImpl(`${repo}/commits?sha=${ref}&per_page=100`, { headers })
    if (response.ok) {
      return (await response.json()) as GitHubCommit[]
    }
    await response.body?.cancel()
    return response.status === 404 ? null : undefined
  }

  const [split, pullsRes] = await Promise.all([
    channel
      ? splitForChannel(channel, buildSha, readCommits, fetchImpl)
      : readCommits('main').then((commits) => commits && splitCommitsAtSha(commits, buildSha)),
    fetchImpl(`${repo}/pulls?state=open&per_page=100`, { headers }),
  ])
  if (!split || !pullsRes.ok) {
    return { status: 502, body: { error: 'Could not reach GitHub.' } }
  }

  const pulls = (await pullsRes.json()) as GitHubPull[]

  // GitHub returns commits newest-first, and both halves stay so.
  const available = parseCommits(split.newer)
  const implemented = parseCommits(split.current)

  const inProgress: InProgressEntry[] = []
  for (const pull of pulls) {
    const parsed = parseChangelogSubject(pull.title)
    if (parsed) {
      inProgress.push({ ...parsed, number: pull.number, url: pull.html_url })
    }
  }

  return { status: 200, body: { configured: true, available, implemented, inProgress } }
}

/** Parses commit subjects into user-facing entries, preserving order. */
function parseCommits(commits: GitHubCommit[]): ImplementedEntry[] {
  const entries: ImplementedEntry[] = []
  for (const commit of commits) {
    const parsed = parseChangelogSubject(commit.commit.message.split('\n')[0])
    if (parsed) {
      entries.push({ ...parsed, date: commit.commit.committer.date, sha: commit.sha })
    }
  }
  return entries
}
