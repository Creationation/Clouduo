import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useI18n, type TKey } from '../lib/i18n'
import { supabase } from '../lib/supabase'
import { signBatch } from '../lib/urls'
import { setViewerList } from '../lib/viewerStore'
import { useQueue } from '../lib/queue'
import { useExports } from '../lib/exports'
import { useAuth } from '../lib/auth'
import { useToast } from '../lib/toast'
import { uploadErrorKey } from '../lib/uploadErrors'
import { filesFromInput } from '../lib/dropFiles'
import {
  deleteTask,
  getTask,
  listTasks,
  onTasks,
  taskCounts,
  tasksVersion,
  type Task,
  type TaskItem,
} from '../lib/tasks'
import { fmtBytes, fmtEta, fmtSpeed } from '../lib/speed'
import PageHeader, { EmojiTile } from '../components/PageHeader'
import { Button, EmptyState, Spinner } from '../components/ui'
import { IconChevron } from '../components/icons'
import FileChoiceSheet from '../components/FileChoiceSheet'
import { cleanTaskFromPhone } from '../lib/cleanTask'
import { outcomeText } from '../components/CleanupPrompter'
import { CleanResultSheet } from '../components/CleanSheets'
import type { CleanReport } from '../lib/gallery'
import { gallery } from '../lib/gallery'
import type { FileRow, Scope } from '../lib/types'

type T = (k: TKey) => string

function when(ts: number, locale: string, t: T) {
  const d = new Date(ts)
  const hm = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
  if (d.toDateString() === new Date().toDateString()) return `${t('tasks.today')} · ${hm}`
  if (d.toDateString() === new Date(Date.now() - 86400000).toDateString())
    return `${t('tasks.yesterday')} · ${hm}`
  return `${d.toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short' })} · ${hm}`
}

function title(task: Task, t: T, otherName?: string) {
  if (task.kind === 'export') return t('tasks.exportTitle')
  if (task.dest === 'send') return `${t('tasks.sendTo')} ${otherName ?? ''}`.trim()
  return `${t('tasks.upload')} · ${task.dest === 'shared' ? t('tasks.dest.shared') : t('tasks.dest.personal')}`
}

const fmtDur = (s: number) => (s < 1 ? '< 1 s' : fmtEta(s))

function durationOf(task: Task) {
  const end = task.finishedAt ?? (taskCounts(task).pending ? Date.now() : task.updatedAt)
  return Math.max(0, (end - task.createdAt) / 1000)
}

function StatusPill({ task, t }: { task: Task; t: T }) {
  const c = taskCounts(task)
  if (c.pending) {
    const pct = Math.floor(((c.done + c.error) / Math.max(1, c.total)) * 100)
    return <span className="status-chip wait">⏳ {pct}%</span>
  }
  if (c.error) return <span className="status-chip bad">⚠ {c.error}</span>
  return <span className="status-chip ok">✓ {t('tasks.finished')}</span>
}

