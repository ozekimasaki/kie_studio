import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export interface ParsedReleaseTag {
  tag: string
  version: string
  channel: 'stable' | 'canary'
  prerelease: boolean
}

export interface ReleaseTagRef {
  tag: string
  commit: string
}

export interface CatalogReleasePullRequest {
  merged: boolean
  baseRefName: string
  isCrossRepository: boolean
  files: readonly { path: string }[]
  labels: readonly { name: string }[]
  mergeCommit: { oid: string | null } | null
}

export interface ReleaseAllocation {
  tag: string
  version: string
  channel: 'stable'
  reused: boolean
}

const RELEASE_TAG_RE =
  /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(canary|beta|rc)(?:\.(?:0|[1-9]\d*))?)?$/
const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

export function parseReleaseTag(tag: string): ParsedReleaseTag | null {
  const match = RELEASE_TAG_RE.exec(tag)
  if (!match) return null

  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  if (![major, minor, patch].every(Number.isSafeInteger)) return null

  const prereleaseKind = match[4]
  return {
    tag,
    version: `${match[1]}.${match[2]}.${match[3]}`,
    channel: prereleaseKind ? 'canary' : 'stable',
    prerelease: prereleaseKind !== undefined,
  }
}

function compareVersions(left: string, right: string): number {
  const leftParts = left.split('.').map(Number)
  const rightParts = right.split('.').map(Number)
  for (let index = 0; index < 3; index++) {
    const difference = leftParts[index]! - rightParts[index]!
    if (difference !== 0) return difference
  }
  return 0
}

export function nextStableVersion(tags: readonly string[]): string {
  let maximum: string | null = null
  for (const tag of tags) {
    const parsed = parseReleaseTag(tag)
    if (!parsed) continue
    if (maximum === null || compareVersions(parsed.version, maximum) > 0) {
      maximum = parsed.version
    }
  }

  if (maximum === null) return '0.0.1'
  const [major, minor, patch] = maximum.split('.').map(Number) as [
    number,
    number,
    number,
  ]
  if (!Number.isSafeInteger(patch) || patch === Number.MAX_SAFE_INTEGER) {
    throw new Error(`Cannot increment version ${maximum}`)
  }
  return `${major}.${minor}.${patch + 1}`
}

export function findStableTagForCommit(
  tags: readonly ReleaseTagRef[],
  commit: string,
): string | null {
  const target = commit.trim().toLowerCase()
  if (!target) return null

  let selected: { tag: string; version: string } | null = null
  for (const ref of tags) {
    const parsed = parseReleaseTag(ref.tag)
    if (!parsed || parsed.channel !== 'stable') continue
    if (ref.commit.trim().toLowerCase() !== target) continue
    if (
      selected === null ||
      compareVersions(parsed.version, selected.version) > 0 ||
      (parsed.version === selected.version && parsed.tag > selected.tag)
    ) {
      selected = { tag: parsed.tag, version: parsed.version }
    }
  }
  return selected?.tag ?? null
}

export function catalogReleaseEligible(pr: CatalogReleasePullRequest): boolean {
  return (
    pr.merged === true &&
    pr.baseRefName === 'main' &&
    pr.isCrossRepository === false &&
    pr.files.length === 1 &&
    pr.files[0]?.path === 'src/data/catalog.json' &&
    pr.labels.some((label) => label.name === 'low-risk') &&
    typeof pr.mergeCommit?.oid === 'string' &&
    pr.mergeCommit.oid.trim().length > 0
  )
}

interface JsonValueRange {
  start: number
  end: number
}

function skipWhitespace(text: string, start: number): number {
  let index = start
  while (index < text.length && /\s/.test(text[index]!)) index++
  return index
}

function readJsonString(
  text: string,
  start: number,
): { value: string; end: number } {
  if (text[start] !== '"') throw new Error('Expected a JSON string')
  let index = start + 1
  while (index < text.length) {
    if (text[index] === '\\') {
      index += 2
      continue
    }
    if (text[index] === '"') {
      const end = index + 1
      return { value: JSON.parse(text.slice(start, end)) as string, end }
    }
    index++
  }
  throw new Error('Unterminated JSON string')
}

