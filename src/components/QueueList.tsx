import { useSyncExternalStore } from 'react'
import { useAuth } from '../lib/auth'
import { useNavigate } from 'react-router-dom'
import { meter, onSpeed, speedVersion, fmtBytes, fmtEta, fmtSpeed } from '../lib/speed'
import { useQueue } from '../lib/queue'
import { useI18n } from '../lib/i18n'
import { uploadErrorKey } from '../lib/uploadErrors'
import { formatBytes } from './ui'
import type { QueueItem } from '../lib/db'

// L'erreur brute du navigateur ne parle qu'aux développeurs: on la précède
// d'une phrase utile quand on sait de quoi il s'agit. Le message d'origine
// reste affiché à la suite: une capture d'écran doit suffire à trouver la
// vraie cause (un faux « mémoire pleine » l'a déjà cachée).
function humanError(raw: string, t: ReturnType<typeof useI18n>['t']): string {
  const key = uploadErrorKey(raw)
  return key ? `${t(key)} (${raw})` : raw
}

function StatusPill({ item }: { item: QueueItem }) {
  const { t } = useI18n()
  const nav = useNavigate()
  const map: Record<string, { label: string; cls: string }> = {
    pending: { label: '…', cls: 'text-[var(--color-muted)]' },
    processing: { label: '⚙', cls: 'text-[var(--color-muted)]' },
    uploading: { label: '⬆️', cls: 'text-[var(--color-accent)]' },
    paused: { label: '⏸', cls: 'text-[var(--color-muted)]' },
    done: { label: '✓', cls: 'text-[var(--color-success)]' },
    dedup: { label: t('upload.dedup'), cls: 'text-[var(--color-success)]' },
    error: { label: '⚠', cls: 'text-[var(--color-danger)]' },
  }
  const s = map[item.status] ?? map.pending
  // Terminé ou déjà présent: un appui ouvre le fichier là où il est rangé.
  // Une photo de 2024 se range en 2024 dans la galerie, pas en haut: sans ce
  // lien, « déjà sauvegardé » ressemblait à « perdu ».
  if ((item.status === 'done' || item.status === 'dedup') && item.fileId) {
    return (
      <button
        onClick={() => nav(`/view/${item.scope}/${item.fileId}`)}
        className={`text-right text-xs font-medium ${s.cls}`}
      >
        {s.label} · <span className="underline">{t('upload.show')}</span>
      </button>
    )
  }
  return <span className={`text-xs font-medium ${s.cls}`}>{s.label}</span>
}

/** Ligne de détail : taille, étape, et pendant l'envoi pourcentage, octets,
 *  débit et temps restant. */
function ItemDetail({ item }: { item: QueueItem }) {
  const { t } = useI18n()
  const { other } = useAuth()
  useSyncExternalStore(onSpeed, speedVersion)
  const size = formatBytes(item.size)
  if (item.status === 'uploading') {
    const m = meter(item.id)
    const loaded = m?.loaded ?? item.progress * item.size
    const pct = Math.floor((loaded / Math.max(1, item.size)) * 100)
    const eta = m && m.speed > 0 ? (item.size - loaded) / m.speed : NaN
    return (
      <>
        <strong className="text-[var(--color-accent)]">{pct}%</strong> · {fmtBytes(loaded)} / {size}
        {m && m.speed > 0 ? ` · ⚡ ${fmtSpeed(m.speed)} · ⏱️ ${fmtEta(eta)}` : ''}
      </>
    )
  }
  if (item.status === 'processing') return <>{size} · ⚙️ {t('transfer.preparing')}</>
  if (item.status === 'pending')
    return <>{size} · {!navigator.onLine ? `📶 ${t('transfer.waitNet')}` : item.hash && !item.uploadId && !item.r2_key ? `✅ ${t('transfer.ready')}` : `⏳ ${t('transfer.queued')}`}</>
  if (item.status === 'paused') return <>{size} · ⏸ {Math.floor(item.progress * 100)}%</>
  if (item.atRecipient)
    return (
      <>
        {size} · <span className="font-semibold text-[var(--color-warning)]">🔁 {t('dupes.alreadyThere')} {other?.display_name}</span>
      </>
    )
  return <>{size}</>
}

export default function QueueList() {
  const { items, pause, resume, retry, remove, clearFinished } = useQueue()
  const { t } = useI18n()
  if (items.length === 0) return null

  const anyFinished = items.some((i) => i.status === 'done' || i.status === 'dedup')

  return (
    <div className="mt-2">
      <div className="section-head">
        <p className="section-label">
          📤 {t('upload.queue')} · {items.length}
        </p>
        {anyFinished && (
          <button
            onClick={clearFinished}
            className="pill text-xs"
          >
            {t('upload.clear')}
          </button>
        )}
      </div>
      <ul className="list-group">
        {items.map((item) => (
          <li key={item.id} className="border-t border-[var(--color-border)] px-4 py-3 first:border-t-0">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">
                  {item.kind === 'video' ? '🎬' : item.kind === 'photo' ? '🖼️' : '📄'} {item.name}
                </p>
                <p className="text-xs font-medium text-[var(--color-muted)]">
                  <ItemDetail item={item} />
                  {item.error ? ` · ${humanError(item.error, t)}` : ''}
                </p>
              </div>
              <StatusPill item={item} />
              <div className="flex gap-1">
                {item.status === 'uploading' && (
                  <button
                    onClick={() => pause(item.id)}
                    className="pill px-2.5 py-1 text-xs"
                  >
                    ⏸ {t('upload.pause')}
                  </button>
                )}
                {item.status === 'paused' && (
                  <button
                    onClick={() => resume(item.id)}
                    className="pill px-2.5 py-1 text-xs"
                  >
                    ▶️ {t('upload.resume')}
                  </button>
                )}
                {item.status === 'error' && (
                  <button
                    onClick={() => retry(item.id)}
                    className="pill pill-on px-2.5 py-1 text-xs"
                  >
                    🔄 {t('upload.retry')}
                  </button>
                )}
                <button
                  onClick={() => remove(item.id)}
                  className="icon-btn h-7 w-7 text-xs text-[var(--color-muted)]"
                >
                  ✕
                </button>
              </div>
            </div>
            {(item.status === 'uploading' || item.status === 'paused') && (
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--seg-bg)]">
                <div
                  className="h-full rounded-full transition-all"
                  style={{
                    width: `${Math.round(item.progress * 100)}%`,
                    background: 'var(--grad-primary)',
                  }}
                />
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
