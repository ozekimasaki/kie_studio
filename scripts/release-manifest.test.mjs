import { createHash } from 'node:crypto'
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createManifest,
  expectedArtifacts,
  verifyManifests,
} from './release-manifest.mjs'

const tempDirs = []
const metadata = {
  tag: 'v1.0.25',
  commit: 'a'.repeat(40),
  version: '1.0.25',
  channel: 'stable',
  catalogSha256: 'b'.repeat(64),
}
const targets = [
  { platform: 'macos', arch: 'arm64' },
  { platform: 'macos', arch: 'x64' },
  { platform: 'win', arch: 'x64' },
  { platform: 'linux', arch: 'x64' },
]

function tempDir() {
  const directory = mkdtempSync(join(tmpdir(), 'kie-release-manifest-'))
  tempDirs.push(directory)
  return directory
}

function platformDir(target, overrides = {}) {
  const directory = tempDir()
  const input = { ...metadata, ...target, ...overrides }
  for (const name of expectedArtifacts(input)) {
    if (name.endsWith('-update.json')) {
      writeFileSync(
        join(directory, name),
        JSON.stringify({ version: input.version, platform: input.platform, arch: input.arch }),
      )
    } else {
      writeFileSync(join(directory, name), `fixture:${name}`)
    }
  }
  createManifest({
    ...input,
    smoke: input.platform === 'macos' ? 'passed' : 'not-applicable',
    artifacts: directory,
  })
  return directory
}

function mergedArtifacts(overrides = {}) {
  const merged = tempDir()
  for (const target of targets) {
    const directory = platformDir(target, overrides)
    for (const name of readdirSync(directory)) {
      cpSync(join(directory, name), join(merged, name))
    }
  }
  return merged
}

