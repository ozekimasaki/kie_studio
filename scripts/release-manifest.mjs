import {
  createHash,
} from 'node:crypto'
import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const PLATFORMS = [
  { platform: 'macos', arch: 'arm64' },
  { platform: 'macos', arch: 'x64' },
  { platform: 'win', arch: 'x64' },
  { platform: 'linux', arch: 'x64' },
]

const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const COMMIT_RE = /^[0-9a-f]{40}$/i
const CATALOG_SHA_RE = /^[0-9a-f]{64}$/

export function expectedArtifacts({ channel, platform, arch, version }) {
  if (channel !== 'stable' && channel !== 'canary') {
    throw new Error(`Unsupported release channel: ${channel}`)
  }
  if (!VERSION_RE.test(version)) throw new Error(`Invalid version: ${version}`)
  if (!PLATFORMS.some((entry) => entry.platform === platform && entry.arch === arch)) {
    throw new Error(`Unsupported release target: ${platform}-${arch}`)
  }

  const prefix = `${channel}-${platform}-${arch}`
  const suffix = channel === 'canary' ? '-canary' : ''
  const update = `${prefix}-update.json`

  if (platform === 'macos') {
    const base = `${prefix}-KIESTUDIO${suffix}`
    return [`${base}.dmg`, `${base}.app.tar.zst`, update]
  }
  if (platform === 'win') {
    return [
      `${prefix}-KIESTUDIO-Setup.exe`,
      `${prefix}-KIESTUDIO-Setup${suffix}.zip`,
      `${prefix}-KIESTUDIO${suffix}.tar.zst`,
      update,
    ]
  }
  return [
    `${prefix}-KIESTUDIO-${version}.deb`,
    `${prefix}-KIESTUDIO${suffix}-Setup.tar.gz`,
    `${prefix}-KIESTUDIO${suffix}.tar.zst`,
    update,
  ]
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function listFiles(directory) {
  if (!existsSync(directory)) throw new Error(`Artifact directory not found: ${directory}`)
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort()
}

function assertSameNames(actual, expected, label) {
  const actualSorted = [...actual].sort()
  const expectedSorted = [...expected].sort()
  if (JSON.stringify(actualSorted) !== JSON.stringify(expectedSorted)) {
    throw new Error(
      `${label} mismatch: expected [${expectedSorted.join(', ')}], got [${actualSorted.join(', ')}]`,
    )
  }
}

function assertMetadata(input) {
  if (!COMMIT_RE.test(input.commit)) throw new Error(`Invalid commit SHA: ${input.commit}`)
  if (!CATALOG_SHA_RE.test(input.catalogSha256)) {
    throw new Error(`Invalid catalog SHA-256: ${input.catalogSha256}`)
  }
  if (input.channel === 'stable') {
    if (input.tag !== `v${input.version}`) throw new Error('Stable tag/version mismatch')
  } else if (input.channel === 'canary') {
    if (!new RegExp(`^v${input.version.replaceAll('.', '\\.')}-(?:canary|beta|rc)(?:\\.\\d+)?$`).test(input.tag)) {
      throw new Error('Canary tag/version mismatch')
    }
  } else {
    throw new Error(`Unsupported release channel: ${input.channel}`)
  }
}

export function createManifest(input) {
  assertMetadata(input)
  if (input.smoke !== 'passed' && input.smoke !== 'not-applicable') {
    throw new Error(`Invalid smoke result: ${input.smoke}`)
  }
  if (input.platform === 'macos' && input.smoke !== 'passed') {
    throw new Error('macOS manifests require a passed smoke test')
  }
  if (input.platform !== 'macos' && input.smoke !== 'not-applicable') {
    throw new Error('Non-macOS manifests must use not-applicable smoke result')
  }

  const directory = resolve(input.artifacts)
  const expected = expectedArtifacts(input)
  const actual = listFiles(directory).filter(
    (name) => !name.endsWith('-manifest.json') && name !== 'SHA256SUMS',
  )
  assertSameNames(actual, expected, `${input.platform}-${input.arch} artifacts`)

  const artifacts = expected.map((name) => {
    const bytes = readFileSync(join(directory, name))
    if (bytes.length === 0) throw new Error(`Artifact is empty: ${name}`)
    return { name, size: bytes.length, sha256: sha256(bytes) }
  })
  const manifest = {
    schemaVersion: 1,
    tag: input.tag,
    commit: input.commit,
    version: input.version,
    channel: input.channel,
    platform: input.platform,
    arch: input.arch,
    catalogSha256: input.catalogSha256,
    smokeResult: input.smoke,
    artifacts,
  }
  const manifestPath = join(directory, `${input.platform}-${input.arch}-manifest.json`)
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
  return manifest
}

function readManifest(path) {
  let value
  try {
    value = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    throw new Error(`Unable to read manifest ${path}: ${error instanceof Error ? error.message : error}`)
  }
  if (typeof value !== 'object' || value === null || value.schemaVersion !== 1) {
    throw new Error(`Invalid manifest: ${path}`)
  }
  return value
}

export function verifyManifests(input) {
  assertMetadata(input)
  const directory = resolve(input.artifacts)
  const manifestNames = PLATFORMS.map(({ platform, arch }) => `${platform}-${arch}-manifest.json`)
  const files = listFiles(directory)
  assertSameNames(
    files.filter((name) => name.endsWith('-manifest.json')),
    manifestNames,
    'Platform manifests',
  )

  const assets = new Map()
  for (const target of PLATFORMS) {
    const manifestPath = join(directory, `${target.platform}-${target.arch}-manifest.json`)
    const manifest = readManifest(manifestPath)
    for (const key of ['tag', 'commit', 'version', 'channel', 'catalogSha256']) {
      if (manifest[key] !== input[key]) {
        throw new Error(`${basename(manifestPath)} has mismatched ${key}`)
      }
    }
    if (manifest.platform !== target.platform || manifest.arch !== target.arch) {
      throw new Error(`${basename(manifestPath)} has mismatched target`)
    }
    const expectedSmoke = target.platform === 'macos' ? 'passed' : 'not-applicable'
    if (manifest.smokeResult !== expectedSmoke) {
      throw new Error(`${basename(manifestPath)} has invalid smoke result`)
    }

    const expected = expectedArtifacts({ ...input, ...target })
    if (!Array.isArray(manifest.artifacts)) {
      throw new Error(`${basename(manifestPath)} artifacts must be an array`)
    }
    assertSameNames(manifest.artifacts.map((asset) => asset.name), expected, basename(manifestPath))

    for (const asset of manifest.artifacts) {
      if (assets.has(asset.name)) throw new Error(`Duplicate release asset: ${asset.name}`)
      assets.set(asset.name, asset)
      const path = join(directory, asset.name)
      if (!existsSync(path)) throw new Error(`Missing release asset: ${asset.name}`)
      const bytes = readFileSync(path)
      if (!Number.isSafeInteger(asset.size) || asset.size <= 0 || statSync(path).size !== asset.size) {
        throw new Error(`Artifact size mismatch: ${asset.name}`)
      }
      if (sha256(bytes) !== asset.sha256) throw new Error(`Artifact checksum mismatch: ${asset.name}`)
    }

    const updateName = `${input.channel}-${target.platform}-${target.arch}-update.json`
    const update = JSON.parse(readFileSync(join(directory, updateName), 'utf8'))
    if (update.version !== input.version || update.platform !== target.platform || update.arch !== target.arch) {
      throw new Error(`Update metadata mismatch: ${updateName}`)
    }
  }

  const expectedFiles = [...assets.keys(), ...manifestNames].sort()
  assertSameNames(files.filter((name) => name !== 'SHA256SUMS'), expectedFiles, 'Release files')
  if (files.some((name) => name.endsWith('.patch'))) {
    throw new Error('Differential patches are disabled for this release')
  }

  const checksumLines = [...assets.keys(), ...manifestNames].sort().map((name) => {
    const bytes = readFileSync(join(directory, name))
    return `${sha256(bytes)}  ${name}`
  })
  const checksumPath = join(directory, 'SHA256SUMS')
  writeFileSync(checksumPath, `${checksumLines.join('\n')}\n`)
  return { ok: true, assetCount: assets.size, checksumFile: checksumPath }
}

function parseOptions(argv, allowed) {
  const options = new Map()
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]
    if (!argument.startsWith('--') || !allowed.includes(argument)) {
      throw new Error(`Unknown argument: ${argument}`)
    }
    if (options.has(argument)) throw new Error(`Duplicate argument: ${argument}`)
    const value = argv[++index]
    if (!value || value.startsWith('--')) throw new Error(`Missing value for ${argument}`)
    options.set(argument, value)
  }
  return options
}

