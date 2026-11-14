import { useEffect, useMemo, useState } from 'react'
import { useI18n } from '../lib/i18n'
import { useToast } from '../lib/toast'
import { signBatch } from '../lib/urls'
import {
  askGalleryAccess,
  galleryState,
  loadSavedScan,
  scanPhone,
  whatsNew,
  type SavedScan,
  trashVerified,
  type CleanReport,
  type GalleryState,
  type Match,
  type ScanProgress,
} from '../lib/gallery'
import { fmtBytes } from '../lib/speed'
import { demoActive } from '../lib/demo'
import PageHeader, { EmojiTile } from '../components/PageHeader'
import { Button, Spinner } from '../components/ui'
import { IconCheck } from '../components/icons'
import { CleanConfirmSheet, CleanResultSheet } from '../components/CleanSheets'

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
  const [confirming, setConfirming] = useState<Match[] | null>(null)
  const [showResult, setShowResult] = useState(false)
  // Liste mémorisée de la dernière analyse, et ce qui est nouveau depuis.
  const [saved, setSaved] = useState<SavedScan | null>(null)
  const [news, setNews] = useState<{ phone: number; cloud: number } | null>(null)
  const [loadingSaved, setLoadingSaved] = useState(true)

  useEffect(() => {
    galleryState().then(setState)
  }, [])

  const refreshSaved = async () => {
    const res = await loadSavedScan().catch(() => null)
    if (res) {
      setSaved(res.scan)
      setMatches(res.matches)
      setScanned(res.scan.scanned)
      setPhase((ph) => (ph === 'idle' ? 'ready' : ph))
      const keys = res.matches.map((m) => m.cloud.thumb_key).filter(Boolean) as string[]
      if (keys.length) signBatch(keys).then(setThumbs).catch(() => {})
      setNews(await whatsNew(res.scan).catch(() => ({ phone: 0, cloud: 0 })))
    }
    setLoadingSaved(false)
  }

  // Dès que l'accès est là : on recharge la liste mémorisée, sans rien analyser.
  useEffect(() => {
    if (state === 'granted' || state === 'partial') void refreshSaved()
    else if (state !== null) setLoadingSaved(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state])

  // Aperçu des fenêtres en mode démo local (?demo&preview=confirm|result).
  useEffect(() => {
    if (!demoActive) return
    const pv = new URLSearchParams(window.location.search).get('preview')
    if (!pv) return
    const fake: Match[] = Array.from({ length: 9 }, (_, i) => ({
      local: { uri: `u${i}`, id: i, kind: i % 4 === 0 ? 'video' : 'photo', name: `IMG_${i}.jpg`, size: 2.4e6 + i * 4e5, mime: '', taken: Date.now(), modified: 0 },
      hash: `h${i}`,
      cloud: { thumb_key: `thumb/${i + 1}`, r2_key: '' } as never,
      gpsLost: i === 2 || i === 5,
    }))
    signBatch(fake.map((m) => m.cloud.thumb_key as string)).then(setThumbs).catch(() => {})
    if (pv === 'confirm') setConfirming(fake)
    else {
      setReport({ confirmed: true, trashed: fake.slice(0, 8), missed: [], rejected: [{ uri: 'u8', reason: 'original du cloud absent ou de taille différente', match: fake[8] }], bytes: 2.9e7 })
      setShowResult(true)
    }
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
      const after = await loadSavedScan().catch(() => null)
      if (after) setSaved(after.scan)
      setNews({ phone: 0, cloud: 0 })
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
      setShowResult(true)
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

  // Deux parties : ce qui vient d'entrer dans la liste (dernière mise à
  // jour) et ce qui y était déjà.
  const sections = useMemo(() => {
    const byDay = (list: Match[]) => {
      const map = new Map<string, Match[]>()
      for (const m of list) {
        const d = new Date(m.local.taken || m.local.modified)
        const k = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
        if (!map.has(k)) map.set(k, [])
        map.get(k)!.push(m)
      }
      return [...map.values()]
    }
    const prev = saved?.prevAt ?? 0
    if (!prev) return [{ key: 'all', title: '', days: byDay(matches) }]
    const fresh = matches.filter((m) => (m.foundAt ?? 0) > prev)
    const old = matches.filter((m) => (m.foundAt ?? 0) <= prev)
    return [
      ...(fresh.length ? [{ key: 'new', title: 'new', days: byDay(fresh) }] : []),
      ...(old.length ? [{ key: 'old', title: 'old', days: byDay(old) }] : []),
    ]
  }, [matches, saved])
  const when = (ts: number) =>
    new Date(ts).toLocaleString(locale, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })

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

          {phase !== 'scanning' && !loadingSaved && !saved && (
            <Button onClick={() => void scan()} className="mb-4 w-full py-3">
              🔍 {t('free.scan')}
            </Button>
          )}

          {phase !== 'scanning' && saved && (
            <div className="glass mb-4 rounded-[22px] p-4">
              <p className="text-xs font-bold uppercase tracking-wide text-[var(--color-muted)]">
                {t('free.lastScan')}
              </p>
              <p className="text-base font-extrabold tracking-tight">
                {when(saved.at)} · {saved.scanned} {t('free.scanned')}
              </p>
              {news && news.phone + news.cloud > 0 ? (
                <>
                  <p className="mt-2 text-sm font-semibold text-[var(--color-accent)]">
                    🆕{' '}
                    {[
                      news.phone ? `${news.phone} ${t('free.newPhone')}` : '',
                      news.cloud ? `${news.cloud} ${t('free.newCloud')}` : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  <Button onClick={() => void scan()} disabled={phase === 'verifying'} className="mt-3 w-full py-3">
                    🔄 {t('free.update')}
                  </Button>
                  <p className="mt-2 text-center text-[11px] font-medium text-[var(--color-muted)]">{t('free.updateHint')}</p>
                </>
              ) : (
                <p className="mt-2 text-sm font-semibold text-[var(--color-success)]">✓ {t('free.upToDate')}</p>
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
                  {matches.some((m) => m.gpsLost) && (
                    <p className="mt-1 text-xs font-semibold text-[var(--color-warning)]">
                      📍 {matches.filter((m) => m.gpsLost).length} {t('clean.noGps')}
                    </p>
                  )}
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

              {sections.map((sec) => (
                <div key={sec.key}>
                  {sec.title === 'new' && (
                    <p className="section-label">🆕 {t('free.sectionNew')} {when(saved?.at ?? 0)}</p>
                  )}
                  {sec.title === 'old' && <p className="section-label">{t('free.sectionOld')}</p>}
              {sec.days.map((list) => {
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
                            {m.gpsLost && (
                              <span className="gps-tag" title={t('clean.noGpsOne')}>
                                📍
                              </span>
                            )}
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
                </div>
              ))}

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
                      <Button onClick={() => setConfirming(chosen)} disabled={!chosen.length} variant="danger" className="w-full py-3">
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

      <CleanConfirmSheet
        matches={confirming}
        thumbs={thumbs}
        onCancel={() => setConfirming(null)}
        onConfirm={() => {
          setConfirming(null)
          // La feuille se referme avant la fenêtre d'Android : pas de saut.
          window.setTimeout(() => void clean(), 220)
        }}
      />
      <CleanResultSheet report={showResult ? report : null} onClose={() => setShowResult(false)} />
    </div>
  )
}
