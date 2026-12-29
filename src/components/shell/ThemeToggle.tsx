import { useEffect, useState } from 'react'
import { MonitorSmartphone, Moon, Sun } from 'lucide-react'
import { Pressable } from '../motion/Pressable.tsx'
import {
  applyTheme,
  nextThemeMode,
  readStoredThemeMode,
  resolveTheme,
  storeThemeMode,
  THEME_MODE_LABEL,
  type ThemeMode,
} from '../../lib/theme.ts'

const ICON = {
  system: MonitorSmartphone,
  light: Sun,
  dark: Moon,
} as const

/** ライト / ダーク / システム を 1 タブで巡る。即時反映、画面は切り替えない。 */
export function ThemeToggle() {
  const [mode, setMode] = useState<ThemeMode>(readStoredThemeMode)

  useEffect(() => {
    applyTheme(mode)
    if (mode !== 'system') return
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => applyTheme('system')
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [mode])

  const Icon = ICON[mode]
  const resolved = resolveTheme(mode)

  return (
    <Pressable
      onClick={() => {
        const next = nextThemeMode(mode)
        storeThemeMode(next)
        setMode(next)
      }}
      className="studio-btn shrink-0 self-stretch px-2.5"
      aria-label={`テーマ: ${THEME_MODE_LABEL[mode]}（現在 ${resolved === 'dark' ? 'ダーク' : 'ライト'}）`}
      title={`${THEME_MODE_LABEL[mode]} ／ クリックで切替`}
      scaleTo={0.96}
    >
      <Icon size={16} strokeWidth={2} aria-hidden />
    </Pressable>
  )
}
