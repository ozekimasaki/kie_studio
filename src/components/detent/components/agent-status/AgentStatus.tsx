
import { AnimatePresence, m as motion, useReducedMotion } from 'motion/react'

export type AgentState = 'idle' | 'working' | 'waiting' | 'blocked' | 'done'

export type AgentStatusProps = {
  status: AgentState
  label?: string
  size?: number
  showLabel?: boolean
  className?: string
}

export const STATUS_LABEL: Record<AgentState, string> = {
  idle: 'Idle',
  working: 'Working',
  waiting: 'Needs you',
  blocked: 'Blocked',
  done: 'Done',
}

const COLOR: Record<AgentState, string> = {
  idle: 'var(--ink)',
  working: 'var(--dt-accent)',
  waiting: 'var(--warn)',
  blocked: 'var(--danger)',
  done: 'var(--ok)',
}

const CELLS = [0, 1, 2, 3, 4, 5, 6, 7, 8]
const RING = [0, 1, 2, 5, 8, 7, 6, 3]
const LIT: Record<AgentState, number[]> = {
  idle: [],
  working: RING,
  waiting: [4],
  blocked: [3, 4, 5],
  done: CELLS,
}
const CHASE = 0.96
const BREATHE = 1.6
const EASE = [0.23, 1, 0.32, 1] as const
const KEYS = '@keyframes dt-cell-chase{0%{opacity:1}55%,100%{opacity:.16}}@keyframes dt-cell-breathe{0%,100%{opacity:1}50%{opacity:.35}}'

export function StatusMark({ status, size = 16, label }: { status: AgentState; size?: number; label?: string }) {
  const reduce = useReducedMotion()
  const lit = LIT[status]
  return (
    <span
      {...(label === '' ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label ?? STATUS_LABEL[status] })}
      className="relative inline-grid shrink-0 place-items-center"
      style={{ width: size, height: size }}
    >
      <style href="dt-agent-status" precedence="default">
        {KEYS}
      </style>
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
        {CELLS.map((i) => {
          const ring = RING.indexOf(i)
          const chase = status === 'working' && ring >= 0 && !reduce
          const breathe = status === 'waiting' && i === 4 && !reduce
          const on = lit.includes(i)
          const dist = Math.abs((i % 3) - 1) + Math.abs(Math.floor(i / 3) - 1)
          return (
            <motion.rect
              key={i}
              x={1 + (i % 3) * 5}
              y={1 + Math.floor(i / 3) * 5}
              width="4"
              height="4"
              rx="1.2"
              initial={false}
              animate={{ fill: COLOR[status], opacity: status === 'idle' ? 0.2 : on ? 1 : 0.16 }}
              transition={reduce ? { duration: 0 } : { duration: 0.22, ease: EASE, delay: dist * 0.04 }}
              style={
                chase
                  ? { animation: `dt-cell-chase ${CHASE}s linear ${(ring / 8 - 1) * CHASE}s infinite` }
                  : breathe
                    ? { animation: `dt-cell-breathe ${BREATHE}s ease-in-out infinite` }
                    : undefined
              }
            />
          )
        })}
      </svg>
    </span>
  )
}

export function AgentStatus({ status, label, size = 14, showLabel = true, className = '' }: AgentStatusProps) {
  const reduce = useReducedMotion()
  const text = label ?? STATUS_LABEL[status]
  if (!showLabel) return <StatusMark status={status} size={size} label={text} />
  return (
    <span className={`inline-flex items-center gap-1.5 ${className}`}>
      <StatusMark status={status} size={size} label="" />
      <span className="relative inline-grid overflow-hidden text-[12px] leading-4" aria-live="polite">
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span
            key={text}
            className={`whitespace-nowrap ${status === 'waiting' ? 'text-[var(--warn-ink)]' : status === 'idle' || status === 'done' ? 'text-ink-3' : 'text-ink-2'}`}
            initial={reduce ? false : { y: 8, opacity: 0, filter: 'blur(2px)' }}
            animate={{ y: 0, opacity: 1, filter: 'blur(0px)' }}
            exit={reduce ? { opacity: 0, transition: { duration: 0 } } : { y: -8, opacity: 0, filter: 'blur(2px)' }}
            transition={{ duration: reduce ? 0 : 0.15, ease: EASE }}
          >
            {text}
          </motion.span>
        </AnimatePresence>
      </span>
    </span>
  )
}
