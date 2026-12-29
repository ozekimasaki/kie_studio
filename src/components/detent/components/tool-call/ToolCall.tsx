
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { AnimatePresence, m as motion, useReducedMotion } from 'motion/react'
import { RotateCw as ArrowClockwiseIcon, ChevronRight as CaretRightIcon, Check as CheckIcon, Copy as CopyIcon } from 'lucide-react'
import { StatusMark } from '@/components/detent/components/agent-status/AgentStatus'

export type ToolCallState = 'running' | 'done' | 'error'
export type ToolCallField = [label: string, value: string]

export type ToolCallProps = {
  tool: string
  state: ToolCallState
  running: string
  done: string
  failed?: string
  target?: string
  icon?: ReactNode
  ms?: number
  typical?: number
  input?: ToolCallField[]
  output?: ToolCallField[]
  error?: string
  retryLabel?: string
  onRetry?: () => void
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  minWidth?: number
  className?: string
}

const SPRING = { type: 'spring', stiffness: 780, damping: 52, mass: 0.6 } as const
const EASE = [0.23, 1, 0.32, 1] as const
const SHADOW = '0 0 0 0.5px light-dark(rgb(0 0 0 / 0.08), rgb(255 255 255 / 0.1)), 0 1px 1px -1px light-dark(rgb(0 0 0 / 0.1), transparent), 0 1px 2px light-dark(rgb(0 0 0 / 0.05), transparent)'
const OPEN_SHADOW = '0 0 0 0.5px light-dark(rgb(0 0 0 / 0.08), rgb(255 255 255 / 0.1)), 0 1px 2px light-dark(rgb(0 0 0 / 0.04), transparent), 0 8px 24px -12px light-dark(rgb(0 0 0 / 0.16), transparent)'
const DIM = 'text-[color-mix(in_oklab,var(--ink)_52%,transparent)]'
const FAINT = 'text-[color-mix(in_oklab,var(--ink)_38%,transparent)]'
const WELL = 'rounded-[7px] bg-[var(--surface-2)] shadow-[inset_0_0_0_0.5px_light-dark(rgb(0_0_0/0.05),rgb(255_255_255/0.06))]'
const BUTTON =
  'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[6px] bg-[light-dark(#fff,rgb(255_255_255/0.06))] pr-2.5 pl-2 text-[12px] font-medium text-ink shadow-[0_0_0_0.5px_light-dark(rgb(0_0_0/0.12),rgb(255_255_255/0.12)),0_1px_1px_light-dark(rgb(0_0_0/0.04),transparent)] outline-none transition-colors ease-detent hover:bg-[var(--surface-hover)] focus-visible:shadow-[0_0_0_1.5px_var(--dt-accent)] pointer-coarse:h-9'
const SHIMMER = '@keyframes dt-tc-shimmer{from{background-position:100% 0}to{background-position:-100% 0}}'
const TINT = 'color-mix(in oklab, var(--ink) 40%, transparent)'

