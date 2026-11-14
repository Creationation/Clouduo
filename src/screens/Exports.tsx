import { useExports } from '../lib/exports'
import { useI18n, type TKey } from '../lib/i18n'
import { isApp } from '../lib/saveFile'
import { Button, EmptyState, Spinner } from '../components/ui'
import type { ExportItem } from '../lib/db'
import PageHeader from '../components/PageHeader'
import TransferPanel from '../components/TransferPanel'
import BackgroundHint from '../components/BackgroundHint'
import { useSyncExternalStore } from 'react'
import { meter, onSpeed, speedVersion, fmtBytes, fmtEta, fmtSpeed } from '../lib/speed'

/** Pourcentage, octets, débit et temps restant d'un enregistrement en cours. */
function Progress({ item }: { item: ExportItem }) {
  useSyncExternalStore(onSpeed, speedVersion)
  const m = meter(item.id)
  if (item.status !== 'running') return null
  if (!m) return <p className="text-xs font-medium text-[var(--color-muted)]">⚙️ …</p>
  const total = m.total || item.size || 0
  const pct = total ? Math.floor((m.loaded / total) * 100) : 0
  const eta = m.speed > 0 && total ? (total - m.loaded) / m.speed : NaN
  return (
    <>
      <p className="text-xs font-medium text-[var(--color-muted)]">
        <strong className="text-[var(--color-accent)]">{pct}%</strong> · {fmtBytes(m.loaded)}
        {total ? ` / ${fmtBytes(total)}` : ''}
        {m.speed > 0 ? ` · ⚡ ${fmtSpeed(m.speed)} · ⏱️ ${fmtEta(eta)}` : ''}
      </p>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[var(--seg-bg)]">
        <div
          className="h-full rounded-full transition-all"
          style={{ width: `${pct}%`, background: 'var(--grad-primary)' }}
        />
      </div>
    </>
  )
}

function Pill({ item, t }: { item: ExportItem; t: (k: TKey) => string }) {
  const base = 'text-xs font-medium'
  if (item.status === 'running')
    return <Spinner className="h-4 w-4 text-[var(--color-accent)]" />
  if (item.status === 'pending')
    return <span className={`${base} text-[var(--color-muted)]`}>…</span>
  if (item.status === 'error')
    return <span className={`${base} text-[var(--color-danger)]`}>⚠</span>
  return (
    <span className={`${base} text-[var(--color-success)]`}>
      ✓{' '}
      {item.where === 'gallery'
        ? t('exports.inGallery')
        : item.where === 'downloads'
          ? t('exports.inDownloads')
          : ''}
    </span>
  )
}

/**
 * Les enregistrements demandés: ce qui attend, ce qui part, ce qui est arrivé.
 *
 * Un enregistrement ne dépend plus de l'écran depuis lequel il a été lancé:
 * on peut continuer à naviguer, la file avance toute seule et se retrouve
 * ici. Elle est reprise telle quelle à la réouverture de l'application.
 */
export default function Exports() {
  const { items, retry, remove, clearFinished, activeCount } = useExports()
  const { t } = useI18n()

  const finished = items.some((i) => i.status === 'done' || i.status === 'error')

  return (
    <div className="safe-top mx-auto max-w-2xl px-4">
      <div className="mb-1 flex items-end justify-between gap-2">
        <PageHeader emoji="📲" tint="blue" title={t('exports.title')} />
        {finished && (
          <button
            onClick={clearFinished}
            className="pill mb-6 text-xs"
          >
            {t('exports.clear')}
          </button>
        )}
      </div>
      <p className="mb-5 text-sm text-[var(--color-muted)]">
        {isApp() ? t('exports.introApp') : t('exports.introWeb')}
      </p>
      <TransferPanel kind="down" />
      <BackgroundHint />

      {activeCount > 0 && (
        <p className="mb-3 text-sm text-[var(--color-muted)]">
          {activeCount} {t('exports.remaining')}
        </p>
      )}

      {items.length === 0 ? (
        <EmptyState emoji="📲">{t('exports.empty')}</EmptyState>
      ) : (
        <ul className="space-y-2">
          {items.map((it) => (
            <li
              key={it.id}
              className="glass flex items-center gap-3 rounded-2xl p-3"
            >
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{it.name}</p>
                <Progress item={it} />
                {it.error && (
                  <p className="truncate text-xs text-[var(--color-danger)]">
                    {it.error}
                  </p>
                )}
              </div>
              <Pill item={it} t={t} />
              {it.status === 'error' && (
                <Button
                  variant="ghost"
                  onClick={() => retry(it.id)}
                  className="shrink-0 px-3 py-1.5 text-xs"
                >
                  {t('upload.retry')}
                </Button>
              )}
              <button
                onClick={() => remove(it.id)}
                aria-label="✕"
                className="shrink-0 px-2 text-xs text-[var(--color-muted)]"
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
