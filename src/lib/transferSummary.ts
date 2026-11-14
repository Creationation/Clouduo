import { useSyncExternalStore } from 'react'
import { useQueue } from './queue'
import { useExports } from './exports'
import { meter, onSpeed, speedVersion } from './speed'

export interface Summary {
  /** fichiers terminés / total de la série en cours */
  done: number
  total: number
  failed: number
  active: number
  /** octets envoyés / à envoyer pour la série en cours */
  sent: number
  bytes: number
  /** 0..100 */
  percent: number
  /** octets par seconde */
  speed: number
  /** secondes restantes (NaN si inconnu) */
  eta: number
  current?: string
  /** en attente du réseau */
  offline: boolean
}

function summarize(
  rows: { id: string; size: number; createdAt: number; state: 'active' | 'running' | 'done' | 'failed' | 'other'; name: string; progress?: number }[],
): Summary {
  const live = rows.filter((r) => r.state === 'active' || r.state === 'running')
  // La « série » commence au plus ancien travail encore en cours : les
  // envois terminés la veille ne faussent pas le pourcentage.
  const since = live.length ? Math.min(...live.map((r) => r.createdAt)) : Infinity
  const serie = rows.filter((r) => r.createdAt >= since && r.state !== 'other')
  let sent = 0
  let bytes = 0
  let speed = 0
  let done = 0
  let failed = 0
  let current: string | undefined
  for (const r of serie) {
    if (r.state === 'failed') {
      failed++
      continue
    }
    bytes += r.size
    if (r.state === 'done') {
      done++
      sent += r.size
    } else if (r.state === 'running') {
      const m = meter(r.id)
      const loaded = m ? m.loaded : (r.progress ?? 0) * r.size
      sent += Math.min(r.size || loaded, loaded)
      if (m) speed += m.speed
      current = r.name
    }
  }
  const remaining = Math.max(0, bytes - sent)
  return {
    done,
    total: serie.length,
    failed,
    active: live.length,
    sent,
    bytes,
    percent: bytes ? Math.min(100, (sent / bytes) * 100) : 0,
    speed,
    eta: speed > 0 ? remaining / speed : NaN,
    current,
    offline: live.length > 0 && !navigator.onLine,
  }
}

/** Résumé en direct des envois et des enregistrements. */
export function useTransferSummary(): { up: Summary; down: Summary } {
  useSyncExternalStore(onSpeed, speedVersion)
  const q = useQueue()
  const ex = useExports()
  const up = summarize(
    (q.items ?? []).map((i) => ({
      id: i.id,
      size: i.size,
      createdAt: i.createdAt,
      name: i.name,
      progress: i.progress,
      state:
        i.status === 'uploading' || i.status === 'processing'
          ? 'running'
          : i.status === 'pending'
            ? 'active'
            : i.status === 'done' || i.status === 'dedup'
              ? 'done'
              : i.status === 'error'
                ? 'failed'
                : 'other',
    })),
  )
  const down = summarize(
    (ex.items ?? []).map((i) => ({
      id: i.id,
      size: i.size ?? 0,
      createdAt: i.createdAt,
      name: i.name,
      progress: i.progress,
      state:
        i.status === 'running'
          ? 'running'
          : i.status === 'pending'
            ? 'active'
            : i.status === 'done'
              ? 'done'
              : 'failed',
    })),
  )
  return { up, down }
}