const fmt = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`)
const looksLikeId = (v: string) => /[_…]|^\d{4,}$/.test(v)

function useElapsed(running: boolean) {
  const [ms, setMs] = useState(0)
  useEffect(() => {
    if (!running) return
    const start = performance.now()
    const id = setInterval(() => setMs(performance.now() - start), 100)
    return () => {
      clearInterval(id)
      setMs(0)
    }
  }, [running])
  return ms
}

function Shimmer({ on, children }: { on: boolean; children: ReactNode }) {
  if (!on) return <span className={DIM}>{children}</span>
  return (
    <span
      className="bg-clip-text text-transparent"
      style={{
        backgroundImage: `linear-gradient(90deg, ${TINT} 0%, ${TINT} 40%, var(--ink) 50%, ${TINT} 60%, ${TINT} 100%)`,
        backgroundSize: '200% 100%',
        animation: 'dt-tc-shimmer 2.4s linear infinite',
      }}
    >
      {children}
    </span>
  )
}

function Copy({ rows }: { rows: ToolCallField[] }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const label = copied ? 'Copied' : 'Copy as JSON'
  return (
    <span className="group/tip relative inline-grid">
      <button
        type="button"
        aria-label={label}
        onClick={() => {
          navigator.clipboard?.writeText(JSON.stringify(Object.fromEntries(rows), null, 2))
          setCopied(true)
          clearTimeout(timer.current)
          timer.current = setTimeout(() => setCopied(false), 1200)
        }}
        className={`grid size-5 place-items-center rounded-[4px] ${FAINT} opacity-0 outline-none transition-[opacity,background-color,color] ease-detent duration-100 group-hover/sec:opacity-100 hover:bg-[color-mix(in_oklab,var(--ink)_6%,transparent)] hover:text-ink focus-visible:opacity-100 focus-visible:shadow-[0_0_0_1.5px_var(--dt-accent)] pointer-coarse:opacity-100`}
      >
        {copied ? <CheckIcon size={11} strokeWidth={2.5} className="text-[var(--ok)]" /> : <CopyIcon size={11} />}
      </button>
      <span
        role="tooltip"
        className="pointer-events-none absolute right-0 bottom-[calc(100%+6px)] z-10 translate-y-0.5 rounded-[6px] bg-[#18181b] px-2 py-1 text-[11px] leading-4 font-[450] whitespace-nowrap text-white/90 opacity-0 shadow-[inset_0_0_0_0.5px_rgb(255_255_255/0.12),0_4px_12px_-2px_rgb(0_0_0/0.25)] transition-[opacity,translate] duration-100 ease-detent group-hover/tip:translate-y-0 group-hover/tip:opacity-100 group-has-focus-visible/tip:translate-y-0 group-has-focus-visible/tip:opacity-100"
      >
        {label}
      </span>
    </span>
  )
}

function Timing({ ms, typical }: { ms: number; typical: number }) {
  const reduce = useReducedMotion()
  const max = Math.max(ms, typical) * 1.2
  const slow = ms > typical * 1.5
  return (
    <div className="flex items-center gap-3">
      <span className="relative h-[3px] w-24 shrink-0 rounded-full bg-[color-mix(in_oklab,var(--ink)_7%,transparent)]">
        <motion.span
          className={`absolute inset-y-0 left-0 rounded-full ${slow ? 'bg-[var(--warn)]' : 'bg-[color-mix(in_oklab,var(--ink)_70%,transparent)]'}`}
          initial={reduce ? false : { width: 0 }}
          animate={{ width: `${(ms / max) * 100}%` }}
          transition={{ duration: reduce ? 0 : 0.5, ease: EASE, delay: 0.06 }}
        />
        <span className={`absolute -top-[3px] h-[9px] w-px bg-current ${FAINT}`} style={{ left: `${(typical / max) * 100}%` }} />
      </span>
      <span className="tnum truncate text-[12px] leading-4">
        <span className={`font-[450] ${slow ? 'text-[var(--warn-ink)]' : 'text-ink'}`}>{fmt(ms)}</span>
        <span className={FAINT}> · usually {fmt(typical)}</span>
      </span>
    </div>
  )
}

function Section({ title, rows, stagger }: { title: string; rows: ToolCallField[]; stagger: boolean }) {
  return (
    <div className="group/sec">
      <div className={`mb-2 flex h-4 items-center justify-between text-[11px] leading-4 font-[450] ${FAINT}`}>
        <span>{title}</span>
        <Copy rows={rows} />
      </div>
      <dl className="grid grid-cols-[88px_minmax(0,1fr)] gap-y-1.5 text-[12px] leading-4">
        {rows.map(([k, v], i) => (
          <motion.div key={k} className="contents" initial={stagger ? { opacity: 0, y: 2 } : false} animate={{ opacity: 1, y: 0 }} transition={{ delay: stagger ? 0.04 + i * 0.03 : 0, duration: 0.18, ease: EASE }}>
            <dt className={`truncate ${FAINT}`}>{k}</dt>
            <dd className={`min-w-0 truncate text-ink ${looksLikeId(v) ? 'font-mono text-[11px] tracking-[-0.01em]' : 'font-[450] tracking-[-0.006em]'}`}>{v}</dd>
          </motion.div>
        ))}
      </dl>
    </div>
  )
}

export function ToolCall({
  tool,
  state,
  running,
  done,
  failed,
  target,
  icon,
  ms,
  typical,
  input = [],
  output = [],
  error,
  retryLabel = 'Retry',
  onRetry,
  open: controlled,
  defaultOpen = false,
  onOpenChange,
  minWidth = 300,
  className = '',
}: ToolCallProps) {
  const reduce = useReducedMotion()
  const [own, setOwn] = useState(defaultOpen)
  const open = controlled ?? own
  const live = useElapsed(state === 'running')
  const id = useId()
  const probe = useRef<HTMLSpanElement>(null)
  const [natural, setNatural] = useState<number | null>(null)
  const verb = state === 'running' ? running : state === 'error' ? (failed ?? running) : done
  const t = reduce ? { duration: 0 } : SPRING
  const late = state === 'running' && typical !== undefined && live > typical
  const meta = state === 'running' ? fmt(Math.floor(live / 100) * 100) : state === 'error' ? 'Failed' : ms !== undefined ? fmt(ms) : ''
  const variants: [string, string][] = [
    [running, '00.0 s'],
    [done, ms !== undefined ? fmt(ms) : ''],
    ...(failed || state === 'error' ? ([[failed ?? running, 'Failed']] as [string, string][]) : []),
  ]

  useLayoutEffect(() => {
    const el = probe.current
    if (!el) return
    const read = () => setNatural(el.offsetWidth + 2)
    read()
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const toggle = () => {
    const next = !open
    if (controlled === undefined) setOwn(next)
    onOpenChange?.(next)
  }

  const width = natural === null ? undefined : Math.max(minWidth, natural)

  return (
    <motion.div
      initial={false}
      animate={{ boxShadow: open ? OPEN_SHADOW : SHADOW }}
      transition={{ duration: reduce ? 0 : 0.2 }}
      className={`relative flex max-w-full flex-col overflow-hidden rounded-[10px] bg-[var(--surface-raised)] ${className}`}
      style={{ width: width ?? 'fit-content' }}
    >
      <style href="dt-tool-call" precedence="default">
        {SHIMMER}
      </style>
      <span ref={probe} aria-hidden className="pointer-events-none invisible absolute top-0 left-0 flex h-0 w-max flex-col overflow-hidden text-[13px] font-[450] tracking-[-0.006em] whitespace-nowrap">
        {variants.map(([v, m]) => (
          <span key={v + m} className="flex w-max items-center gap-2 pr-2.5 pl-2">
            <span className="size-5" />
            <span>
              {v}
              {target && <span className="ml-1">{target}</span>}
            </span>
            <span className="flex items-center gap-2 pl-2">
              <span className="tnum text-[12px] font-normal">{m}</span>
              <span className="size-3" />
            </span>
          </span>
        ))}
      </span>

      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={toggle}
        className="group/tc flex h-9 w-full min-w-0 shrink-0 items-center gap-2 rounded-[10px] pr-2.5 pl-2 text-left outline-none focus-visible:shadow-[inset_0_0_0_1.5px_var(--dt-accent)]"
      >
        <span className="relative grid size-5 shrink-0 place-items-center">
          {icon}
          <AnimatePresence>
            {state === 'error' && (
              <motion.span
                initial={reduce ? false : { scale: 0 }}
                animate={{ scale: 1 }}
                exit={{ scale: 0 }}
                transition={t}
                className="absolute -right-0.5 -bottom-0.5 size-2 rounded-full bg-[var(--danger)] shadow-[0_0_0_1.5px_var(--surface-raised)]"
              />
            )}
          </AnimatePresence>
        </span>

        <span className="relative inline-grid min-w-0 text-[13px] leading-5 font-[450] tracking-[-0.006em]" aria-live="polite">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span
              key={verb}
              initial={reduce ? false : { opacity: 0, y: 5, filter: 'blur(2px)' }}
              animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
              exit={reduce ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, y: -5, filter: 'blur(2px)' }}
              transition={{ duration: reduce ? 0 : 0.16, ease: EASE }}
              className="truncate whitespace-nowrap"
            >
              <Shimmer on={state === 'running' && !reduce}>{verb}</Shimmer>
              {target && <span className={`ml-1 ${state === 'running' ? 'text-ink-2' : 'text-ink'}`}>{target}</span>}
            </motion.span>
          </AnimatePresence>
        </span>

        <span className="ml-auto flex shrink-0 items-center gap-2 pl-2">
          <span className="relative inline-grid text-[12px] leading-4">
            {state === 'running' && <span className="tnum invisible [grid-area:1/1]">00.0 s</span>}
            <span className={`tnum text-right transition-colors ease-detent duration-200 [grid-area:1/1] ${state === 'error' ? 'font-[450] text-[var(--danger)]' : late ? 'text-[var(--warn-ink)]' : FAINT}`}>{meta}</span>
          </span>
          <span className="grid size-3 place-items-center">
            {state === 'running' ? (
              <StatusMark status="working" size={12} label="" />
            ) : (
              <motion.span
                initial={false}
                animate={{ rotate: open ? 90 : 0 }}
                transition={t}
                className={`grid ${FAINT} transition-opacity ease-detent duration-100 ${open ? 'opacity-100' : 'opacity-0 group-hover/tc:opacity-100 group-focus-visible/tc:opacity-100 pointer-coarse:opacity-100'}`}
              >
                <CaretRightIcon size={10} strokeWidth={2.5} />
              </motion.span>
            )}
          </span>
        </span>
      </button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            id={id}
            key="body"
            initial={reduce ? false : { height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1, transition: { height: t, opacity: { duration: reduce ? 0 : 0.14, delay: reduce ? 0 : 0.03 } } }}
            exit={{ height: 0, opacity: 0, transition: { height: t, opacity: { duration: reduce ? 0 : 0.08 } } }}
          >
            <div className={`mx-1 mb-1 flex flex-col gap-4 px-3 pt-3 pb-3.5 ${WELL}`}>
              {state === 'done' && typical !== undefined && ms !== undefined && <Timing ms={ms} typical={typical} />}
              {input.length > 0 && <Section title={`Sent to ${tool}`} rows={input} stagger={false} />}
              {state === 'done' && output.length > 0 && <Section title="Got back" rows={output} stagger={!reduce} />}
              {state === 'running' && (
                <div className="text-[12px] leading-4">
                  <Shimmer on={!reduce}>Waiting for {tool}</Shimmer>
                </div>
              )}
              {state === 'error' && (
                <div className="flex items-center justify-between gap-3">
                  <p className="text-[12px] leading-[18px] font-[450] text-ink">{error ?? `${tool} didn’t answer.`}</p>
                  {onRetry && (
                    <button type="button" onClick={onRetry} className={`-my-1.5 ${BUTTON}`}>
                      <ArrowClockwiseIcon size={12} /> {retryLabel}
                    </button>
                  )}
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  )
}
