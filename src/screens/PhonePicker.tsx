import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useI18n } from '../lib/i18n'
import { useQueue } from '../lib/queue'
import { useToast } from '../lib/toast'
import { askGalleryAccess, galleryState, listPhone, phoneThumbs, type GalleryState, type LocalMedia } from '../lib/gallery'
import { fmtBytes } from '../lib/speed'
import type { Scope } from '../lib/types'
import PageHeader, { EmojiTile } from '../components/PageHeader'
import { Button, Spinner } from '../components/ui'
import { IconCheck, IconChevron } from '../components/icons'

export interface PickTarget {
  scope: Scope
  sendToUserId?: string
  note?: string
  cleanAfter?: boolean
  label: string
}

interface Day {
  key: string
  label: string
  items: LocalMedia[]
}

const DAY_PAGE = 30

/**
 * Galerie du téléphone, intégrée à BubuCloud, rangée par jour.
 *
 * Faite pour envoyer des journées entières : un toucher sur le jour
 * sélectionne toute la journée, SANS LIMITE de nombre (le sélecteur
 * d'Android plafonne souvent vers 100). Rien n'est lu ni copié ici : chaque
 * photo ne sera lue qu'au moment de son envoi, en original (GPS compris).
 */
export default function PhonePicker() {
  const { t, lang } = useI18n()
  const { addPhone } = useQueue()
  const { show: toast } = useToast()
  const nav = useNavigate()
  const loc = useLocation()
  const target = (loc.state as { target?: PickTarget } | null)?.target ?? { scope: 'personal' as Scope, label: '' }
  const locale = lang === 'de' ? 'de-AT' : 'fr-FR'

  const [state, setState] = useState<GalleryState | null>(null)
  const [items, setItems] = useState<LocalMedia[] | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [shownDays, setShownDays] = useState(DAY_PAGE)
  const [sending, setSending] = useState(false)
  const asked = useRef<Set<string>>(new Set())

  useEffect(() => {
    galleryState().then(setState)
  }, [])
  useEffect(() => {
    if (state === 'granted' || state === 'partial') listPhone().then(setItems).catch(() => setItems([]))
  }, [state])

  const days: Day[] = useMemo(() => {
    const map = new Map<string, LocalMedia[]>()
    for (const m of items ?? []) {
      const d = new Date(m.taken || m.modified)
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      if (!map.has(key)) map.set(key, [])
      map.get(key)!.push(m)
    }
    return [...map.entries()]
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([key, list]) => ({
        key,
        label: new Date(list[0].taken || list[0].modified).toLocaleDateString(locale, {
          weekday: 'long',
          day: 'numeric',
          month: 'long',
          year: 'numeric',
        }),
        items: list.sort((a, b) => (a.taken || a.modified) - (b.taken || b.modified)),
      }))
  }, [items, locale])

  // Miniatures à la demande, jour par jour, quand le jour arrive à l'écran.
  const observer = useRef<IntersectionObserver | null>(null)
  useEffect(() => {
    observer.current = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue
          const key = (e.target as HTMLElement).dataset.day as string
          if (asked.current.has(key)) continue
          asked.current.add(key)
          const day = days.find((d) => d.key === key)
          if (!day) continue
          const uris = day.items.map((m) => m.uri)
          void (async () => {
            for (let i = 0; i < uris.length; i += 40) {
              const got = await phoneThumbs(uris.slice(i, i + 40))
              setThumbs((p) => ({ ...p, ...got }))
            }
          })()
        }
      },
      { rootMargin: '600px 0px' },
    )
    return () => observer.current?.disconnect()
  }, [days])
  const watch = (el: HTMLElement | null) => {
    if (el) observer.current?.observe(el)
  }

  const toggle = (uri: string) =>
    setPicked((p) => {
      const n = new Set(p)
      if (n.has(uri)) n.delete(uri)
      else n.add(uri)
      return n
    })
  const toggleDay = (d: Day) =>
    setPicked((p) => {
      const n = new Set(p)
      const all = d.items.every((m) => n.has(m.uri))
      for (const m of d.items) {
        if (all) n.delete(m.uri)
        else n.add(m.uri)
      }
      return n
    })

  const chosen = (items ?? []).filter((m) => picked.has(m.uri))
  const bytes = chosen.reduce((a, m) => a + m.size, 0)

  const send = async () => {
    if (!chosen.length) return
    setSending(true)
    try {
      // Dans l'ordre de prise de vue : la journée arrive dans l'ordre.
      const ordered = [...chosen].sort((a, b) => (a.taken || a.modified) - (b.taken || b.modified))
      await addPhone(
        ordered.map((m) => ({ uri: m.uri, name: m.name, size: m.size, mime: m.mime, modified: m.modified })),
        {
          scope: target.scope,
          sendToUserId: target.sendToUserId,
          note: target.note,
          cleanAfter: target.cleanAfter,
        },
      )
      toast(`⬆️ ${ordered.length} ${t('picker.queued')}`, 'success')
      nav('/upload', { replace: true })
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="safe-top mx-auto max-w-3xl px-4">
      <PageHeader
        title={t('picker.title')}
        sub={target.label ? `${t('picker.to')} ${target.label}` : t('picker.sub')}
        left={
          <button onClick={() => nav(-1)} className="icon-btn" aria-label={t('action.back')}>
            <IconChevron size={18} />
          </button>
        }
      />

      {state === null || ((state === 'granted' || state === 'partial') && items === null) ? (
        <div className="flex flex-col items-center gap-3 py-16 text-[var(--color-muted)]">
          <Spinner />
          <p className="text-sm font-medium">{t('picker.loading')}</p>
        </div>
      ) : state === 'denied' ? (
        <div className="glass flex flex-col items-center gap-3 rounded-[24px] p-6 text-center">
          <EmojiTile emoji="🖼️" tint="violet" size="xl" />
          <p className="text-base font-bold">{t('free.accessTitle')}</p>
          <p className="text-sm font-medium text-[var(--color-muted)]">{t('picker.accessText')}</p>
          <Button onClick={async () => setState(await askGalleryAccess())} className="mt-1 w-full">
            {t('free.accessButton')}
          </Button>
        </div>
      ) : state !== 'granted' && state !== 'partial' ? (
        <div className="glass flex flex-col items-center gap-3 rounded-[24px] p-6 text-center">
          <EmojiTile emoji="📱" tint="blue" size="xl" />
          <p className="text-sm font-medium text-[var(--color-muted)]">{state === 'too-old' ? t('free.tooOld') : t('free.onlyApp')}</p>
        </div>
      ) : (
        <>
          {state === 'partial' && <p className="dup-banner mb-4 text-sm font-medium">⚠️ {t('free.partial')}</p>}
          <p className="mb-4 text-center text-sm font-medium text-[var(--color-muted)]">
            📅 {t('picker.hint')} · {(items ?? []).length} {t('common.files')}
          </p>

          {days.slice(0, shownDays).map((d) => {
            const on = d.items.filter((m) => picked.has(m.uri)).length
            const all = on === d.items.length
            return (
              <section key={d.key} data-day={d.key} ref={watch} className="mb-6">
                <button onClick={() => toggleDay(d)} className="day-head">
                  <span className={`sel-dot sel-dot-sm ${all ? 'on' : 'off-light'}`}>
                    <IconCheck size={11} />
                  </span>
                  <span className="capitalize-first flex-1 text-left">{d.label}</span>
                  <span className="text-sm font-semibold text-[var(--color-muted)]">
                    {on ? `${on} / ` : ''}
                    {d.items.length}
                  </span>
                </button>
                <div className="grid grid-cols-4 gap-1 sm:grid-cols-6">
                  {d.items.map((m) => {
                    const sel = picked.has(m.uri)
                    const u = thumbs[m.uri]
                    return (
                      <button
                        key={m.uri}
                        onClick={() => toggle(m.uri)}
                        className="tile relative block aspect-square w-full overflow-hidden bg-[var(--seg-bg)]"
                        aria-pressed={sel}
                      >
                        {u ? (
                          <img src={u} alt="" loading="lazy" className="h-full w-full object-cover" />
                        ) : (
                          <span className="flex h-full items-center justify-center text-lg opacity-50">
                            {m.kind === 'video' ? '🎬' : '🖼️'}
                          </span>
                        )}
                        {m.kind === 'video' && <span className="picker-video">▶</span>}
                        {sel && <span className="tile-selected" />}
                        <span className={`sel-dot sel-dot-tile ${sel ? 'on' : ''}`}>
                          <IconCheck size={13} />
                        </span>
                      </button>
                    )
                  })}
                </div>
              </section>
            )
          })}
          {days.length > shownDays && (
            <div className="mb-6 text-center">
              <button onClick={() => setShownDays((n) => n + DAY_PAGE)} className="pill">
                {t('logs.more')}
              </button>
            </div>
          )}

          {chosen.length > 0 && (
            <div className="sticky bottom-24 z-30 md:bottom-4">
              <div className="sel-bar mx-auto max-w-lg">
                <div className="flex items-center gap-2 px-1 pb-2.5">
                  <span className="sel-count">{chosen.length}</span>
                  <span className="flex-1 text-sm font-bold">
                    {fmtBytes(bytes)}
                    {target.label ? ` · ${t('picker.to')} ${target.label}` : ''}
                  </span>
                  <button onClick={() => setPicked(new Set())} className="icon-btn h-8 w-8 text-xs" aria-label="✕">
                    ✕
                  </button>
                </div>
                <Button onClick={() => void send()} disabled={sending} className="w-full py-3">
                  {sending ? <Spinner /> : `⬆️ ${t('picker.send')} ${chosen.length}`}
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}
