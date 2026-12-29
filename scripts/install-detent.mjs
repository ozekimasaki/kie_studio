/*
  Installs Detent registry items into src/components/detent as owned source.

  Why not `npx shadcn add`: the items need two deterministic rewrites
  (Phosphor icons onto the repo's Lucide grammar, and the vendor path prefix
  onto this repo's src/ layout) plus a hash record so a later upstream update
  can be diffed against what we actually shipped.

  Usage:
    node scripts/install-detent.mjs theme
    node scripts/install-detent.mjs prompt tool-call --dry-run
*/
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

const REGISTRY = 'https://detentui.com/r'
// shadcn convention: registry targets are repo-root-relative (components/detent/…),
// this app keeps its frontend under src/, so @ -> ./src.
const TARGET_ROOT = 'src'
const OUT_DIR = resolve('src/components/detent')
const MANIFEST = join(OUT_DIR, '.detent-manifest.json')
const DOCS = 'https://detentui.com/components'

const ICON_MAP = {
  ArrowClockwiseIcon: 'RotateCw',
  CaretRightIcon: 'ChevronRight',
  CaretDownIcon: 'ChevronDown',
  CaretUpIcon: 'ChevronUp',
  CheckIcon: 'Check',
  CircleIcon: 'Circle',
  CopyIcon: 'Copy',
  DownloadSimpleIcon: 'Download',
  FileIcon: 'File',
  MagnifyingGlassIcon: 'Search',
  MinusIcon: 'Minus',
  PlusIcon: 'Plus',
  ProhibitIcon: 'Ban',
  SpinnerIcon: 'Loader2',
  TrashIcon: 'Trash2',
  UploadSimpleIcon: 'Upload',
  WarningOctagonIcon: 'AlertTriangle',
  XIcon: 'X',
}

const sha256 = (text) => createHash('sha256').update(text).digest('hex')

function rewriteIcons(source) {
  const notes = []
  return [
    source.replace(
      /import\s*\{([^}]+)\}\s*from\s*['"]@phosphor-icons\/react['"]/g,
      (_match, names) => {
        const bindings = names
          .split(',')
          .map((raw) => raw.trim())
          .filter(Boolean)
          .map((name) => {
            const lucide = ICON_MAP[name]
            if (!lucide) {
              notes.push(`unmapped icon: ${name}`)
              return name
            }
            return `${lucide} as ${name}`
          })
        return `import { ${bindings.join(', ')} } from 'lucide-react'`
      },
    ),
    notes,
  ]
}

