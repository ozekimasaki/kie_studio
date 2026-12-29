import { beforeEach, describe, expect, it, vi } from 'vitest'

// jsdom (v30) に Storage が無いため、永続化は等価な fake に載せ替えて
// 「保存 → 検証付き読み出し」の配線自体を検証する。
const fake = new Map<string, string>()
vi.mock('./usePersistedState.ts', () => ({
  readPersistedRaw: (key: string) => fake.get(key) ?? null,
  writePersistedRaw: (key: string, value: string) => {
    fake.set(key, value)
  },
}))

const {
  applyTheme,
  nextThemeMode,
  readStoredThemeMode,
  resolveTheme,
  storeThemeMode,
} = await import('./theme.ts')

describe('theme mode', () => {
  beforeEach(() => {
    fake.clear()
    delete document.documentElement.dataset.theme
  })

  it('defaults to system when nothing is stored', () => {
    expect(readStoredThemeMode()).toBe('system')
  })

  it('rejects a corrupt stored value instead of trusting it', () => {
    fake.set('kie.studio.theme', 'neon')
    expect(readStoredThemeMode()).toBe('system')
  })

  it('round-trips an explicit choice', () => {
    storeThemeMode('dark')
    expect(readStoredThemeMode()).toBe('dark')
  })

  it('cycles system → light → dark → system', () => {
    expect(nextThemeMode('system')).toBe('light')
    expect(nextThemeMode('light')).toBe('dark')
    expect(nextThemeMode('dark')).toBe('system')
  })

  it('resolves system through prefers-color-scheme', () => {
    // setup.ts の matchMedia スタブは常に light を返す
    expect(resolveTheme('system')).toBe('light')
    expect(resolveTheme('dark')).toBe('dark')
  })

  it('writes data-theme, which detent.css reads alongside .dark', () => {
    expect(applyTheme('dark')).toBe('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(applyTheme('light')).toBe('light')
    expect(document.documentElement.dataset.theme).toBe('light')
  })
})
