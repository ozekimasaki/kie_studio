import { spawnSync } from 'node:child_process'
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'

export interface DmgContext {
  buildEnv: 'stable' | 'canary'
  arch: 'arm64' | 'x64'
  appFileName: string
  artifactDir: string
  buildDir: string
}

export interface ArtifactNames {
  archive: string
  dmg: string
  update: string
}

export interface SigningTarget {
  path: string
  kind: 'binary' | 'bundle'
}

interface WalkResult {
  files: string[]
  directories: string[]
}

const MACHO_MAGICS = new Set([
  'cefaedfe',
  'feedface',
  'cffaedfe',
  'feedfacf',
  'cafebabe',
  'bebafeca',
])
const MAX_WALK_DEPTH = 40

function run(command: string, args: string[], cwd?: string): void {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit', env: process.env })
  if (result.error) throw result.error
  if (result.signal) throw new Error(`${command} terminated by ${result.signal}`)
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed with exit code ${result.status}`)
  }
}

function capture(command: string, args: string[]): string {
  const result = spawnSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: process.env })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} failed: ${result.stderr.trim() || `exit code ${result.status}`}`)
  return result.stdout.trim()
}

export function parseContext(env: NodeJS.ProcessEnv = process.env): DmgContext | null {
  const buildEnv = env.ELECTROBUN_BUILD_ENV
  const targetOs = env.ELECTROBUN_OS
  const arch = env.ELECTROBUN_ARCH
  const appFileName = env.ELECTROBUN_APP_NAME
  const artifactDir = env.ELECTROBUN_ARTIFACT_DIR
  const buildDir = env.ELECTROBUN_BUILD_DIR

  if (targetOs !== 'macos' || (buildEnv !== 'stable' && buildEnv !== 'canary')) return null
  if (arch !== 'arm64' && arch !== 'x64') {
    throw new Error(`Unsupported macOS architecture for DMG packaging: ${arch ?? 'missing'}`)
  }
  if (!appFileName || !artifactDir || !buildDir) {
    throw new Error('Missing required Electrobun postPackage environment variables')
  }

  return {
    buildEnv,
    arch,
    appFileName,
    artifactDir: resolve(artifactDir),
    buildDir: resolve(buildDir),
  }
}

export function platformPrefix(ctx: DmgContext): string {
  return `${ctx.buildEnv}-macos-${ctx.arch}`
}

export function artifactNames(ctx: DmgContext): ArtifactNames {
  const prefix = platformPrefix(ctx)
  return {
    archive: join(ctx.artifactDir, `${prefix}-${ctx.appFileName}.app.tar.zst`),
    dmg: join(ctx.artifactDir, `${prefix}-${ctx.appFileName}.dmg`),
    update: join(ctx.artifactDir, `${prefix}-update.json`),
  }
}

function firstBytes(path: string, length: number): Buffer {
  const fd = openSync(path, 'r')
  try {
    const buffer = Buffer.alloc(length)
    return buffer.subarray(0, readSync(fd, buffer, 0, length, 0))
  } finally {
    closeSync(fd)
  }
}

export function isMachOFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false
    const header = firstBytes(path, 4)
    return header.length === 4 && MACHO_MAGICS.has(header.toString('hex'))
  } catch {
    return false
  }
}

export function walkBundle(root: string, current = root, depth = 0, result: WalkResult = { files: [], directories: [] }): WalkResult {
  if (depth > MAX_WALK_DEPTH) throw new Error(`Bundle directory nesting exceeds ${MAX_WALK_DEPTH}: ${root}`)
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const path = join(current, entry.name)
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) {
      result.directories.push(path)
      walkBundle(root, path, depth + 1, result)
    } else if (entry.isFile()) {
      result.files.push(path)
    }
  }
  return result
}

function bundleRoots(appPath: string): string[] {
  return walkBundle(appPath).directories
    .filter((path) => path !== appPath && (path.endsWith('.app') || path.endsWith('.framework')))
}