function skipJsonValue(text: string, start: number): number {
  const first = text[start]
  if (first === '"') return readJsonString(text, start).end

  if (first === '{') {
    let index = skipWhitespace(text, start + 1)
    if (text[index] === '}') return index + 1
    while (index < text.length) {
      const key = readJsonString(text, index)
      index = skipWhitespace(text, key.end)
      if (text[index] !== ':') throw new Error('Expected a JSON object colon')
      index = skipWhitespace(text, index + 1)
      index = skipWhitespace(text, skipJsonValue(text, index))
      if (text[index] === '}') return index + 1
      if (text[index] !== ',') throw new Error('Expected a JSON object comma')
      index = skipWhitespace(text, index + 1)
    }
    throw new Error('Unterminated JSON object')
  }

  if (first === '[') {
    let index = skipWhitespace(text, start + 1)
    if (text[index] === ']') return index + 1
    while (index < text.length) {
      index = skipWhitespace(text, skipJsonValue(text, index))
      if (text[index] === ']') return index + 1
      if (text[index] !== ',') throw new Error('Expected a JSON array comma')
      index = skipWhitespace(text, index + 1)
    }
    throw new Error('Unterminated JSON array')
  }

  let index = start
  while (index < text.length && !/[\s,\]}]/.test(text[index]!)) index++
  return index
}

function findJsonValueRange(
  text: string,
  path: readonly string[],
): JsonValueRange {
  let index = skipWhitespace(text, 0)
  for (const [pathIndex, segment] of path.entries()) {
    if (text[index] !== '{') {
      throw new Error(`Missing JSON value at ${path.join('.')}`)
    }

    let matches = 0
    let selected: JsonValueRange | null = null
    index = skipWhitespace(text, index + 1)
    while (index < text.length && text[index] !== '}') {
      const key = readJsonString(text, index)
      index = skipWhitespace(text, key.end)
      if (text[index] !== ':') throw new Error('Expected a JSON object colon')
      const valueStart = skipWhitespace(text, index + 1)
      const valueEnd = skipJsonValue(text, valueStart)
      if (key.value === segment) {
        matches++
        selected = { start: valueStart, end: valueEnd }
      }
      index = skipWhitespace(text, valueEnd)
      if (text[index] === '}') break
      if (text[index] !== ',') throw new Error('Expected a JSON object comma')
      index = skipWhitespace(text, index + 1)
    }

    if (matches === 0) throw new Error(`Missing JSON value at ${path.join('.')}`)
    if (matches > 1 || selected === null) {
      throw new Error(`Ambiguous JSON value at ${path.join('.')}`)
    }
    if (pathIndex === path.length - 1) return selected
    index = selected.start
  }
  throw new Error(`Missing JSON value at ${path.join('.')}`)
}

function replaceJsonVersion(
  text: string,
  path: readonly string[],
  version: string,
  label: string,
): string {
  try {
    JSON.parse(text)
  } catch (error) {
    throw new Error(`${label} is not valid JSON: ${errorMessage(error)}`)
  }
  const range = findJsonValueRange(text, path)
  if (text[range.start] !== '"') {
    throw new Error(`${label} has a non-string version at ${path.join('.')}`)
  }
  return `${text.slice(0, range.start)}${JSON.stringify(version)}${text.slice(range.end)}`
}