afterEach(() => {
  for (const directory of tempDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('expectedArtifacts', () => {
  it('uses the existing stable names', () => {
    expect(expectedArtifacts({ ...metadata, platform: 'macos', arch: 'arm64' })).toEqual([
      'stable-macos-arm64-KIESTUDIO.dmg',
      'stable-macos-arm64-KIESTUDIO.app.tar.zst',
      'stable-macos-arm64-update.json',
    ])
    expect(expectedArtifacts({ ...metadata, platform: 'win', arch: 'x64' })).toEqual([
      'stable-win-x64-KIESTUDIO-Setup.exe',
      'stable-win-x64-KIESTUDIO-Setup.zip',
      'stable-win-x64-KIESTUDIO.tar.zst',
      'stable-win-x64-update.json',
    ])
    expect(expectedArtifacts({ ...metadata, platform: 'linux', arch: 'x64' })).toEqual([
      'stable-linux-x64-KIESTUDIO-1.0.25.deb',
      'stable-linux-x64-KIESTUDIO-Setup.tar.gz',
      'stable-linux-x64-KIESTUDIO.tar.zst',
      'stable-linux-x64-update.json',
    ])
  })

  it('uses canary suffixes where the existing release does', () => {
    const input = { ...metadata, tag: 'v1.0.25-canary', channel: 'canary' }
    expect(expectedArtifacts({ ...input, platform: 'macos', arch: 'x64' })).toEqual([
      'canary-macos-x64-KIESTUDIO-canary.dmg',
      'canary-macos-x64-KIESTUDIO-canary.app.tar.zst',
      'canary-macos-x64-update.json',
    ])
    expect(expectedArtifacts({ ...input, platform: 'win', arch: 'x64' })).toContain(
      'canary-win-x64-KIESTUDIO-Setup-canary.zip',
    )
    expect(expectedArtifacts({ ...input, platform: 'linux', arch: 'x64' })).toContain(
      'canary-linux-x64-KIESTUDIO-canary-Setup.tar.gz',
    )
  })
})

describe('release manifests', () => {
  it('verifies four platforms and writes checksums', () => {
    const artifacts = mergedArtifacts()
    const result = verifyManifests({ ...metadata, artifacts })
    expect(result.ok).toBe(true)
    expect(result.assetCount).toBe(14)
    const checksums = readFileSync(result.checksumFile, 'utf8')
    expect(checksums).toContain('stable-macos-arm64-KIESTUDIO.dmg')
    expect(checksums).toContain('macos-x64-manifest.json')
  })

  it('rejects a missing platform manifest', () => {
    const artifacts = mergedArtifacts()
    rmSync(join(artifacts, 'linux-x64-manifest.json'))
    expect(() => verifyManifests({ ...metadata, artifacts })).toThrow(/Platform manifests/)
  })

  it('rejects a missing asset', () => {
    const artifacts = mergedArtifacts()
    rmSync(join(artifacts, 'stable-macos-arm64-KIESTUDIO.dmg'))
    expect(() => verifyManifests({ ...metadata, artifacts })).toThrow(/Missing release asset/)
  })

  it('rejects a checksum mismatch', () => {
    const artifacts = mergedArtifacts()
    const path = join(artifacts, 'stable-macos-arm64-KIESTUDIO.dmg')
    writeFileSync(path, Buffer.alloc(readFileSync(path).length, 0x78))
    expect(() => verifyManifests({ ...metadata, artifacts })).toThrow(/checksum mismatch/)
  })

  it('rejects mismatched manifest metadata', () => {
    const artifacts = mergedArtifacts()
    const path = join(artifacts, 'macos-arm64-manifest.json')
    const manifest = JSON.parse(readFileSync(path, 'utf8'))
    manifest.catalogSha256 = 'c'.repeat(64)
    writeFileSync(path, JSON.stringify(manifest))
    expect(() => verifyManifests({ ...metadata, artifacts })).toThrow(/catalogSha256/)
  })

  it('rejects a failed macOS smoke result', () => {
    const artifacts = mergedArtifacts()
    const path = join(artifacts, 'macos-arm64-manifest.json')
    const manifest = JSON.parse(readFileSync(path, 'utf8'))
    manifest.smokeResult = 'failed'
    writeFileSync(path, JSON.stringify(manifest))
    expect(() => verifyManifests({ ...metadata, artifacts })).toThrow(/smoke result/)
  })

  it('rejects wrong updater metadata', () => {
    const artifacts = mergedArtifacts()
    const updatePath = join(artifacts, 'stable-macos-arm64-update.json')
    const bytes = Buffer.from(JSON.stringify({ version: '1.0.24', platform: 'macos', arch: 'arm64' }))
    writeFileSync(updatePath, bytes)
    const manifestPath = join(artifacts, 'macos-arm64-manifest.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    const asset = manifest.artifacts.find((entry) => entry.name === 'stable-macos-arm64-update.json')
    asset.size = bytes.length
    asset.sha256 = createHash('sha256').update(bytes).digest('hex')
    writeFileSync(manifestPath, JSON.stringify(manifest))
    expect(() => verifyManifests({ ...metadata, artifacts })).toThrow(/Update metadata mismatch/)
  })

  it('rejects differential patches', () => {
    const artifacts = mergedArtifacts()
    writeFileSync(join(artifacts, 'stable-macos-arm64-abc.patch'), 'patch')
    expect(() => verifyManifests({ ...metadata, artifacts })).toThrow()
  })

  it('rejects duplicate asset entries', () => {
    const artifacts = mergedArtifacts()
    const path = join(artifacts, 'macos-arm64-manifest.json')
    const manifest = JSON.parse(readFileSync(path, 'utf8'))
    manifest.artifacts.push(manifest.artifacts[0])
    writeFileSync(path, JSON.stringify(manifest))
    expect(() => verifyManifests({ ...metadata, artifacts })).toThrow()
  })

  it('requires macOS smoke success when creating a manifest', () => {
    const target = targets[0]
    const directory = tempDir()
    const input = { ...metadata, ...target }
    for (const name of expectedArtifacts(input)) {
      writeFileSync(join(directory, name), name.endsWith('-update.json') ? JSON.stringify({
        version: input.version,
        platform: input.platform,
        arch: input.arch,
      }) : name)
    }
    expect(() => createManifest({ ...input, smoke: 'not-applicable', artifacts: directory })).toThrow(
      /passed smoke test/,
    )
  })
})