export function signingTargets(appPath: string): SigningTarget[] {
  const walk = walkBundle(appPath)
  const depth = (path: string) => path.split('/').length
  const binaries: SigningTarget[] = walk.files
    .filter((path) => isMachOFile(path))
    .sort((a, b) => depth(a) - depth(b))
    .map((path) => ({ path, kind: 'binary' }))
  const bundles: SigningTarget[] = bundleRoots(appPath)
    .sort((a, b) => depth(b) - depth(a))
    .map((path) => ({ path, kind: 'bundle' }))

  return [...binaries, ...bundles, { path: appPath, kind: 'bundle' }]
}

function entitlementsPath(ctx: DmgContext): string | null {
  const explicit = process.env.ELECTROBUN_ENTITLEMENTS_PATH
  if (explicit) {
    const resolved = resolve(explicit)
    if (!existsSync(resolved)) throw new Error(`Entitlements file not found: ${resolved}`)
    return resolved
  }

  const adjacent = join(ctx.buildDir, 'entitlements.plist')
  return existsSync(adjacent) ? adjacent : null
}

function isAlreadySigned(path: string): boolean {
  const result = spawnSync('codesign', ['-d', path], {
    stdio: 'ignore',
    env: process.env,
  })
  return result.status === 0
}

function signTarget(target: SigningTarget, identity: string, entitlements: string | null): void {
  // Nested Mach-O files (e.g. Electrobun's pre-signed bun) carry a cdhash-anchored
  // designated requirement; preserving it across an ad-hoc re-sign invalidates the
  // bundle seal. Binaries keep entitlements only; bundle roots keep full metadata.
  const args = ['--force', '--sign', identity]
  // macOS 26's codesign rejects --preserve-metadata outright when the input has
  // no existing signature; unsigned targets (Electrobun skips its own signing)
  // must be signed fresh.
  if (isAlreadySigned(target.path)) {
    const preserved =
      target.kind === 'binary' ? 'entitlements' : 'entitlements,requirements,flags,runtime'
    args.push(`--preserve-metadata=${preserved}`)
  }
  if (entitlements && target.kind === 'bundle') args.push('--entitlements', entitlements)
  if (process.env.ELECTROBUN_HARDENED_RUNTIME === '1' && target.kind === 'bundle') args.push('--options', 'runtime')
  args.push(target.path)
  run('codesign', args)
}

export function signApp(appPath: string, ctx: DmgContext): void {
  const identity = process.env.ELECTROBUN_CODESIGN_IDENTITY ?? '-'
  const entitlements = entitlementsPath(ctx)
  for (const target of signingTargets(appPath)) signTarget(target, identity, entitlements)
  run('codesign', ['--verify', '--strict', '--verbose=2', appPath])
}

