export type AppMarkProps = {
  path?: string
  src?: string
  bg?: string
  color?: string
  size?: number
}

export function AppMark({ path, src, bg = 'light-dark(#fff,#f4f4f5)', color = '#111', size = 16 }: AppMarkProps) {
  const r = Math.round(size * 0.26)
  if (src) return <img src={src} alt="" width={size} height={size} className="shrink-0 object-cover" style={{ width: size, height: size, borderRadius: r, boxShadow: '0 0 0 0.5px rgb(0 0 0 / 0.1)' }} />
  const glyph = Math.round(size * 0.56)
  return (
    <span aria-hidden className="grid shrink-0 place-items-center" style={{ width: size, height: size, borderRadius: r, background: bg, color, boxShadow: 'inset 0 0 0 0.5px rgb(0 0 0 / 0.12)' }}>
      {path && (
        <svg width={glyph} height={glyph} viewBox="0 0 24 24" fill="currentColor">
          <path d={path} />
        </svg>
      )}
    </span>
  )
}
