import { useEffect, useState, useSyncExternalStore } from 'react'
import { listTasks, onTasks, setTaskMeta, taskCounts, tasksVersion, type Task } from '../lib/tasks'
import { cleanTaskFromPhone, type CleanOutcome } from '../lib/cleanTask'
import { useI18n } from '../lib/i18n'
import { useToast } from '../lib/toast'
import { fmtBytes } from '../lib/speed'
import BottomSheet from './BottomSheet'
import { EmojiTile } from './PageHeader'
import { Button, Spinner } from './ui'
import { CleanResultSheet } from './CleanSheets'
import type { CleanReport } from '../lib/gallery'

/** Message lisible pour le résultat d'un effacement sur le téléphone. */
export function outcomeText(o: CleanOutcome, t: (k: never) => string): { text: string; kind: 'success' | 'info' | 'error' } {
  const T = t as (k: string) => string
  if (o.kind === 'blocked') return { text: T(`free.blocked.${o.reason}`), kind: 'error' }
  if (o.kind === 'none') return { text: T('free.noneOnPhone'), kind: 'info' }
  const r = o.report
  if (!r.confirmed && !r.trashed.length) return { text: T('free.cancelled'), kind: 'info' }
  const parts = [`✅ ${r.trashed.length} ${T('free.doneTrashed')} · ${fmtBytes(r.bytes)}`]
  if (r.rejected.length) parts.push(`🛡️ ${r.rejected.length} ${T('free.rejected')}`)
  return { text: parts.join(' · '), kind: r.rejected.length ? 'info' : 'success' }
}

/**
 * Quand un envoi lancé avec « effacer du téléphone après l'envoi » se
 * termine, on propose l'effacement, une fois, au premier plan. Jamais
 * d'effacement sans ce geste explicite et la confirmation d'Android.
 */
export default function CleanupPrompter() {
  const { t } = useI18n()
  const { show: toast } = useToast()
  const v = useSyncExternalStore(onTasks, tasksVersion)
  const [task, setTask] = useState<Task | null>(null)
  const [busy, setBusy] = useState(false)
  const [wake, setWake] = useState(0)
  const [result, setResult] = useState<CleanReport | null>(null)

  useEffect(() => {
    if (task) return
    listTasks().then((all) => {
      const ready = all.find(
        (x) => x.kind === 'upload' && x.cleanAfter && x.finishedAt && !x.cleanAsked && taskCounts(x).done > 0,
      )
      if (ready && !document.hidden) setTask(ready)
    })
  }, [v, task, wake])

  // Revenu au premier plan : regarder s'il y a une proposition en attente.
  useEffect(() => {
    const onVisible = () => !document.hidden && setWake((w) => w + 1)
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [])

  if (!task) return result ? <CleanResultSheet report={result} onClose={() => setResult(null)} /> : null
  const c = taskCounts(task)

  const later = async () => {
    await setTaskMeta(task.id, { cleanAsked: true })
    setTask(null)
  }
  const go = async () => {
    setBusy(true)
    try {
      const o = await cleanTaskFromPhone(task)
      if (o.kind === 'done') setResult(o.report)
      else {
        const m = outcomeText(o, t as never)
        toast(m.text, m.kind, 8000)
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      setBusy(false)
      setTask(null)
    }
  }

  return (
    <BottomSheet open onClose={() => void later()} title={t('free.afterTitle')}>
      <div className="flex items-center gap-3 p-4">
        <EmojiTile emoji="🧹" tint="mint" size="lg" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold">
            ✅ {c.done} {t('free.afterDone')} · {fmtBytes(c.bytes)}
          </p>
          <p className="text-xs font-medium text-[var(--color-muted)]">{t('free.afterText')}</p>
        </div>
      </div>
      <div className="flex flex-col gap-2 p-3">
        <Button variant="danger" onClick={() => void go()} disabled={busy} className="w-full py-3">
          {busy ? <Spinner /> : `🧹 ${t('free.afterYes')}`}
        </Button>
        <Button variant="ghost" onClick={() => void later()} disabled={busy} className="w-full">
          {t('free.afterLater')}
        </Button>
      </div>
    </BottomSheet>
  )
}