export function validateArchive(tarPath: string): string {
  const output = capture('tar', ['-tf', tarPath])
  const entries = output.split('\n').filter(Boolean)
  if (entries.length === 0) throw new Error('Electrobun macOS archive is empty')

  const roots = new Set(entries.map((entry) => entry.split('/')[0]))
  if (roots.size !== 1) throw new Error(`Expected one bundle root in archive, found ${roots.size}`)
  const appRoot = [...roots][0]
  if (!appRoot || !appRoot.endsWith('.app')) throw new Error(`Archive root is not a .app bundle: ${appRoot}`)

  for (const entry of entries) {
    const normalized = entry.replace(/^\.\//, '')
    if (normalized.startsWith('/') || normalized.split('/').includes('..')) {
      throw new Error(`Unsafe archive entry: ${entry}`)
    }
  }
  return appRoot
}

export function findExtractedApp(extractDir: string): string {
  const appPaths = readdirSync(extractDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.endsWith('.app'))
    .map((entry) => join(extractDir, entry.name))
  if (appPaths.length !== 1) throw new Error(`Expected exactly one extracted app bundle, found ${appPaths.length}`)
  if (!existsSync(join(appPaths[0]!, 'Contents', 'Info.plist'))) {
    throw new Error(`Extracted bundle has no Info.plist: ${appPaths[0]}`)
  }
  return appPaths[0]!
}

function readPlistName(appPath: string): string {
  const plist = join(appPath, 'Contents', 'Info.plist')
  for (const key of ['CFBundleDisplayName', 'CFBundleName']) {
    try {
      const value = capture('plutil', ['-extract', key, 'raw', plist])
      if (value) return value
    } catch {
      continue
    }
  }
  return basename(appPath, '.app')
}

export function dmgVolumeName(appPath: string, buildEnv: string): string {
  let base = readPlistName(appPath)
  const suffix = `-${buildEnv}`
  if (base.endsWith(suffix)) base = base.slice(0, -suffix.length)
  base = base.replace(/[^a-zA-Z0-9 ]/g, '').trim() || 'Application'
  return buildEnv === 'stable' ? base : `${base}-${buildEnv}`
}

function ensureDirectory(path: string): void {
  mkdirSync(path, { recursive: true })
}

function makeWorkDirectory(baseDir: string, label: string): string {
  ensureDirectory(baseDir)
  return mkdtempSync(join(baseDir, `.kie-${label}-`))
}

export function packageMacOsDmg(env: NodeJS.ProcessEnv = process.env): void {
  const ctx = parseContext(env)
  if (!ctx) return

  const paths = artifactNames(ctx)
  if (!existsSync(paths.archive)) throw new Error(`Expected Electrobun archive not found: ${paths.archive}`)
  if (!existsSync(paths.update)) throw new Error(`Expected update manifest not found: ${paths.update}`)

  const workDir = mkdtempSync(join(tmpdir(), 'kie-macos-dmg-'))
  const packageTempDir = makeWorkDirectory(ctx.artifactDir, 'package')
  try {
    const tarPath = join(workDir, 'app.tar')
    const extractDir = join(workDir, 'extract')
    ensureDirectory(extractDir)

    run('zstd', ['-d', '-q', '-f', paths.archive, '-o', tarPath])
    validateArchive(tarPath)
    run('tar', ['-xp', '-f', tarPath, '-C', extractDir])

    const appPath = findExtractedApp(extractDir)
    signApp(appPath, ctx)

    const signedTarPath = join(workDir, 'signed-app.tar')
    run('tar', ['-cf', signedTarPath, '-C', extractDir, basename(appPath)])
    const signedArchivePath = join(packageTempDir, `${basename(paths.archive)}.tmp`)
    run('zstd', ['-q', '-f', '-T0', signedTarPath, '-o', signedArchivePath])
    renameSync(signedArchivePath, paths.archive)

    const stagingDir = join(workDir, 'dmg-staging')
    ensureDirectory(stagingDir)
    const stagedApp = join(stagingDir, basename(appPath))
    run('ditto', [appPath, stagedApp])
    symlinkSync('/Applications', join(stagingDir, 'Applications'))

    // macOS 27's hdiutil appends ".dmg" when the output path lacks the
    // extension, so keep the temp name ending in .dmg for all OS versions.
    const dmgTempPath = join(packageTempDir, `${basename(paths.dmg, '.dmg')}.tmp.dmg`)
    run('hdiutil', [
      'create',
      '-volname',
      dmgVolumeName(stagedApp, ctx.buildEnv),
      // macOS 27 defaults -srcfolder images to APFS, whose read-only UDZO
      // attach fails with "no mountable file systems". HFS+ keeps the classic
      // installer DMG contract on every macOS version.
      '-fs',
      'Journaled HFS+',
      '-srcfolder',
      stagingDir,
      '-ov',
      '-format',
      'UDZO',
      dmgTempPath,
    ])
    run('hdiutil', ['verify', dmgTempPath])
    run('codesign', ['--verify', '--strict', '--verbose=2', stagedApp])
    renameSync(dmgTempPath, paths.dmg)

    console.log(`Created standard signed macOS DMG: ${paths.dmg}`)
  } finally {
    rmSync(workDir, { recursive: true, force: true })
    rmSync(packageTempDir, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  packageMacOsDmg()
}
