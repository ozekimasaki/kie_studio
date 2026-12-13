import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Catalog, ModelDefinition } from '../src/lib/models/types.ts'
import { getCatalogPath, readCatalog } from '../server/catalog/sync.ts'
import { listMergedModels } from '../server/catalog/models.ts'

export interface CatalogCheckResult {
  ok: true
  modelCount: number
  catalogSha256: string
  syncedAt: string
  source: string
}

type ValidatedCatalog = Catalog & { syncedAt: string; sourceHash: string }

const REQUIRED_MODEL_IDS = [
  'suno/music',
  'veo/generate',
  'market/elevenlabs-tts',
] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonemptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function parseCatalog(input: string | Uint8Array): unknown {
  const text = typeof input === 'string' ? input : Buffer.from(input).toString('utf8')
  try {
    return JSON.parse(text) as unknown
  } catch (error) {
    throw new Error(`Catalog JSON parse failed: ${errorMessage(error)}`)
  }
}

export function validateCatalog(value: unknown): ValidatedCatalog {
  if (!isRecord(value)) throw new Error('Catalog must be a JSON object')
  if (!nonemptyString(value.syncedAt)) throw new Error('Catalog syncedAt is required')
  if (!nonemptyString(value.source)) throw new Error('Catalog source is required')
  if (!nonemptyString(value.sourceHash)) throw new Error('Catalog sourceHash is required')
  if (!Array.isArray(value.models) || value.models.length === 0) {
    throw new Error('Catalog models must be a nonempty array')
  }

  const keys = new Set<string>()
  for (const [index, model] of value.models.entries()) {
    if (!isRecord(model)) throw new Error(`Catalog model ${index} must be an object`)
    if (!nonemptyString(model.provider)) {
      throw new Error(`Catalog model ${index} provider is required`)
    }
    if (!nonemptyString(model.model)) {
      throw new Error(`Catalog model ${index} model is required`)
    }
    if (!Array.isArray(model.fields)) {
      throw new Error(`Catalog model ${index} fields must be an array`)
    }
    const key = `${model.provider}\u0000${model.model}`
    if (keys.has(key)) {
      throw new Error(`Duplicate catalog model ${model.provider}/${model.model}`)
    }
    keys.add(key)
  }

  return value as unknown as ValidatedCatalog
}

export function validateMergedModels(models: readonly ModelDefinition[]): void {
  if (models.length === 0) throw new Error('Production model merge is empty')
  const ids = new Set(models.map((model) => model.id))
  for (const id of REQUIRED_MODEL_IDS) {
    if (!ids.has(id)) throw new Error(`Production model merge is missing ${id}`)
  }
}

export function catalogSha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export async function checkCatalog(path?: string): Promise<CatalogCheckResult> {
  const previousPath = process.env.STUDIO_CATALOG_PATH
  const catalogPath = path === undefined ? getCatalogPath() : resolve(path)
  process.env.STUDIO_CATALOG_PATH = catalogPath

  try {
    const bytes = await readFile(catalogPath)
    const catalog = validateCatalog(parseCatalog(bytes))
    const loaded = await readCatalog()
    if (!loaded) throw new Error(`Unable to read catalog at ${catalogPath}`)
    if (JSON.stringify(loaded) !== JSON.stringify(catalog)) {
      throw new Error(`Catalog reader did not return the snapshot at ${catalogPath}`)
    }

    const merged = await listMergedModels()
    if (!merged) throw new Error('Production model merge failed')
    validateMergedModels(merged.models)

    return {
      ok: true,
      modelCount: merged.models.length,
      catalogSha256: catalogSha256(bytes),
      syncedAt: catalog.syncedAt,
      source: catalog.source,
    }
  } finally {
    if (previousPath === undefined) delete process.env.STUDIO_CATALOG_PATH
    else process.env.STUDIO_CATALOG_PATH = previousPath
  }
}

function parsePathOption(argv: readonly string[]): string | undefined {
  if (argv.length === 0) return undefined
  if (argv.length === 2 && argv[0] === '--path' && argv[1] && !argv[1]!.startsWith('--')) {
    return argv[1]
  }
  throw new Error('Usage: check-catalog.ts [--path <file>]')
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function main(argv: readonly string[]): Promise<void> {
  const result = await checkCatalog(parsePathOption(argv))
  console.log(JSON.stringify(result))
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(`check-catalog: ${errorMessage(error)}`)
    process.exitCode = 1
  })
}
