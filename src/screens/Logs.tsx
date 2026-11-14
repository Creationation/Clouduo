import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useI18n, type TKey } from '../lib/i18n'
import { useToast } from '../lib/toast'
import { useQueue } from '../lib/queue'
import { useExports } from '../lib/exports'
import { laneActive, laneSize, onLaneChange } from '../lib/lane'
import {
  clearLogs,
  deviceId,
  exportText,
  getLogs,
  markErrorsSeen,
  onLog,
  shipAll,
  type LogEntry,
  type LogLevel,
  KEEP_MS,
} from '../lib/log'
import { Button } from '../components/ui'
import PageHeader from '../components/PageHeader'

type Filter = 'all' | 'error' | 'warn' | 'upload' | 'export' | 'net'

const FILTERS: { id: Filter; key: TKey }[] = [
  { id: 'all', key: 'logs.all' },
  { id: 'error', key: 'logs.errors' },
  { id: 'warn', key: 'logs.warnings' },
  { id: 'upload', key: 'logs.uploads' },
  { id: 'export', key: 'logs.exports' },
  { id: 'net', key: 'logs.net' },
]

const PAGE = 200

// Version qui change à chaque nouvelle ligne : sert à re-rendre l'écran
// en direct, sans recopier le tableau à chaque fois.
let version = 0
const subscribeLog = (cb: () => void) =>
  onLog(() => {
    version++
    cb()
  })
const subscribeLane = (cb: () => void) => onLaneChange(cb)

function useOnline() {
  const [on, setOn] = useState(navigator.onLine)
  useEffect(() => {
    const up = () => setOn(true)
    const down = () => setOn(false)
    window.addEventListener('online', up)
    window.addEventListener('offline', down)
    return () => {
      window.removeEventListener('online', up)
      window.removeEventListener('offline', down)
    }
  }, [])
  return on
}

function match(e: LogEntry, f: Filter, debug: boolean): boolean {
  if (!debug && e.level === 'debug') return false
  switch (f) {
    case 'all':
      return true
    case 'error':
      return e.level === 'error'
    case 'warn':
      return e.level === 'warn'
    case 'upload':
      return e.cat === 'upload'
    case 'export':
      return e.cat === 'export'
    case 'net':
      return e.cat === 'net'
  }
}

const levelClass: Record<LogLevel, string> = {
  debug: 'log-debug',
  info: 'log-info',
  warn: 'log-warn',
  error: 'log-error',
}

function time(ts: number) {
  const d = new Date(ts)
  const today = new Date().toDateString() === d.toDateString()
  const hms = d.toLocaleTimeString('fr-FR')
  return today ? hms : `${d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' })} ${hms}`
}

function Row({ e }: { e: LogEntry }) {
  const [open, setOpen] = useState(false)
  return (
    <li className={`log-row ${levelClass[e.level]}`}>
      <button onClick={() => setOpen((v) => !v)} className="flex w-full items-start gap-3 text-left">
        <span className="log-bar" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 text-[11px] font-semibold text-[var(--color-muted)]">
            <span className="tabular-nums">{time(e.ts)}</span>
            <span className="log-cat">{e.cat}</span>
          </span>
          <span className="mt-0.5 block break-words text-sm font-medium">{e.msg}</span>
          {!open && e.data && (
            <span className="mt-0.5 block truncate text-xs text-[var(--color-muted)]">
              {summary(e.data)}
            </span>
          )}
        </span>
      </button>
      {open && e.data && (
        <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-black/20 p-3 text-[11px] leading-relaxed">
          {JSON.stringify(e.data, null, 2)}
        </pre>
      )}
    </li>
  )
}

function summary(d: Record<string, unknown>): string {
  return Object.entries(d)
    .filter(([k]) => k !== 'remote' && k !== 'stack' && k !== 'v')
    .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
    .join(' · ')
}