function replaceElectrobunVersion(text: string, version: string): string {
  const appBlocks = [...text.matchAll(/\bapp\s*:\s*\{([^{}]*)\}/gs)]
  if (appBlocks.length !== 1) {
    throw new Error('electrobun.config.ts must contain exactly one simple app object')
  }
  const body = appBlocks[0]![1]
  const versionPattern = /(\bversion\s*:\s*)(['"])([^'"]*)\2/g
  const matches = [...body.matchAll(versionPattern)]
  if (matches.length !== 1) {
    throw new Error('electrobun.config.ts app.version is missing or ambiguous')
  }
  const updatedBody = body.replace(
    versionPattern,
    (_match, prefix: string, quote: string) =>
      `${prefix}${quote}${version}${quote}`,
  )
  const block = appBlocks[0]![0]
  return text.replace(block, () => block.replace(body, () => updatedBody))
}

export function syncVersionFiles(root: string, version: string): string[] {
  if (!VERSION_RE.test(version)) {
    throw new Error(`Invalid version core: ${version}`)
  }

  const packagePath = resolve(root, 'package.json')
  const lockPath = resolve(root, 'package-lock.json')
  const electrobunPath = resolve(root, 'electrobun.config.ts')
  const packageContent = readVersionFile(packagePath)
  const lockContent = readVersionFile(lockPath)
  const electrobunContent = readVersionFile(electrobunPath)
  const updates = [
    {
      path: packagePath,
      original: packageContent,
      content: replaceJsonVersion(
        packageContent,
        ['version'],
        version,
        'package.json',
      ),
    },
    {
      path: lockPath,
      original: lockContent,
      content: replaceJsonVersion(
        replaceJsonVersion(
          lockContent,
          ['version'],
          version,
          'package-lock.json',
        ),
        ['packages', '', 'version'],
        version,
        'package-lock.json',
      ),
    },
    {
      path: electrobunPath,
      original: electrobunContent,
      content: replaceElectrobunVersion(electrobunContent, version),
    },
  ]

  const changed = updates.filter((update) => update.content !== update.original)
  for (const update of changed) writeFileSync(update.path, update.content, 'utf8')
  return changed.map((update) => update.path)
}

function readVersionFile(path: string): string {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    throw new Error(`Unable to read ${path}: ${errorMessage(error)}`)
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function parseOptions(argv: readonly string[], allowed: readonly string[]): Map<string, string> {
  const options = new Map<string, string>()
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]!
    if (!argument.startsWith('--') || !allowed.includes(argument)) {
      throw new Error(`Unknown argument: ${argument}`)
    }
    if (options.has(argument)) throw new Error(`Duplicate argument: ${argument}`)
    const value = argv[++index]
    if (!value || value.startsWith('--')) {
      throw new Error(`Missing value for ${argument}`)
    }
    options.set(argument, value)
  }
  return options
}

function requiredOption(options: Map<string, string>, name: string): string {
  const value = options.get(name)
  if (!value) throw new Error(`Missing required option ${name}`)
  return value
}

function readLocalTags(): string[] {
  try {
    return execFileSync('git', ['tag', '--list'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
      .split(/\r?\n/)
      .filter(Boolean)
  } catch (error) {
    throw new Error(`Unable to read local tags: ${errorMessage(error)}`)
  }
}

function peelTag(tag: string): string {
  try {
    return execFileSync('git', ['rev-parse', '--verify', `refs/tags/${tag}^{commit}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  } catch (error) {
    throw new Error(`Local tag ${tag} does not resolve to a commit: ${errorMessage(error)}`)
  }
}

function readReleaseTags(repo: string): string[] {
  let output: string
  try {
    output = execFileSync(
      'gh',
      ['release', 'list', '--repo', repo, '--limit', '100', '--json', 'tagName'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    )
  } catch (error) {
    throw new Error(`Unable to list GitHub releases for ${repo}: ${errorMessage(error)}`)
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(output)
  } catch (error) {
    throw new Error(`GitHub release list returned invalid JSON: ${errorMessage(error)}`)
  }
  if (!Array.isArray(parsed)) throw new Error('GitHub release list must be a JSON array')
  return parsed.map((entry) => {
    if (
      typeof entry !== 'object' ||
      entry === null ||
      !('tagName' in entry) ||
      typeof entry.tagName !== 'string'
    ) {
      throw new Error('GitHub release list contains an invalid tag entry')
    }
    return entry.tagName
  })
}

function allocate(commit: string, repo: string): ReleaseAllocation {
  if (!commit.trim()) throw new Error('--commit must not be empty')
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    throw new Error('--repo must use owner/repo format')
  }

  const localTags = readLocalTags()
  const stableRefs: ReleaseTagRef[] = []
  for (const tag of localTags) {
    const parsed = parseReleaseTag(tag)
    if (parsed?.channel === 'stable') stableRefs.push({ tag, commit: peelTag(tag) })
  }

  const releaseTags = readReleaseTags(repo)
  const reused = findStableTagForCommit(stableRefs, commit)
  if (reused) {
    const parsed = parseReleaseTag(reused)!
    return { tag: reused, version: parsed.version, channel: 'stable', reused: true }
  }

  const version = nextStableVersion([...localTags, ...releaseTags])
  return { tag: `v${version}`, version, channel: 'stable', reused: false }
}

function main(argv: readonly string[]): void {
  const [command, ...args] = argv
  if (command === 'parse') {
    const options = parseOptions(args, ['--tag'])
    const parsed = parseReleaseTag(requiredOption(options, '--tag'))
    if (!parsed) throw new Error('Invalid release tag')
    console.log(JSON.stringify(parsed))
    return
  }

  if (command === 'allocate') {
    const options = parseOptions(args, ['--commit', '--repo'])
    console.log(
      JSON.stringify(
        allocate(
          requiredOption(options, '--commit'),
          requiredOption(options, '--repo'),
        ),
      ),
    )
    return
  }

  if (command === 'sync') {
    const options = parseOptions(args, ['--version'])
    const version = requiredOption(options, '--version')
    const files = syncVersionFiles(process.cwd(), version)
    console.log(JSON.stringify({ version, files }))
    return
  }

  throw new Error('Usage: release-version.ts <parse|allocate|sync> [options]')
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    main(process.argv.slice(2))
  } catch (error: unknown) {
    console.error(`release-version: ${errorMessage(error)}`)
    process.exitCode = 1
  }
}