function required(options, name) {
  const value = options.get(name)
  if (!value) throw new Error(`Missing required option ${name}`)
  return value
}

function commonInput(options) {
  return {
    tag: required(options, '--tag'),
    commit: required(options, '--commit'),
    version: required(options, '--version'),
    channel: required(options, '--channel'),
    catalogSha256: required(options, '--catalog-sha'),
    artifacts: required(options, '--artifacts'),
  }
}

function main(argv) {
  const [command, ...args] = argv
  if (command === 'create') {
    const options = parseOptions(args, [
      '--tag', '--commit', '--version', '--channel', '--platform', '--arch',
      '--catalog-sha', '--smoke', '--artifacts',
    ])
    const manifest = createManifest({
      ...commonInput(options),
      platform: required(options, '--platform'),
      arch: required(options, '--arch'),
      smoke: required(options, '--smoke'),
    })
    console.log(JSON.stringify({ ok: true, manifest: `${manifest.platform}-${manifest.arch}-manifest.json` }))
    return
  }
  if (command === 'verify') {
    const options = parseOptions(args, [
      '--tag', '--commit', '--version', '--channel', '--catalog-sha', '--artifacts',
    ])
    console.log(JSON.stringify(verifyManifests(commonInput(options))))
    return
  }
  throw new Error('Usage: release-manifest.mjs <create|verify> [options]')
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(`release-manifest: ${error instanceof Error ? error.message : error}`)
    process.exitCode = 1
  }
}
