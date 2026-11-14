import { useNavigate, useLocation } from 'react-router-dom'
import { useTransferSummary, type Summary } from '../lib/transferSummary'
import { fmtBytes, fmtEta, fmtSpeed } from '../lib/speed'
import { useI18n } from '../lib/i18n'

/** Anneau de progression façon Apple. */
function Ring({ percent, size = 64 }: { percent: number; size?: number }) {
  const r = (size - 8) / 2
  const c = 2 * Math.PI * r
  return (
    <svg width={size} height={size} className="-rotate-90 shrink-0">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--seg-bg)" strokeWidth="7" />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke="url(#ringGrad)"
        strokeWidth="7"
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={c * (1 - percent / 100)}
        style={{ transition: 'stroke-dashoffset 400ms ease' }}
      />
      <defs>
        <linearGradient id="ringGrad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#4b7bff" />
          <stop offset="100%" stopColor="#7a5cff" />
        </linearGradient>
      </defs>
    </svg>
  )
}

/**
 * Grand panneau d'avancement : pourcentage, fichiers, octets, débit, temps
 * restant, fichier en cours. Affiché tant qu'une série est en cours.
 */
export default function TransferPanel({ kind }: { kind: 'up' | 'down' }) {
  const { t } = useI18n()
  const { up, down } = useTransferSummary()
  const s: Summary = kind === 'up' ? up : down
  if (!s.active) return null
  const pct = Math.floor(s.percent)
  return (
    <section className="glass mb-5 rounded-[24px] p-4">
      <div className="flex items-center gap-4">
        <div className="relative">
          <Ring percent={s.percent} />
          <span className="absolute inset-0 flex items-center justify-center text-sm font-extrabold">
            {pct}%
          </span>
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-[1.05rem] font-extrabold tracking-tight">
            {kind === 'up' ? '⬆️ ' : '📲 '}
            {Math.min(s.done + 1, s.total)} / {s.total}{' '}
            <span className="font-semibold text-[var(--color-muted)]">{t('common.files')}</span>
          </p>
          <p className="truncate text-sm font-medium text-[var(--color-muted)]">
            {s.offline ? `📶 ${t('transfer.waitNet')}` : s.current ?? t('transfer.preparing')}
          </p>
        </div>
      </div>
      <div className="mt-4 grid grid-cols-3 gap-2">
        <div className="stat-mini">
          <span>⚡ {t('transfer.speed')}</span>
          <strong>{s.offline ? '0' : fmtSpeed(s.speed).split(' · ')[0]}</strong>
          <em>{s.offline ? '' : fmtSpeed(s.speed).split(' · ')[1] ?? ''}</em>
        </div>
        <div className="stat-mini">
          <span>⏱️ {t('transfer.left')}</span>
          <strong>{s.offline ? '…' : fmtEta(s.eta)}</strong>
          <em>{s.failed ? `⚠️ ${s.failed} ${t('transfer.failed')}` : ''}</em>
        </div>
        <div className="stat-mini">
          <span>📦 {t('transfer.data')}</span>
          <strong>{fmtBytes(s.sent)}</strong>
          <em>/ {fmtBytes(s.bytes)}</em>
        </div>
      </div>
    </section>
  )
}

/**
 * Pastille flottante, présente sur tous les écrans pendant un transfert
 * (sauf sur l'écran qui montre déjà le grand panneau).
 */
export function TransferPill() {
  const { up, down } = useTransferSummary()
  const nav = useNavigate()
  const loc = useLocation()
  const parts: { s: Summary; to: string; icon: string }[] = []
  if (up.active && loc.pathname !== '/upload') parts.push({ s: up, to: '/upload', icon: '⬆️' })
  if (down.active && loc.pathname !== '/exports') parts.push({ s: down, to: '/exports', icon: '📲' })
  if (!parts.length || loc.pathname.startsWith('/view/')) return null
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-[calc(5.6rem+env(safe-area-inset-bottom))] z-30 flex justify-center gap-2 px-4 md:bottom-5">
      {parts.map(({ s, to, icon }) => (
        <button key={to} onClick={() => nav(to)} className="transfer-pill pointer-events-auto">
          <span className="transfer-pill-bar" style={{ width: `${s.percent}%` }} />
          <span className="relative flex items-center gap-2">
            <span>{icon}</span>
            <strong>{Math.floor(s.percent)}%</strong>
            <span className="opacity-70">
              {Math.min(s.done + 1, s.total)}/{s.total}
            </span>
            <span className="opacity-70">·</span>
            <span>{s.offline ? '📶 …' : fmtSpeed(s.speed).split(' · ')[0]}</span>
            {!s.offline && Number.isFinite(s.eta) && (
              <span className="opacity-70">· {fmtEta(s.eta)}</span>
            )}
          </span>
        </button>
      ))}
    </div>
  )
}
