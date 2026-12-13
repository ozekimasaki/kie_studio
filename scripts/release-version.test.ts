import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  catalogReleaseEligible,
  findStableTagForCommit,
  nextStableVersion,
  parseReleaseTag,
  syncVersionFiles,
} from './release-version.ts'
import type { CatalogReleasePullRequest } from './release-version.ts'

const tempDirs: string[] = []

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'kie-release-version-'))
  tempDirs.push(directory)
  return directory
}

afterEach(() => {
  for (const directory of tempDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('parseReleaseTag', () => {
  it('parses stable and prerelease tags', () => {
    expect(parseReleaseTag('v1.0.22')).toEqual({
      tag: 'v1.0.22',
      version: '1.0.22',
      channel: 'stable',
      prerelease: false,
    })
    expect(parseReleaseTag('v1.0.24-canary.2')).toEqual({
      tag: 'v1.0.24-canary.2',
      version: '1.0.24',
      channel: 'canary',
      prerelease: true,
    })
    expect(parseReleaseTag('v2.3.4-beta')?.prerelease).toBe(true)
    expect(parseReleaseTag('v2.3.4-rc.10')?.channel).toBe('canary')
  })

  it.each([
    '1.0.22',
    'v1.0',
    'v1.0.22-alpha',
    'v1.0.22-canary.',
    'v1.0.22-canary.01',
    'v01.0.22',
    'v1.0.22.1',
    'v1.0.22-canary-extra',
  ])('rejects invalid tag %s', (tag) => {
    expect(parseReleaseTag(tag)).toBeNull()
  })
})

describe('nextStableVersion', () => {
  it('increments the patch of the maximum stable or prerelease core', () => {
    expect(nextStableVersion(['v1.0.22', 'v1.0.23-canary', 'v1.0.24-canary'])).toBe(
      '1.0.25',
    )
    expect(nextStableVersion(['v1.0.9', 'v1.0.10', 'invalid'])).toBe('1.0.11')
    expect(nextStableVersion(['v2.0.0-rc.1'])).toBe('2.0.1')
  })

  it('starts at 0.0.1 when no valid tags exist', () => {
    expect(nextStableVersion(['nightly', 'v1.0.0-alpha'])).toBe('0.0.1')
  })
})

describe('findStableTagForCommit', () => {
  const commit = 'a'.repeat(40)

  it('reuses only the highest stable tag whose peeled commit matches', () => {
    expect(
      findStableTagForCommit(
        [
          { tag: 'v1.0.22', commit },
          { tag: 'v1.0.23-canary', commit },
          { tag: 'v1.0.21', commit },
          { tag: 'v1.0.24', commit: 'b'.repeat(40) },
        ],
        commit,
      ),
    ).toBe('v1.0.22')
  })

  it('returns null for an empty or unmatched commit', () => {
    expect(findStableTagForCommit([{ tag: 'v1.0.22', commit }], '')).toBeNull()
    expect(findStableTagForCommit([{ tag: 'v1.0.22', commit }], 'c'.repeat(40))).toBeNull()
  })
})

describe('catalogReleaseEligible', () => {
  const eligible: CatalogReleasePullRequest = {
    merged: true,
    baseRefName: 'main',
    isCrossRepository: false,
    files: [{ path: 'src/data/catalog.json' }],
    labels: [{ name: 'low-risk' }],
    mergeCommit: { oid: 'd'.repeat(40) },
  }

  it('accepts a merged same-repository low-risk catalog-only PR', () => {
    expect(catalogReleaseEligible(eligible)).toBe(true)
  })

  it.each<[string, CatalogReleasePullRequest]>([
    ['unmerged', { ...eligible, merged: false }],
    ['wrong base', { ...eligible, baseRefName: 'develop' }],
    ['fork', { ...eligible, isCrossRepository: true }],
    ['extra file', { ...eligible, files: [...eligible.files, { path: 'README.md' }] }],
    ['wrong file', { ...eligible, files: [{ path: 'src/App.tsx' }] }],
    ['missing label', { ...eligible, labels: [] }],
    ['missing merge SHA', { ...eligible, mergeCommit: { oid: '' } }],
  ])('rejects %s', (_name, pr) => {
    expect(catalogReleaseEligible(pr)).toBe(false)
  })
})

describe('syncVersionFiles', () => {
  function writeVersionFixture(root: string): void {
    writeFileSync(
      join(root, 'package.json'),
      `{
    "name": "fixture",
    "version": "1.0.22",
    "dependencies": {"example": "1.0.22"}
}
`,
    )
    writeFileSync(
      join(root, 'package-lock.json'),
      `{
  "name": "fixture",
  "version": "1.0.22",
  "packages": {
    "": {"version": "1.0.22", "dependencies": {"example": "1.0.22"}},
    "node_modules/example": {"version": "1.0.22"}
  }
}
`,
    )
    writeFileSync(
      join(root, 'electrobun.config.ts'),
      `export default {
  app: {
    name: 'KIE STUDIO',
    version: '1.0.22'
  },
  build: { version: 'untouched' }
}
`,
    )
  }

  it('updates only the root package, lock root, and app version', () => {
    const root = tempDir()
    writeVersionFixture(root)

    expect(syncVersionFiles(root, '1.0.25')).toEqual([
      join(root, 'package.json'),
      join(root, 'package-lock.json'),
      join(root, 'electrobun.config.ts'),
    ])
    expect(readFileSync(join(root, 'package.json'), 'utf8')).toBe(
      `{
    "name": "fixture",
    "version": "1.0.25",
    "dependencies": {"example": "1.0.22"}
}
`,
    )
    expect(readFileSync(join(root, 'package-lock.json'), 'utf8')).toBe(
      `{
  "name": "fixture",
  "version": "1.0.25",
  "packages": {
    "": {"version": "1.0.25", "dependencies": {"example": "1.0.22"}},
    "node_modules/example": {"version": "1.0.22"}
  }
}
`,
    )
    expect(readFileSync(join(root, 'electrobun.config.ts'), 'utf8')).toBe(
      `export default {
  app: {
    name: 'KIE STUDIO',
    version: '1.0.25'
  },
  build: { version: 'untouched' }
}
`,
    )
  })

  it('rejects ambiguous root versions before writing any file', () => {
    const root = tempDir()
    writeVersionFixture(root)
    const packagePath = join(root, 'package.json')
    const original = `{"version":"1.0.22","version":"1.0.23"}`
    writeFileSync(packagePath, original)

    expect(() => syncVersionFiles(root, '1.0.25')).toThrow(/Ambiguous JSON value/)
    expect(readFileSync(packagePath, 'utf8')).toBe(original)
    expect(readFileSync(join(root, 'package-lock.json'), 'utf8')).toContain(
      '"version": "1.0.22"',
    )
  })

  it('rejects a missing app version', () => {
    const root = tempDir()
    writeVersionFixture(root)
    writeFileSync(join(root, 'electrobun.config.ts'), 'export default { app: { name: "KIE" } }\n')

    expect(() => syncVersionFiles(root, '1.0.25')).toThrow(/app.version/)
  })

  it('rejects a non-core version', () => {
    expect(() => syncVersionFiles(tempDir(), '1.0.25-canary')).toThrow(/Invalid version core/)
  })
})