/** Lignes cloud et miniatures signées d'une liste d'identifiants. */
function useRows(ids: string[]) {
  const [rows, setRows] = useState<Map<string, FileRow> | null>(null)
  const [urls, setUrls] = useState<Record<string, string>>({})
  const key = ids.join(',')
  useEffect(() => {
    let alive = true
    ;(async () => {
      const map = new Map<string, FileRow>()
      for (let i = 0; i < ids.length; i += 80) {
        const { data } = await supabase.from('files').select('*').in('id', ids.slice(i, i + 80))
        for (const r of (data ?? []) as FileRow[]) map.set(r.id, r)
      }
      if (!alive) return
      setRows(map)
      const keys = [...map.values()].map((r) => r.thumb_key).filter(Boolean) as string[]
      if (keys.length) {
        const u = await signBatch(keys).catch(() => ({}))
        if (alive) setUrls(u)
      }
    })()
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return { rows, urls }
}

// ==========================================================================
// Liste
// ==========================================================================

type ListFilter = 'all' | 'upload' | 'export' | 'error'

export default function Tasks() {
  const { t, lang } = useI18n()
  const { other } = useAuth()
  const nav = useNavigate()
  const v = useSyncExternalStore(onTasks, tasksVersion)
  const [tasks, setTasks] = useState<Task[] | null>(null)
  const [filter, setFilter] = useState<ListFilter>('all')
  const locale = lang === 'de' ? 'de-AT' : 'fr-FR'

  useEffect(() => {
    listTasks().then((x) => setTasks([...x]))
  }, [v])

  const shown = (tasks ?? []).filter((task) =>
    filter === 'all' ? true : filter === 'error' ? taskCounts(task).error > 0 : task.kind === filter,
  )
  const stripIds = shown.flatMap((task) =>
    task.items.filter((i) => i.fileId).slice(0, 4).map((i) => i.fileId as string),
  )
  const { rows, urls } = useRows(stripIds)

  return (
    <div className="safe-top mx-auto max-w-2xl px-4">
      <PageHeader title={t('tasks.title')} sub={t('tasks.sub')} />

      <div className="no-scrollbar -mx-4 mb-5 overflow-x-auto px-4">
        <div className="seg">
          {([
            ['all', t('logs.all')],
            ['upload', `⬆️ ${t('tasks.uploads')}`],
            ['export', `📲 ${t('tasks.exports')}`],
            ['error', `⚠️ ${t('tasks.withErrors')}`],
          ] as [ListFilter, string][]).map(([k, label]) => (
            <button key={k} onClick={() => setFilter(k)} className={filter === k ? 'seg-on' : ''}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {!tasks ? (
        <div className="flex justify-center py-16 text-[var(--color-muted)]">
          <Spinner />
        </div>
      ) : shown.length === 0 ? (
        <EmptyState emoji="🗂️">{t('tasks.empty')}</EmptyState>
      ) : (
        <ul className="space-y-3">
          {shown.map((task) => {
            const c = taskCounts(task)
            const up = task.kind === 'upload'
            const dur = durationOf(task)
            const strip = task.items.filter((i) => i.fileId).slice(0, 4)
            return (
              <li key={task.id}>
                <button
                  onClick={() => nav(`/tasks/${task.id}`)}
                  className="glass block w-full rounded-[24px] p-4 text-left transition active:scale-[0.98]"
                >
                  <div className="flex items-center gap-3">
                    <EmojiTile
                      emoji={up ? (task.dest === 'send' ? '💌' : '⬆️') : '📲'}
                      tint={up ? (task.dest === 'send' ? 'pink' : 'violet') : 'blue'}
                      size="lg"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[0.98rem] font-bold">{title(task, t, other?.display_name)}</p>
                      <p className="truncate text-xs font-medium text-[var(--color-muted)]">
                        {when(task.createdAt, locale, t)}
                      </p>
                    </div>
                    <StatusPill task={task} t={t} />
                  </div>

                  {/* Aperçu des fichiers */}
                  <div className="mt-3 grid grid-cols-5 gap-1.5">
                    {strip.map((it) => {
                      const r = rows?.get(it.fileId as string)
                      const u = r?.thumb_key ? urls[r.thumb_key] : undefined
                      return (
                        <span key={it.qid} className="tile block aspect-square overflow-hidden bg-[var(--seg-bg)]">
                          {u ? (
                            <img src={u} alt="" loading="lazy" className="h-full w-full object-cover" />
                          ) : (
                            <span className="flex h-full items-center justify-center text-lg">
                              {r ? (r.kind === 'video' ? '🎬' : r.kind === 'other' ? '📄' : '🖼️') : rows ? '❓' : ''}
                            </span>
                          )}
                        </span>
                      )
                    })}
                    {c.total > strip.length && (
                      <span className="tile flex aspect-square items-center justify-center bg-[var(--seg-bg)] text-sm font-bold">
                        +{c.total - strip.length}
                      </span>
                    )}
                  </div>

                  {/* Chiffres */}
                  <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-xs font-semibold text-[var(--color-muted)]">
                    <span>🗂️ {c.total}</span>
                    <span>📦 {fmtBytes(c.bytes)}</span>
                    <span>⏱️ {fmtDur(dur)}</span>
                    {dur > 0 && !c.pending && <span>⚡ {fmtSpeed(c.bytes / dur).split(' · ')[0]}</span>}
                    {c.done > 0 && <span className="text-[var(--color-success)]">✓ {c.done}</span>}
                    {c.error > 0 && <span className="text-[var(--color-danger)]">⚠ {c.error}</span>}
                  </div>
                  <div className="mt-2 flex h-1.5 overflow-hidden rounded-full bg-[var(--seg-bg)]">
                    <span style={{ width: `${(c.done / c.total) * 100}%`, background: 'var(--color-success)' }} />
                    <span style={{ width: `${(c.error / c.total) * 100}%`, background: 'var(--color-danger)' }} />
                  </div>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

// ==========================================================================
// Détail
// ==========================================================================

type CellKind = 'ok' | 'trash' | 'lost' | 'error' | 'pending' | 'removed'
interface Cell {
  kind: CellKind
  item: TaskItem
  row?: FileRow
  url?: string
}
type ItemFilter = 'all' | 'ok' | 'error'

const ICON: Record<CellKind, string> = {
  ok: '✓',
  trash: '🗑️',
  lost: '❓',
  error: '⚠️',
  pending: '⏳',
  removed: '✕',
}

export function TaskDetail() {
  const { id } = useParams()
  const { t, lang } = useI18n()
  const { other } = useAuth()
  const { show: toast } = useToast()
  const queue = useQueue()
  const exportsCtx = useExports()
  const nav = useNavigate()
  const v = useSyncExternalStore(onTasks, tasksVersion)
  const [task, setTask] = useState<Task | null | undefined>(undefined)
  const [choice, setChoice] = useState<Cell | null>(null)
  const [view, setView] = useState<'grid' | 'list'>('grid')
  const [filter, setFilter] = useState<ItemFilter>('all')
  const [toPick, setToPick] = useState<string[]>([])
  const [cleaning, setCleaning] = useState(false)
  const [cleanResult, setCleanResult] = useState<CleanReport | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  const locale = lang === 'de' ? 'de-AT' : 'fr-FR'

  useEffect(() => {
    getTask(id ?? '').then((x) => setTask(x ? { ...x, items: x.items.map((i) => ({ ...i })) } : null))
  }, [id, v])

  const ids = useMemo(
    () => (task?.items ?? []).map((i) => i.fileId).filter(Boolean) as string[],
    [task],
  )
  const { rows, urls } = useRows(ids)

  if (task === undefined) return null
  if (task === null)
    return (
      <div className="safe-top mx-auto max-w-2xl px-4">
        <EmptyState emoji="❓">{t('tasks.gone')}</EmptyState>
      </div>
    )

  const cells: Cell[] = task.items.map((item) => {
    const row = item.fileId ? rows?.get(item.fileId) : undefined
    if (row) {
      const url = row.thumb_key ? urls[row.thumb_key] : undefined
      return { kind: row.deleted_at ? 'trash' : 'ok', item, row, url }
    }
    if (item.status === 'error') return { kind: 'error', item }
    if (item.status === 'removed') return { kind: 'removed', item }
    if (item.status === 'pending') return { kind: 'pending', item }
    return { kind: rows ? 'lost' : 'pending', item }
  })
  const count = (k: CellKind) => cells.filter((x) => x.kind === k).length
  const c = taskCounts(task)
  const dur = durationOf(task)
  const up = task.kind === 'upload'
  const okRows = cells.filter((x) => x.kind === 'ok' && x.row?.kind !== 'other').map((x) => x.row as FileRow)
  const isFailed = (x: Cell) => x.kind === 'error' || x.kind === 'removed' || x.kind === 'lost'
  const failed = cells.filter(isFailed)
  const visible = cells.filter((x) =>
    filter === 'all' ? true : filter === 'ok' ? x.kind === 'ok' || x.kind === 'trash' : x.kind !== 'ok' && x.kind !== 'trash',
  )

  const open = (row: FileRow) => {
    if (row.kind === 'other') return
    setViewerList(okRows)
    nav(`/view/${row.scope}/${row.id}`)
  }

  // --- Reprise propre des échecs -------------------------------------------
  const retry = async (targets: Cell[]) => {
    const qids = targets.map((x) => x.item.qid)
    if (up) {
      const missing = queue.retryMany(qids)
      const relaunched = qids.length - missing.length
      if (relaunched) toast(`🔄 ${relaunched} ${t('tasks.relaunched')}`, 'success')
      if (missing.length) {
        // Le fichier n'est plus sur l'appareil (app fermée pendant un gros
        // envoi, file vidée) : on le redemande, il reprendra à sa place.
        setToPick(missing)
        picker.current?.click()
      }
      return
    }
    const missing = exportsCtx.retryMany(qids)
    if (missing.length) {
      const byQid = new Map(task.items.map((i) => [i.qid, i]))
      const reuse = new Map<string, string>()
      for (const q of missing) {
        const f = byQid.get(q)?.fileId
        if (f) reuse.set(f, q)
      }
      const { data } = await supabase.from('files').select('*').in('id', [...reuse.keys()]).is('deleted_at', null)
      await exportsCtx.add((data ?? []) as FileRow[], reuse)
    }
    toast(`🔄 ${qids.length} ${t('tasks.relaunched')}`, 'success')
  }

  const onPicked = async (list: FileList | null) => {
    const files = filesFromInput(list)
    if (!files.length) return
    const byQid = new Map(task.items.map((i) => [i.qid, i]))
    const reuse = new Map<string, string>()
    for (const q of toPick) {
      const it = byQid.get(q)
      if (it) reuse.set(`${it.name}|${it.size}`, q)
    }
    const wanted = files.filter((f) => reuse.has(`${f.name}|${f.size}`))
    if (!wanted.length) {
      toast(t('tasks.noMatch'), 'error')
      return
    }
    await queue.add(wanted, {
      scope: (task.dest === 'shared' ? 'shared' : 'personal') as Scope,
      folderId: task.folderId ?? null,
      sendToUserId: task.dest === 'send' ? other?.id : undefined,
      note: task.note,
      reuse,
    })
    toast(`🔄 ${wanted.length} ${t('tasks.relaunched')}`, 'success')
    setToPick([])
  }

  const reasonOf = (x: Cell) => {
    if (x.kind === 'lost') return t('tasks.why.lost')
    if (x.kind === 'removed') return t('tasks.why.removed')
    if (x.kind === 'trash') return t('tasks.why.trash')
    if (x.item.error) {
      const k = uploadErrorKey(x.item.error)
      return k ? t(k) : x.item.error
    }
    return ''
  }

  const avg = dur > 0 ? fmtSpeed(c.bytes / dur).split(' · ') : ['…', '']

  return (
    <div className="safe-top mx-auto max-w-3xl px-4">
      <PageHeader
        title={title(task, t, other?.display_name)}
        sub={when(task.createdAt, locale, t)}
        left={
          <button onClick={() => nav('/tasks')} className="icon-btn" aria-label={t('action.back')}>
            <IconChevron size={18} />
          </button>
        }
      />

      {/* Chiffres clés */}
      <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="stat-mini">
          <span>🗂️ {t('common.files')}</span>
          <strong>{c.total}</strong>
          <em>
            ✓ {c.done} · ⚠ {c.error}
            {c.pending ? ` · ⏳ ${c.pending}` : ''}
          </em>
        </div>
        <div className="stat-mini">
          <span>📦 {t('transfer.data')}</span>
          <strong>{fmtBytes(c.bytes)}</strong>
          <em>{up ? t('tasks.upload') : t('tasks.export')}</em>
        </div>
        <div className="stat-mini">
          <span>⏱️ {t('tasks.duration')}</span>
          <strong>{fmtDur(dur)}</strong>
          <em>{c.pending ? t('tasks.pending') : t('tasks.finished')}</em>
        </div>
        <div className="stat-mini">
          <span>⚡ {t('tasks.avgSpeed')}</span>
          <strong>{avg[0]}</strong>
          <em>{avg[1]}</em>
        </div>
      </div>
      {task.note && <p className="bubble mb-4">{task.note}</p>}

      {/* Échecs : la cause, et de quoi reprendre */}
      {failed.length > 0 && (
        <section className="error-card mb-4">
          <div className="flex items-center gap-3">
            <EmojiTile emoji="⚠️" tint="red" size="lg" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold">
                {failed.length} {t('tasks.failedFiles')}
              </p>
              <p className="line-clamp-2 text-xs font-medium text-[var(--color-muted)]">
                {[...new Set(failed.map(reasonOf).filter(Boolean))].slice(0, 2).join(' · ')}
              </p>
            </div>
          </div>
          <Button onClick={() => void retry(failed)} className="mt-3 w-full py-2.5">
            🔄 {t('tasks.retryAll')} ({failed.length})
          </Button>
          {up && (
            <p className="mt-2 text-center text-[11px] font-medium text-[var(--color-muted)]">
              {t('tasks.retryHint')}
            </p>
          )}
        </section>
      )}

      {/* Effacer du téléphone (application Android, envois réussis) */}
      {up && gallery() && c.done > 0 && (
        <div className="list-group mb-4">
          {task.cleaned ? (
            <div className="list-row">
              <span className="emoji-tile tint-mint">🧹</span>
              <span className="flex-1 text-sm">
                {task.cleaned.trashed > 0
                  ? `✅ ${task.cleaned.trashed} ${t('free.doneTrashed')} · ${fmtBytes(task.cleaned.bytes)}`
                  : t('free.noneOnPhone')}
              </span>
            </div>
          ) : (
            <button
              disabled={cleaning}
              onClick={async () => {
                setCleaning(true)
                try {
                  const o = await cleanTaskFromPhone(task)
                  if (o.kind === 'done') setCleanResult(o.report)
                  else {
                    const m = outcomeText(o, t as never)
                    toast(m.text, m.kind, 8000)
                  }
                } catch (e) {
                  toast(e instanceof Error ? e.message : String(e), 'error')
                } finally {
                  setCleaning(false)
                }
              }}
              className="list-row"
            >
              <span className="emoji-tile tint-mint">{cleaning ? <Spinner className="h-4 w-4" /> : '🧹'}</span>
              <span className="flex-1">
                {t('free.taskButton')}
                <span className="block text-xs font-medium text-[var(--color-muted)]">{t('free.toggleHint')}</span>
              </span>
              <span className="list-chevron">›</span>
            </button>
          )}
        </div>
      )}

      {/* Filtres et vue */}
      <div className="mb-3 flex items-center gap-2">
        <div className="seg flex-1">
          {([
            ['all', `${t('logs.all')} · ${cells.length}`],
            ['ok', `✓ ${count('ok') + count('trash')}`],
            ['error', `⚠ ${cells.length - count('ok') - count('trash')}`],
          ] as [ItemFilter, string][]).map(([k, label]) => (
            <button key={k} onClick={() => setFilter(k)} className={`flex-1 ${filter === k ? 'seg-on' : ''}`}>
              {label}
            </button>
          ))}
        </div>
        <button onClick={() => setView(view === 'grid' ? 'list' : 'grid')} className="icon-btn" aria-label="vue">
          {view === 'grid' ? '☰' : '▦'}
        </button>
      </div>

      {!rows && ids.length > 0 ? (
        <div className="flex justify-center py-16 text-[var(--color-muted)]">
          <Spinner />
        </div>
      ) : view === 'grid' ? (
        <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-5">
          {visible.map((x) => (
            <div key={x.item.qid} className="relative" title={x.item.name}>
              {x.row ? (
                <button
                  onClick={() => setChoice(x)}
                  className={`tile relative block aspect-square w-full overflow-hidden bg-[var(--color-surface-2)] ${x.kind === 'trash' ? 'grayscale' : ''}`}
                >
                  {x.url ? (
                    <img src={x.url} alt={x.item.name} loading="lazy" className="h-full w-full object-cover" />
                  ) : (
                    <span className="flex h-full w-full flex-col items-center justify-center gap-1 p-1 text-2xl">
                      {x.row.kind === 'video' ? '🎬' : x.row.kind === 'other' ? '📄' : '🖼️'}
                      <span className="w-full truncate text-[10px] text-[var(--color-muted)]">{x.item.name}</span>
                    </span>
                  )}
                  {x.kind === 'trash' && <span className="cell-tag">🗑️ {t('tasks.trash')}</span>}
                  {x.item.status === 'dedup' && <span className="cell-tag cell-tag-soft">🔁 {t('tasks.dedup')}</span>}
                </button>
              ) : (
                <button
                  onClick={() => setChoice(x)}
                  className="tile flex aspect-square w-full flex-col items-center justify-center gap-1 bg-[var(--seg-bg)] p-2 text-center"
                >
                  <span className="text-2xl">{ICON[x.kind]}</span>
                  <span className="text-[10px] font-bold">{t(`tasks.one.${x.kind}` as TKey)}</span>
                  <span className="w-full truncate text-[10px] text-[var(--color-muted)]">{x.item.name}</span>
                  {isFailed(x) && (
                    <span className="text-[10px] font-bold text-[var(--color-accent)]">🔄 {t('upload.retry')}</span>
                  )}
                </button>
              )}
            </div>
          ))}
        </div>
      ) : (
        <ul className="list-group">
          {visible.map((x) => (
            <li key={x.item.qid} className="list-row">
              <button
                onClick={() => setChoice(x)}
                className="tile block h-11 w-11 shrink-0 overflow-hidden bg-[var(--seg-bg)]"
              >
                {x.url ? (
                  <img src={x.url} alt="" loading="lazy" className={`h-full w-full object-cover ${x.kind === 'trash' ? 'grayscale' : ''}`} />
                ) : (
                  <span className="flex h-full items-center justify-center">{ICON[x.kind]}</span>
                )}
              </button>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{x.item.name}</p>
                <p className="truncate text-xs font-medium text-[var(--color-muted)]">
                  {fmtBytes(x.item.size)} · {ICON[x.kind]} {t(`tasks.one.${x.kind}` as TKey)}
                  {reasonOf(x) ? ` · ${reasonOf(x)}` : ''}
                </p>
              </div>
              {isFailed(x) && (
                <button onClick={() => void retry([x])} className="pill pill-on px-2.5 py-1 text-xs">
                  🔄
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      <FileChoiceSheet
        file={choice?.row ?? null}
        name={choice && !choice.row ? choice.item.name : undefined}
        onClose={() => setChoice(null)}
        onView={choice?.row && choice.kind === 'ok' && choice.row.kind !== 'other' ? () => open(choice.row as FileRow) : undefined}
        extra={
          choice && isFailed(choice)
            ? [{ emoji: '🔄', tint: 'blue', label: t('tasks.retryOne'), run: () => void retry([choice]) }]
            : []
        }
        hint={choice && reasonOf(choice) ? `${ICON[choice.kind]} ${reasonOf(choice)}` : undefined}
      />

      <CleanResultSheet report={cleanResult} onClose={() => setCleanResult(null)} />

      <input
        ref={picker}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          void onPicked(e.target.files)
          e.target.value = ''
        }}
      />

      <div className="mt-8 text-center">
        <button
          onClick={async () => {
            await deleteTask(task.id)
            nav('/tasks')
          }}
          className="pill pill-danger"
        >
          🧹 {t('tasks.forget')}
        </button>
      </div>
    </div>
  )
}
