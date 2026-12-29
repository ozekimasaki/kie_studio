import { readPersistedRaw, writePersistedRaw } from './usePersistedState.ts'

export type ThemeMode = 'system' | 'light' | 'dark'
export type ResolvedTheme = 'light' | 'dark'

const STORAGE_KEY = 'kie.studio.theme'

function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'system' || value === 'light' || value === 'dark'
}

export function readStoredThemeMode(): ThemeMode {
  const raw = readPersistedRaw(STORAGE_KEY)
  return isThemeMode(raw) ? raw : 'system'
}

export function storeThemeMode(mode: ThemeMode): void {
  writePersistedRaw(STORAGE_KEY, mode)
}

export function systemTheme(): ResolvedTheme {
  return globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light'
}

export function resolveTheme(mode: ThemeMode): ResolvedTheme {
  return mode === 'system' ? systemTheme() : mode
}

/** detent.css は .dark と data-theme="dark" の両方を見る。アプリ側は data-theme で統一する。 */
export function applyTheme(mode: ThemeMode): ResolvedTheme {
  const resolved = resolveTheme(mode)
  document.documentElement.dataset.theme = resolved
  return resolved
}

export function nextThemeMode(mode: ThemeMode): ThemeMode {
  switch (mode) {
    case 'system':
      return 'light'
    case 'light':
      return 'dark'
    case 'dark':
      return 'system'
    default: {
      const exhaustive: never = mode
      return exhaustive
    }
  }
}

export const THEME_MODE_LABEL: Record<ThemeMode, string> = {
  system: 'システムに合わせる',
  light: 'ライト',
  dark: 'ダーク',
}
