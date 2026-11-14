import { useEffect, useMemo, useState } from 'react'
import { useI18n } from '../lib/i18n'
import { useToast } from '../lib/toast'
import { signBatch } from '../lib/urls'
import {
  askGalleryAccess,
  galleryState,
  scanPhone,
  trashVerified,
  type CleanReport,
  type GalleryState,
  type Match,
  type ScanProgress,
} from '../lib/gallery'
import { fmtBytes } from '../lib/speed'
import PageHeader, { EmojiTile } from '../components/PageHeader'
import { Button, Spinner } from '../components/ui'
import { IconCheck } from '../components/icons'

type Phase = 'idle' | 'scanning' | 'ready' | 'verifying' | 'done'
const MAX_BATCH = 300

function dayLabel(ts: number, locale: string) {
  return new Date(ts).toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
}

/**
 * Libérer de l'espace : retirer du téléphone ce qui est déjà dans BubuCloud.
 * Toute la sûreté est décrite dans lib/gallery.ts et GalleryPlugin.java.
 */
export default function FreeSpace() {
  const { t, lang } = useI18n()
  const { show: toast } = useToast()
  const locale = lang === 'de' ? 'de-AT' : 'fr-FR'
  const [state, setState] = useState<GalleryState | null>(null)
  const [phase, setPhase] = useState<Phase>('idle')
  const [progress, setProgress] = useState<ScanProgress | null>(null)
  const [verify, setVerify] = useState<{ done: number; total: number } | null>(null)
  const [matches, setMatches] = useState<Match[]>([])
  const [scanned, setScanned] = useState(0)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [report, setReport] = useState<CleanReport | null>(null)

  useEffect(() => {
    galleryState().then(setState)
  }, [])

  const scan = async () => {
    setPhase('scanning')
    setReport(null)
    try {
      const res = await scanPhone(setProgress)
      setMatches(res.matches)
      setScanned(res.scanned)
      setPicked(new Set())
      setPhase('ready')
      const keys = res.matches.map((m) => m.cloud.thumb_key).filter(Boolean) as string[]
      if (keys.length) signBatch(keys).then(setThumbs).catch(() => {})
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
      setPhase('idle')
    }
  }

  const clean = async () => {
    const chosen = matches.filter((m) => picked.has(m.local.uri))
    if (!chosen.length) return
    setPhase('verifying')
    setVerify({ done: 0, total: chosen.length })
    try {
      const r = await trashVerified(chosen, (done, total) => setVerify({ done, total }))
      setReport(r)
      const gone = new Set(r.trashed.map((m) => m.local.uri))
      setMatches((prev) => prev.filter((m) => !gone.has(m.local.uri)))
      setPicked(new Set())
      setPhase('done')
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
      setPhase('ready')
    } finally {
      setVerify(null)
    }
  }

  const days = useMemo(() => {
    const map = new Map<string, Match[]>()
    for (const m of matches) {
      const ts = m.local.taken || m.local.modified
      const d = new Date(ts)
      const k = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
      if (!map.has(k)) map.set(k, [])
      map.get(k)!.push(m)
    }
    return [...map.values()]
  }, [matches])

  const chosen = matches.filter((m) => picked.has(m.local.uri))
  const chosenBytes = chosen.reduce((a, m) => a + m.local.size, 0)
  // Un lot à la fois : chaque fichier est relu et revérifié avant d'être
  // effacé, mieux vaut des lots courts qu'une attente interminable.
  const toggle = (uri: string) =>
    setPicked((p) => {
      const n = new Set(p)
      if (n.has(uri)) n.delete(uri)
      else if (n.size >= MAX_BATCH) toast(t('free.batchMax'), 'info')
      else n.add(uri)
      return n
    })
  const toggleDay = (list: Match[]) =>
    setPicked((p) => {
      const n = new Set(p)
      const all = list.every((m) => n.has(m.local.uri))
      for (const m of list) {
        if (all) n.delete(m.local.uri)
        else if (n.size < MAX_BATCH) n.add(m.local.uri)
      }
      if (!all && list.some((m) => !n.has(m.local.uri))) toast(t('free.batchMax'), 'info')
      return n
    })

  // --- États où l'on ne peut pas (encore) analyser ---
  const blocker =
    state === 'web'
      ? { emoji: '📱', text: t('free.onlyApp') }
      : state === 'too-old'
        ? { emoji: '⬆️', text: t('free.tooOld') }
        : state === 'unsupported'
          ? { emoji: '🤖', text: t('free.unsupported') }
          : null

  return (
    <div className="safe-top mx-auto max-w-2xl px-4">
      <PageHeader title={t('free.title')} sub={t('free.sub')} />

      {state === null ? (
        <div className="flex justify-center py-16 text-[var(--color-muted)]">
          <Spinner />
        </div>
      ) : blocker ? (
        <div className="glass flex flex-col items-center gap-3 rounded-[24px] p-6 text-center">
          <EmojiTile emoji={blocker.emoji} tint="blue" size="xl" />
          <p className="text-sm font-medium text-[var(--color-muted)]">{blocker.text}</p>
        </div>
      ) : state === 'denied' ? (
        <div className="glass flex flex-col items-center gap-3 rounded-[24px] p-6 text-center">
          <EmojiTile emoji="🖼️" tint="violet" size="xl" />
          <p className="text-base font-bold">{t('free.accessTitle')}</p>
          <p className="text-sm font-medium text-[var(--color-muted)]">{t('free.accessText')}</p>
          <Button onClick={async () => setState(await askGalleryAccess())} className="mt-1 w-full">
            {t('free.accessButton')}
          </Button>
        </div>
      ) : (
        <>
          {/* Comment c'est sûr */}
          <div className="list-group mb-4">
            {[
              ['🔐', 'mint', t('free.safe1')],
              ['☁️', 'blue', t('free.safe2')],
              ['🗑️', 'gray', t('free.safe3')],
            ].map(([e, tint, text]) => (
              <div key={e} className="list-row">
                <EmojiTile emoji={e} tint={tint as 'mint'} />
                <span className="flex-1 text-sm">{text}</span>
              </div>
            ))}
          </div>
          {state === 'partial' && (
            <p className="dup-banner mb-4 text-sm font-medium">⚠️ {t('free.partial')}</p>
          )}

          {/* Analyse */}
          {phase === 'scanning' && progress && (
            <div className="glass mb-4 rounded-[22px] p-4 text-center">
              <Spinner className="mx-auto mb-2 text-[var(--color-accent)]" />
              <p className="text-sm font-bold">
                {progress.step === 'cloud'
                  ? t('free.stepCloud')
                  : progress.step === 'list'
                    ? `${t('free.stepList')} ${progress.done}`
                    : `${t('free.stepHash')} ${progress.done} / ${progress.total}`}
              </p>
              {progress.step === 'hash' && progress.total > 0 && (
                <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-[var(--seg-bg)]">
                  <div
                    className="h-full rounded-full transition-all"
                    style={{ width: `${(progress.done / progress.total) * 100}%`, background: 'var(--grad-primary)' }}
                  />
                </div>
              )}
            </div>
          )}

          {(phase === 'idle' || phase === 'done') && (
            <Button onClick={() => void scan()} className="mb-4 w-full py-3">
              🔍 {phase === 'done' ? t('free.rescan') : t('free.scan')}
            </Button>
          )}

          {/* Résultat d'un effacement */}
          {report && (
            <div className="glass mb-4 rounded-[22px] p-4">
              {report.trashed.length > 0 ? (
                <p className="text-base font-bold text-[var(--color-success)]">
                  ✅ {report.trashed.length} {t('free.doneTrashed')} · {fmtBytes(report.bytes)}
                </p>
              ) : (
                <p className="text-base font-bold">{report.confirmed ? t('free.nothingDone') : t('free.cancelled')}</p>
              )}
              {report.trashed.length > 0 && (
                <p className="mt-1 text-sm font-medium text-[var(--color-muted)]">{t('free.doneHint')}</p>
              )}
              {report.rejected.length > 0 && (
                <div className="mt-3">
                  <p className="text-sm font-bold text-[var(--color-warning)]">
                    🛡️ {report.rejected.length} {t('free.rejected')}
                  </p>
                  <ul className="mt-1 space-y-0.5 text-xs font-medium text-[var(--color-muted)]">
                    {report.rejected.slice(0, 8).map((r) => (
                      <li key={r.uri}>
                        {r.match?.local.name ?? '?'} · {r.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {report.missed.length > 0 && (
                <p className="mt-2 text-sm font-medium text-[var(--color-warning)]">
                  ⚠️ {report.missed.length} {t('free.missed')}
                </p>
              )}
            </div>
          )}

          {(phase === 'ready' || phase === 'verifying' || phase === 'done') && (
            <>
              <div className="glass mb-4 flex items-center gap-4 rounded-[22px] p-4">
                <EmojiTile emoji="🧹" tint="mint" size="lg" />
                <div className="min-w-0 flex-1">
                  <p className="text-lg font-extrabold tracking-tight">
                    {matches.length} {t('free.found')}
                  </p>
                  <p className="text-sm font-medium text-[var(--color-muted)]">
                    {fmtBytes(matches.reduce((a, m) => a + m.local.size, 0))} · {scanned} {t('free.scanned')}
                  </p>
                </div>
              </div>

              {matches.length > 0 && (
                <div className="section-head">
                  <p className="section-label">{t('free.choose')}</p>
                  {picked.size > 0 && (
                    <button onClick={() => setPicked(new Set())} className="pill text-xs">
                      {t('select.none')}
                    </button>
                  )}
                </div>
              )}

              {days.map((list) => {
                const allOn = list.every((m) => picked.has(m.local.uri))
                return (
                  <div key={list[0].local.uri} className="mb-5">
                    <button
                      onClick={() => toggleDay(list)}
                      className="mb-2 flex items-center gap-2 px-0.5 text-[1rem] font-bold tracking-tight"
                    >
                      <span className={`sel-dot sel-dot-sm ${allOn ? 'on' : 'off-light'}`}>
                        <IconCheck size={11} />
                      </span>
                      <span className="capitalize-first">{dayLabel(list[0].local.taken || list[0].local.modified, locale)}</span>
                      <span className="text-sm font-medium text-[var(--color-muted)]">{list.length}</span>
                    </button>
                    <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-6">
                      {list.map((m) => {
                        const on = picked.has(m.local.uri)
                        const u = m.cloud.thumb_key ? thumbs[m.cloud.thumb_key] : undefined
                        return (
                          <button
                            key={m.local.uri}
                            onClick={() => toggle(m.local.uri)}
                            className="tile relative block aspect-square w-full overflow-hidden bg-[var(--seg-bg)]"
                            title={m.local.name}
                          >
                            {u ? (
                              <img src={u} alt="" loading="lazy" className={`h-full w-full object-cover ${on ? '' : 'opacity-50'}`} />
                            ) : (
                              <span className="flex h-full items-center justify-center text-xl">
                                {m.local.kind === 'video' ? '🎬' : '🖼️'}
                              </span>
                            )}
                            {on && <span className="tile-selected" />}
                            <span className={`sel-dot sel-dot-tile ${on ? 'on' : ''}`}>
                              <IconCheck size={13} />
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )
              })}

              {matches.length > 0 && (
                <div className="sticky bottom-24 z-30 mt-2 md:bottom-4">
                  <div className="sel-bar mx-auto max-w-lg">
                    {phase === 'verifying' && verify ? (
                      <div className="px-2 py-1 text-center">
                        <p className="text-sm font-bold">
                          🔐 {t('free.verifying')} {verify.done} / {verify.total}
                        </p>
                        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--seg-bg)]">
                          <div
                            className="h-full rounded-full transition-all"
                            style={{ width: `${(verify.done / Math.max(1, verify.total)) * 100}%`, background: 'var(--grad-primary)' }}
                          />
                        </div>
                      </div>
                    ) : (
                      <Button onClick={() => void clean()} disabled={!chosen.length} variant="danger" className="w-full py-3">
                        🧹 {t('free.clean')} {chosen.length} · {fmtBytes(chosenBytes)}
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  )
}
