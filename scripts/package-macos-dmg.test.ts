import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  artifactNames,
  findExtractedApp,
  isMachOFile,
  parseContext,
  platformPrefix,
  signingTargets,
  validateArchive,
} from './package-macos-dmg.ts'

const tempDirectories: string[] = []

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'kie-package-macos-'))
  tempDirectories.push(directory)
  return directory
}

function writeMachO(path: string, magic: string): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, Buffer.from(magic, 'hex'))
}

afterEach(() => {
  for (const directory of tempDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('parseContext', () => {
  const valid = {
    ELECTROBUN_OS: 'macos',
    ELECTROBUN_BUILD_ENV: 'stable',
    ELECTROBUN_ARCH: 'arm64',
    ELECTROBUN_APP_NAME: 'KIESTUDIO',
    ELECTROBUN_ARTIFACT_DIR: '/repo/artifacts',
    ELECTROBUN_BUILD_DIR: '/repo/build/stable-macos-arm64',
  }

  it('parses macOS release builds', () => {
    expect(parseContext(valid)).toEqual({
      buildEnv: 'stable',
      arch: 'arm64',
      appFileName: 'KIESTUDIO',
      artifactDir: '/repo/artifacts',
      buildDir: '/repo/build/stable-macos-arm64',
    })
  })

  it.each([
    ['win', { ...valid, ELECTROBUN_OS: 'win' }],
    ['dev', { ...valid, ELECTROBUN_BUILD_ENV: 'dev' }],
  ])('skips %s packaging', (_label, env) => {
    expect(parseContext(env)).toBeNull()
  })

  it('rejects unknown architecture', () => {
    expect(() => parseContext({ ...valid, ELECTROBUN_ARCH: 'wasm' })).toThrow(/architecture/)
  })

  it('creates stable and canary artifact names', () => {
    const stable = parseContext(valid)!
    expect(platformPrefix(stable)).toBe('stable-macos-arm64')
    expect(artifactNames(stable)).toEqual({
      archive: '/repo/artifacts/stable-macos-arm64-KIESTUDIO.app.tar.zst',
      dmg: '/repo/artifacts/stable-macos-arm64-KIESTUDIO.dmg',
      update: '/repo/artifacts/stable-macos-arm64-update.json',
    })

    const canary = parseContext({
      ...valid,
      ELECTROBUN_BUILD_ENV: 'canary',
      ELECTROBUN_ARCH: 'x64',
      ELECTROBUN_APP_NAME: 'KIESTUDIO-canary',
    })!
    expect(artifactNames(canary).dmg).toBe('/repo/artifacts/canary-macos-x64-KIESTUDIO-canary.dmg')
  })
})

describe('Mach-O detection', () => {
  it('recognizes Mach-O and fat headers', () => {
    const dir = tempDir()
    const cases = [
      ['64-le', 'cffaedfe'],
      ['64-be', 'feedfacf'],
      ['fat', 'cafebabe'],
    ] as const

    for (const [label, magic] of cases) {
      const path = join(dir, `${label}.bin`)
      writeMachO(path, magic)
      expect(isMachOFile(path)).toBe(true)
    }

    const text = join(dir, 'text.txt')
    mkdirSync(dirnameFor(text), { recursive: true })
    writeFileSync(text, 'not macho')
    expect(isMachOFile(text)).toBe(false)
  })
})

describe('signingTargets', () => {
  it('signs binaries and nested helper bundles before the app bundle', () => {
    const root = join(tempDir(), 'KIE STUDIO.app')
    const executable = join(root, 'Contents', 'MacOS', 'KIE STUDIO')
    const helperExecutable = join(root, 'Contents', 'Frameworks', 'Helper.app', 'Contents', 'MacOS', 'Helper')
    writeMachO(executable, 'cffaedfe')
    writeMachO(helperExecutable, 'cffaedfe')
    writeFileSync(join(root, 'Contents', 'Info.plist'), '<plist />')

    const targets = signingTargets(root)
    expect(targets.map((target) => target.path)).toEqual([
      executable,
      helperExecutable,
      join(root, 'Contents', 'Frameworks', 'Helper.app'),
      root,
    ])
  })
})

describe('archive validation', () => {
  it('accepts a single app bundle root', () => {
    const root = tempDir()
    const content = join(root, 'KIE STUDIO.app', 'Contents')
    mkdirSync(content, { recursive: true })
    writeFileSync(join(content, 'Info.plist'), '<plist />')

    const tarPath = join(root, 'app.tar')
    const tar = spawnSync('tar', ['-cf', tarPath, '-C', root, 'KIE STUDIO.app'], { stdio: 'inherit' })
    expect(tar.status).toBe(0)
    expect(validateArchive(tarPath)).toBe('KIE STUDIO.app')
  })

  it('rejects an archive without a single .app root', () => {
    const dir = tempDir()
    mkdirSync(join(dir, 'payload'), { recursive: true })
    writeFileSync(join(dir, 'payload', 'app.bin'), 'binary')
    const tar = spawnSync('tar', ['-cf', join(dir, 'unsafe.tar'), '-C', dir, 'payload'], { stdio: 'inherit' })
    expect(tar.status).toBe(0)
    expect(() => validateArchive(join(dir, 'unsafe.tar'))).toThrow(/not a \.app bundle/)
  })
})

describe('findExtractedApp', () => {
  it('finds the single extracted bundle', () => {
    const dir = tempDir()
    const app = join(dir, 'KIE STUDIO.app')
    mkdirSync(join(app, 'Contents'), { recursive: true })
    writeFileSync(join(app, 'Contents', 'Info.plist'), '<plist />')
    expect(findExtractedApp(dir)).toBe(app)
  })

  it('rejects missing or multiple bundles', () => {
    expect(() => findExtractedApp(tempDir())).toThrow(/exactly one/)
  })
})

function dirnameFor(path: string): string {
  return path.slice(0, path.lastIndexOf('/'))
}