/*
  Detent 生ソースの neutrals は無彩色 (near-white / #1c1c1f) で、
  Precision Light の cool tint と並べると面だけ色温度がずれる。
  目に見える衝突分を token へ寄せる。上流再取得でも同じ結果になるよう
  ここで機械的に適用する。
*/
const TOKEN_MAP = [
  [/light-dark\(\s*#fff\s*,\s*#1c1c1f\s*\)/g, 'var(--surface-raised)'],
  [/light-dark\(\s*#ffffff\s*,\s*#1c1c1f\s*\)/g, 'var(--surface-raised)'],
  [/light-dark\(\s*#f7f7f8\s*,\s*rgb\(255_255_255\/0\.03\)\s*\)/g, 'var(--surface-2)'],
  [/light-dark\(\s*#f4f4f5\s*,\s*rgb\(255_255_255\/0\.1\)\s*\)/g, 'var(--surface-hover)'],
]

function retoken(source) {
  let out = source
  for (const [pattern, replacement] of TOKEN_MAP) out = out.replace(pattern, replacement)
  return out
}

/*
  このアプリは LazyMotion strict なので motion.* を直接使うと実行時に落ちる。
  import だけを m as motion に張替えると JSX (motion.div / motion.rect …) は
  そのまま動き、遅延読み込みの feature バンドルも維持できる。
*/
function rewriteMotion(source) {
  return source.replace(
    /import\s*\{([^}]*)\}\s*from\s*'motion\/react'/g,
    (match, names) => {
      const specs = names
        .split(',')
        .map((raw) => raw.trim())
        .filter(Boolean)
        .map((spec) => (spec === 'motion' ? 'm as motion' : spec))
      if (specs.includes('m as motion')) return `import { ${specs.join(', ')} } from 'motion/react'`
      return match
    },
  )
}

const WEIGHT_MAP = { thin: 1, light: 1.5, regular: 2, bold: 2.5 }

/** Phosphor の weight 指定を Lucide の strokeWidth へ移す。 */
function rewriteWeights(source) {
  return source.replace(/\sweight="(thin|light|regular|bold)"/g, (_m, w) => ` strokeWidth={${WEIGHT_MAP[w]}}`)
}

function rewriteItem(item) {
  const files = []
  const warnings = []

  for (const file of item.files ?? []) {
    let content = file.content ?? ''
    const original = content

    const [iconRewritten, iconNotes] = rewriteIcons(content)
    content = retoken(rewriteMotion(rewriteWeights(iconRewritten)))
    warnings.push(...iconNotes.map((note) => `${file.path}: ${note}`))

    if (/^['"]use client['"]\n/m.test(content)) {
      content = content.replace(/^['"]use client['"]\n/, '')
    }

    const target = join(TARGET_ROOT, file.target ?? file.path)
    files.push({
      path: target,
      upstreamBytes: original.length,
      upstreamHash: sha256(original),
      hash: sha256(content),
      content,
    })
  }

  const declaredDeps = item.dependencies ?? []
  const stillNeedsPhosphor = files.some((f) =>
    f.content.includes('@phosphor-icons/react'),
  )

  return {
    name: item.name,
    tier: item.meta?.tier ?? 'unknown',
    title: item.title ?? item.name,
    docs: `${DOCS}/${item.name}.md`,
    npmDependencies: declaredDeps.filter(
      (dep) => dep !== '@phosphor-icons/react' || stillNeedsPhosphor,
    ),
    registryDependencies: item.registryDependencies ?? [],
    files,
    warnings,
  }
}

async function fetchItem(name) {
  const res = await fetch(`${REGISTRY}/${name}.json`, {
    headers: { accept: 'application/json' },
  })
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`)
  const json = await res.json()
  if (!json?.files?.length) throw new Error(`${name}: empty registry item`)
  if (json.meta?.tier && json.meta.tier !== 'free') {
    throw new Error(`${name}: tier=${json.meta.tier} — Pro 物は対象外`)
  }
  return json
}

async function readManifest() {
  try {
    return JSON.parse(await readFile(MANIFEST, 'utf8'))
  } catch {
    return { generator: 'scripts/install-detent.mjs', items: {} }
  }
}

async function main() {
  const args = process.argv.slice(2)
  const dryRun = args.includes('--dry-run')
  const names = args.filter((arg) => !arg.startsWith('--'))
  if (names.length === 0) {
    console.error('usage: node scripts/install-detent.mjs <item> […|--dry-run]')
    process.exit(1)
  }

  const wantsTheme = names.some((n) => n !== 'theme')
  const queue = wantsTheme && !names.includes('theme') ? ['theme', ...names] : names

  const manifest = await readManifest()

  for (const name of queue) {
    const raw = await fetchItem(name)
    const item = rewriteItem(raw)
    const previous = manifest.items[name]

    for (const file of item.files) {
      const full = resolve(file.path)
      if (!full.startsWith(OUT_DIR)) {
        throw new Error(`${file.path}: detent 配下以外へは書けない`)
      }
      const exists = await readFile(full, 'utf8').catch(() => null)
      const changed = exists !== file.content
      console.log(
        `${changed ? 'write' : 'same '}  ${file.path}  ${file.content.length}ch`,
      )
      if (!changed) continue
      if (dryRun) continue
      await mkdir(dirname(full), { recursive: true })
      await writeFile(full, file.content, 'utf8')
    }

    for (const warning of item.warnings) console.warn(`  ! ${warning}`)
    if (item.npmDependencies.length) {
      console.log(`  npm deps: ${item.npmDependencies.join(', ')}`)
    }
    console.log(
      `  ${item.title} [${item.tier}] — ${item.files.length} files, ${item.docs}`,
    )
    if (previous && previous.upstreamHash !== item.upstreamHash) {
      console.log('  note: 上流の内容が前回と変わっています')
    }

    manifest.items[name] = {
      tier: item.tier,
      title: item.title,
      docs: item.docs,
      npmDependencies: item.npmDependencies,
      registryDependencies: item.registryDependencies,
      upstreamHash: sha256((raw.files ?? []).map((f) => f.content ?? '').join('\n')),
      files: item.files.map(({ path, hash, upstreamHash }) => ({
        path,
        hash,
        upstreamHash,
      })),
      installedAt: new Date().toISOString(),
    }
  }

  if (dryRun) {
    console.log('\n(dry run: no files written)')
    return
  }

  await writeFile(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  console.log(`\nmanifest: ${MANIFEST}`)
}

void main().catch((error) => {
  console.error(String(error instanceof Error ? error.message : error))
  process.exit(1)
})
