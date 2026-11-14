import type { CleanReport, Match } from '../lib/gallery'
import { useI18n } from '../lib/i18n'
import { fmtBytes } from '../lib/speed'
import BottomSheet from './BottomSheet'
import { Button } from './ui'

/** Petite rangée de vignettes (copies du cloud). */
function Strip({ matches, thumbs }: { matches: Match[]; thumbs: Record<string, string> }) {
  const shown = matches.slice(0, 6)
  const rest = matches.length - shown.length
  return (
    <div className="clean-strip">
      {shown.map((m) => {
        const u = m.cloud.thumb_key ? thumbs[m.cloud.thumb_key] : undefined
        return (
          <span key={m.local.uri} className="clean-thumb">
            {u ? <img src={u} alt="" /> : <span>{m.local.kind === 'video' ? '🎬' : '🖼️'}</span>}
          </span>
        )
      })}
      {rest > 0 && <span className="clean-thumb clean-more">+{rest}</span>}
    </div>
  )
}

/**
 * Confirmation BubuCloud, AVANT la fenêtre d'Android (que l'on ne peut ni
 * styliser ni traduire : elle suit la langue du téléphone). On explique ce
 * qui va se passer et sur quel bouton appuyer.
 */
export function CleanConfirmSheet({
  matches,
  thumbs,
  onConfirm,
  onCancel,
}: {
  matches: Match[] | null
  thumbs: Record<string, string>
  onConfirm: () => void
  onCancel: () => void
}) {
  const { t } = useI18n()
  if (!matches) return null
  const bytes = matches.reduce((a, m) => a + m.local.size, 0)
  const noGps = matches.filter((m) => m.gpsLost).length
  return (
    <BottomSheet open onClose={onCancel} title={t('clean.confirmTitle')}>
      <div className="p-4 pb-2 text-center">
        <Strip matches={matches} thumbs={thumbs} />
        <p className="mt-4 text-xl font-extrabold tracking-tight">
          {matches.length} {matches.length > 1 ? t('common.files') : t('common.file')} · {fmtBytes(bytes)}
        </p>
        <p className="text-sm font-medium text-[var(--color-muted)]">{t('clean.confirmSub')}</p>
      </div>
      <div className="clean-points">
        <p>✅ {t('clean.point1')}</p>
        <p>🔐 {t('clean.point2')}</p>
        <p>🗑️ {t('clean.point3')}</p>
        {noGps > 0 && <p className="text-[var(--color-warning)]">📍 {noGps} {t('clean.noGps')}</p>}
      </div>
      <div className="clean-next">
        <span className="text-lg">👉</span>
        <p>{t('clean.next')}</p>
      </div>
      <div className="flex flex-col gap-2 p-3">
        <Button variant="danger" onClick={onConfirm} className="w-full py-3">
          🧹 {t('clean.continue')}
        </Button>
        <Button variant="ghost" onClick={onCancel} className="w-full">
          {t('action.cancel')}
        </Button>
      </div>
    </BottomSheet>
  )
}

/** Bilan après la fenêtre d'Android, vérifié fichier par fichier. */
export function CleanResultSheet({
  report,
  onClose,
}: {
  report: CleanReport | null
  onClose: () => void
}) {
  const { t } = useI18n()
  if (!report) return null
  const ok = report.trashed.length > 0
  return (
    <BottomSheet open onClose={onClose} title={ok ? t('clean.resultTitle') : t('clean.nothingTitle')}>
      <div className="p-5 text-center">
        <span className={`clean-badge ${ok ? 'ok' : 'idle'}`}>{ok ? '✓' : '⏸'}</span>
        {ok ? (
          <>
            <p className="mt-4 text-2xl font-extrabold tracking-tight">{fmtBytes(report.bytes)}</p>
            <p className="text-sm font-semibold text-[var(--color-muted)]">
              {t('clean.freed')} · {report.trashed.length} {t('free.doneTrashed')}
            </p>
          </>
        ) : (
          <p className="mt-4 text-base font-bold">{report.confirmed ? t('free.nothingDone') : t('free.cancelled')}</p>
        )}
      </div>
      {ok && (
        <div className="clean-points">
          <p>🔎 {t('clean.verified')}</p>
          <p>☁️ {t('clean.stillCloud')}</p>
          <p>♻️ {t('clean.recover')}</p>
        </div>
      )}
      {report.rejected.length > 0 && (
        <div className="clean-points clean-warn">
          <p className="font-bold">
            🛡️ {report.rejected.length} {t('free.rejected')}
          </p>
          {report.rejected.slice(0, 5).map((r) => (
            <p key={r.uri} className="text-xs">
              {r.match?.local.name ?? '?'} · {r.reason}
            </p>
          ))}
        </div>
      )}
      {report.missed.length > 0 && (
        <div className="clean-points clean-warn">
          <p>⚠️ {report.missed.length} {t('free.missed')}</p>
        </div>
      )}
      <div className="p-3">
        <Button onClick={onClose} className="w-full py-3">
          {t('clean.ok')}
        </Button>
      </div>
    </BottomSheet>
  )
}