export default function Logs() {
  const { t } = useI18n()
  const { show } = useToast()
  const queue = useQueue()
  const exportsCtx = useExports()
  useSyncExternalStore(subscribeLog, () => version)
  const busy = useSyncExternalStore(subscribeLane, laneActive)
  const lane = useSyncExternalStore(subscribeLane, laneSize)
  const online = useOnline()
  const [filter, setFilter] = useState<Filter>('all')
  const debug = false
  const [q, setQ] = useState('')
  const [limit, setLimit] = useState(PAGE)
  const [sending, setSending] = useState(false)

  useEffect(() => {
    markErrorsSeen()
    return () => markErrorsSeen()
  }, [])

  const all = getLogs()
  const dayAgo = Date.now() - KEEP_MS
  let errors24 = 0
  let warns24 = 0
  for (const e of all) {
    if (e.ts < dayAgo) continue
    if (e.level === 'error') errors24++
    else if (e.level === 'warn') warns24++
  }

  const needle = q.trim().toLowerCase()
  const filtered = useMemo(
    () =>
      all.filter(
        (e) =>
          match(e, filter, debug) &&
          (!needle ||
            e.msg.toLowerCase().includes(needle) ||
            (e.data && JSON.stringify(e.data).toLowerCase().includes(needle))),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [all.length, all[all.length - 1]?.id, filter, debug, needle],
  )
  const shown = filtered.slice(-limit).reverse()

  const uploadsActive = queue.items.filter(
    (i) => i.status !== 'done' && i.status !== 'dedup' && i.status !== 'error',
  ).length
  const uploadsFailed = queue.items.filter((i) => i.status === 'error').length

  const copy = async () => {
    const text = await exportText(filtered)
    try {
      await navigator.clipboard.writeText(text)
      show(t('logs.copied'), 'success')
    } catch {
      // Presse-papiers refusé (WebView ancienne) : on retombe sur le fichier.
      download()
    }
  }

  const download = async () => {
    const text = await exportText(filtered)
    const blob = new Blob([text], { type: 'text/plain' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `bubucloud-journal-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.txt`
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(a.href), 5000)
  }

  const send = async () => {
    setSending(true)
    try {
      const n = await shipAll()
      show(`${n} ${t('logs.sent')}`, 'success')
    } catch {
      show(t('logs.sendFailed'), 'error')
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="safe-top mx-auto max-w-3xl px-4">
      <PageHeader emoji="🩺" tint="red" title={t('logs.title')} />
      <p className="-mt-2 text-center mb-5 text-sm font-medium text-[var(--color-muted)]">{t('logs.intro')}</p>

      {/* État en direct */}
      <section className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="glass stat-card rounded-2xl p-3">
          <p className="stat-label">⚙️ {t('logs.busy')}</p>
          <p className="mt-1 line-clamp-2 text-sm font-bold leading-snug">{busy ?? t('logs.idle')}</p>
          <p className="text-xs text-[var(--color-muted)]">
            {Math.max(0, lane - (busy ? 1 : 0))} {t('logs.waiting')}
          </p>
        </div>
        <div className="glass stat-card rounded-2xl p-3">
          <p className="stat-label">📤 {t('logs.uploads')}</p>
          <p className="stat-value">{uploadsActive}</p>
          <p className="text-xs text-[var(--color-muted)]">
            ⚠️ {uploadsFailed} · 📲 {exportsCtx.activeCount ?? 0}{' '}

          </p>
        </div>
        <div className="glass stat-card rounded-2xl p-3">
          <p className="stat-label">🚨 {t('logs.errors')}</p>
          <p className={`stat-value ${errors24 ? 'text-[var(--color-danger)]' : ''}`}>{errors24}</p>
          <p className="text-xs text-[var(--color-muted)]">
            {warns24} {t('logs.warnings')} {t('logs.last24')}
          </p>
        </div>
        <div className="glass stat-card rounded-2xl p-3">
          <p className="stat-label">📶 {t('logs.net')}</p>
          <p className="mt-1 flex items-center text-base font-bold">
            <span className={`mr-2 inline-block h-2.5 w-2.5 rounded-full ${online ? 'bg-[var(--color-success)]' : 'bg-[var(--color-danger)]'}`} />
            {online ? t('logs.online') : t('logs.offline')}
          </p>
          <p className="text-xs text-[var(--color-muted)]">
            {t('logs.version')} {__APP_VERSION__}
          </p>
          <p className="truncate text-xs text-[var(--color-muted)]">
            {__BUILD_TIME__} · #{deviceId()}
          </p>
        </div>
      </section>

      {/* Actions */}
      <div className="mb-4 flex flex-wrap gap-2">
        <Button onClick={copy}>📋 {t('logs.copy')}</Button>
        <Button variant="ghost" onClick={download}>
          💾 {t('logs.download')}
        </Button>
        <Button variant="ghost" onClick={send} disabled={sending}>
          📡 {t('logs.send')}
        </Button>
        <Button variant="ghost" onClick={() => void clearLogs()} className="ml-auto">
          🧹 {t('logs.clear')}
        </Button>
      </div>

      {/* Filtres */}
      <div className="mb-3 flex gap-2 overflow-x-auto pb-1">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            onClick={() => {
              setFilter(f.id)
              setLimit(PAGE)
            }}
            className={`chip ${filter === f.id ? 'chip-on' : ''}`}
          >
            {t(f.key)}
          </button>
        ))}
      </div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t('logs.search')}
          className="field min-w-0 flex-1"
        />
      </div>

      {shown.length === 0 ? (
        <p className="glass rounded-2xl p-8 text-center text-sm font-medium text-[var(--color-muted)]">
          ✨ {t('logs.empty')}
        </p>
      ) : (
        <ul className="glass divide-y divide-[var(--color-border)] rounded-2xl">
          {shown.map((e) => (
            <Row key={e.id} e={e} />
          ))}
        </ul>
      )}
      {filtered.length > limit && (
        <div className="mt-4 text-center">
          <Button variant="ghost" onClick={() => setLimit((l) => l + PAGE)}>
            {t('logs.more')} ({filtered.length - limit})
          </Button>
        </div>
      )}
    </div>
  )
}
