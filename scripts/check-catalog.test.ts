// @vitest-environment node
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  catalogSha256,
  checkCatalog,
  parseCatalog,
  validateCatalog,
  validateMergedModels,
} from './check-catalog.ts'

const originalCatalogPath = process.env.STUDIO_CATALOG_PATH
const tempDirs: string[] = []

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'kie-check-catalog-'))
  tempDirs.push(directory)
  return directory
}

function catalogFixture(): Record<string, unknown> {
  return {
    syncedAt: '2026-11-27T00:00:00.000Z',
    source: 'docs.kie.ai/llms.txt',
    sourceHash: 'a'.repeat(64),
    models: [
      {
        id: 'fixture/model',
        model: 'fixture/model',
        title: 'Fixture model',
        category: 'image',
        provider: 'market',
        fields: [],
      },
    ],
  }
}

function writeFixture(catalog: unknown = catalogFixture()): string {
  const path = join(tempDir(), 'catalog.json')
  writeFileSync(path, `${JSON.stringify(catalog, null, 2)}\n`)
  return path
}

afterEach(() => {
  for (const directory of tempDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
  if (originalCatalogPath === undefined) delete process.env.STUDIO_CATALOG_PATH
  else process.env.STUDIO_CATALOG_PATH = originalCatalogPath
})

describe('catalog parsing and validation', () => {
  it('rejects malformed JSON', () => {
    expect(() => parseCatalog('{"models":')).toThrow(/parse failed/)
  })

  it('accepts a valid catalog fixture', () => {
    const catalog = validateCatalog(parseCatalog(JSON.stringify(catalogFixture())))
    expect(catalog.models).toHaveLength(1)
  })

  it.each(['syncedAt', 'source', 'sourceHash'])('rejects missing %s', (field) => {
    const catalog = catalogFixture()
    delete catalog[field]
    expect(() => validateCatalog(catalog)).toThrow(new RegExp(field))
  })

  it('rejects an empty model list', () => {
    const catalog = { ...catalogFixture(), models: [] }
    expect(() => validateCatalog(catalog)).toThrow(/nonempty array/)
  })

  it('rejects duplicate provider and model keys', () => {
    const fixture = catalogFixture()
    const models = fixture.models as Record<string, unknown>[]
    expect(() =>
      validateCatalog({
        ...fixture,
        models: [models[0], { ...models[0], id: 'fixture/duplicate' }],
      }),
    ).toThrow(/Duplicate catalog model market\/fixture\/model/)
  })

  it('rejects fields that are not arrays', () => {
    const fixture = catalogFixture()
    const models = fixture.models as Record<string, unknown>[]
    expect(() =>
      validateCatalog({ ...fixture, models: [{ ...models[0], fields: {} }] }),
    ).toThrow(/fields must be an array/)
  })
})

describe('production model merge validation', () => {
  it('requires the dedicated production workflows', () => {
    expect(() => validateMergedModels([])).toThrow(/empty/)
    expect(() =>
      validateMergedModels([
        {
          id: 'suno/music',
          model: 'suno/music',
          title: 'Suno',
          category: 'audio',
          provider: 'suno',
          fields: [],
        },
      ]),
    ).toThrow(/veo\/generate/)
  })
})

describe('checkCatalog', () => {
  it('reports the raw file hash and production model count for a valid fixture', async () => {
    const path = writeFixture()
    const bytes = readFileSync(path)
    const expectedHash = createHash('sha256').update(bytes).digest('hex')

    await expect(checkCatalog(path)).resolves.toEqual({
      ok: true,
      modelCount: 17,
      catalogSha256: expectedHash,
      syncedAt: '2026-11-27T00:00:00.000Z',
      source: 'docs.kie.ai/llms.txt',
    })
    expect(catalogSha256(bytes)).toBe(expectedHash)
  })

  it('uses STUDIO_CATALOG_PATH when no explicit path is provided', async () => {
    const path = writeFixture()
    process.env.STUDIO_CATALOG_PATH = path

    const result = await checkCatalog()
    expect(result.ok).toBe(true)
    expect(result.modelCount).toBe(17)
  })

  it('fails for a missing catalog file', async () => {
    await expect(checkCatalog(join(tempDir(), 'missing.json'))).rejects.toThrow()
  })

  it('fails for a malformed catalog file', async () => {
    const path = join(tempDir(), 'catalog.json')
    writeFileSync(path, '{not-json')
    await expect(checkCatalog(path)).rejects.toThrow(/parse failed/)
  })
})
