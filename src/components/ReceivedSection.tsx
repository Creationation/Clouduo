import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useI18n } from '../lib/i18n'
import { useToast } from '../lib/toast'
import { useExports } from '../lib/exports'
import { signBatch } from '../lib/urls'
import { setViewerList } from '../lib/viewerStore'
import { moveToShared, trashFile } from '../lib/files'
import FileChoiceSheet from './FileChoiceSheet'
import MoveDialog from './MoveDialog'
import { IconCheck } from './icons'
import { Spinner } from './ui'
import type { FileRow } from '../lib/types'

const PAGE = 120
const LONG_PRESS = 450
const SLOP = 12

/** Regroupe par jour de RÉCEPTION (date de la copie chez moi). */
function byDay(files: FileRow[], locale: string) {
  const map = new Map<string, FileRow[]>()
  for (const f of files) {
    const d = new Date(f.created_at)
    const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
    if (!map.has(key)) map.set(key, [])
    map.get(key)!.push(f)
  }
  return [...map.entries()].map(([key, fs]) => ({
    key,
    label: new Date(fs[0].created_at).toLocaleDateString(locale, {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    }),
    files: fs,
  }))
}

/**
 * « Déjà reçus » : ce que l'autre m'a envoyé et que j'ai accepté.
 *
 * Sélection une par une (appui long puis touchers) ou par jour (toucher
 * l'en-tête du jour). Volontairement PAS de « tout sélectionner » : agir sur
 * des centaines de fichiers d'un coup est la meilleure façon de bloquer.
 */
export default function ReceivedSection({ refreshKey }: { refreshKey: number }) {
  const { t, lang } = useI18n()
  const { show: toast } = useToast()
  const nav = useNavigate()
  const { add: queueExport } = useExports()
  const locale = lang === 'de' ? 'de-AT' : 'fr-FR'

  const [files, setFiles] = useState<FileRow[] | null>(null)
  const [limit, setLimit] = useState(PAGE)
  const [more, setMore] = useState(false)
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [selection, setSelection] = useState<Set<string>>(new Set())
  const [picking, setPicking] = useState(false)
  const [choice, setChoice] = useState<FileRow | null>(null)
  const [moving, setMoving] = useState(false)
  const [busy, setBusy] = useState(false)
  const selecting = picking || selection.size > 0

  const load = useCallback(async () => {
    const { data: s } = await supabase.auth.getSession()
    const me = s.session?.user.id
    if (!me) return
    const { data } = await supabase
      .from('files')
      .select('*')
      .eq('owner_id', me)
      .not('transferred_from', 'is', null)
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .limit(limit + 1)
    const rows = (data ?? []) as FileRow[]
    setMore(rows.length > limit)
    const shown = rows.slice(0, limit)
    setFiles(shown)
    const keys = shown.map((r) => r.thumb_key).filter(Boolean) as string[]
    if (keys.length) signBatch(keys).then(setThumbs).catch(() => {})
  }, [limit])

  useEffect(() => {
    void load()
  }, [load, refreshKey])

  // Décocher la dernière : le mode sélection se referme tout seul.
  const prev = useRef(0)
  useEffect(() => {
    if (prev.current > 0 && selection.size === 0) setPicking(false)
    prev.current = selection.size
  }, [selection.size])

  const toggle = (id: string) =>
    setSelection((p) => {
      const n = new Set(p)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  const toggleDay = (day: FileRow[]) =>
    setSelection((p) => {
      const n = new Set(p)
      const all = day.every((f) => n.has(f.id))
      for (const f of day) {
        if (all) n.delete(f.id)
        else n.add(f.id)
      }
      return n
    })

  // Appui long (même réglage que la galerie : tolérance au doigt qui bouge,
  // et le clic qui suit ne défait pas la sélection).
  const timer = useRef<number | null>(null)
  const at = useRef<{ x: number; y: number } | null>(null)
  const pressed = useRef(false)
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    at.current = null
  }
  const pressProps = (f: FileRow) => ({
    onPointerDown: (e: React.PointerEvent) => {
      at.current = { x: e.clientX, y: e.clientY }
      timer.current = window.setTimeout(() => {
        timer.current = null
        pressed.current = true
        setPicking(true)
        setSelection((p) => new Set(p).add(f.id))
        navigator.vibrate?.(12)
      }, LONG_PRESS)
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onPointerMove: (e: React.PointerEvent) => {
      const p = at.current
      if (p && (Math.abs(e.clientX - p.x) > SLOP || Math.abs(e.clientY - p.y) > SLOP)) cancel()
    },
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
  })
  const onTap = (f: FileRow) => {
    if (pressed.current) {
      pressed.current = false
      return
    }
    if (selecting) toggle(f.id)
    else setChoice(f)
  }

  const chosen = () => (files ?? []).filter((f) => selection.has(f.id))
  const done = (msg: string) => {
    toast(msg, 'success')
    setSelection(new Set())
    void load()
  }
  const act = async (job: () => Promise<void>) => {
    setBusy(true)
    try {
      await job()
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      setBusy(false)
    }
  }

  if (files === null)
    return (
      <div className="flex justify-center py-8 text-[var(--color-muted)]">
        <Spinner />
      </div>
    )
  if (!files.length) return null

  const days = byDay(files, locale)

  return (
    <section className="mt-2">
      <div className="flex items-center justify-between">
        <p className="section-label">✅ {t('inbox.received')}</p>
        <button
          onClick={() => {
            if (selecting) {
              setSelection(new Set())
              setPicking(false)
            } else setPicking(true)
          }}
          className={`pill mt-3 text-xs ${selecting ? 'pill-on' : ''}`}
        >
          {selecting ? t('select.done') : t('select.start')}
        </button>
      </div>

      {days.map((d) => {
        const allOn = d.files.every((f) => selection.has(f.id))
        return (
          <div key={d.key} className="mb-5">
            {/* L'en-tête du jour sélectionne (ou désélectionne) toute la journée. */}
            <button
              onClick={() => {
                setPicking(true)
                toggleDay(d.files)
              }}
              className="mb-2 flex items-center gap-2 px-0.5 text-[1rem] font-bold tracking-tight"
            >
              {selecting && (
                <span className={`sel-dot sel-dot-sm ${allOn ? 'on' : 'off-light'}`}>
                  <IconCheck size={11} />
                </span>
              )}
              <span className="capitalize-first">{d.label}</span>
              <span className="text-sm font-medium text-[var(--color-muted)]">{d.files.length}</span>
            </button>
            <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-6">
              {d.files.map((f) => {
                const u = f.thumb_key ? thumbs[f.thumb_key] : undefined
                const on = selection.has(f.id)
                return (
                  <div key={f.id} className="relative" {...pressProps(f)}>
                    <button
                      onClick={() => onTap(f)}
                      className="tile relative block aspect-square w-full overflow-hidden bg-[var(--seg-bg)]"
                      aria-label={f.name}
                    >
                      {u ? (
                        <img src={u} alt="" loading="lazy" className="h-full w-full object-cover" />
                      ) : (
                        <span className="flex h-full items-center justify-center text-xl">
                          {f.kind === 'video' ? '🎬' : f.kind === 'other' ? '📄' : '🖼️'}
                        </span>
                      )}
                    </button>
                    {on && <span className="tile-selected" />}
                    {selecting && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation()
                          toggle(f.id)
                        }}
                        onPointerDown={(e) => e.stopPropagation()}
                        aria-pressed={on}
                        className={`sel-dot sel-dot-tile ${on ? 'on' : ''}`}
                      >
                        <IconCheck size={13} />
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )
      })}

      {more && (
        <div className="text-center">
          <button onClick={() => setLimit((l) => l + PAGE)} className="pill">
            {t('logs.more')}
          </button>
        </div>
      )}

      {/* Barre d'actions de la sélection */}
      {selection.size > 0 && !choice && !moving && (
        <div className="sticky bottom-24 z-30 mt-4 md:bottom-4">
          <div className="sel-bar mx-auto max-w-lg">
            <div className="flex items-center gap-2 px-1 pb-2.5">
              <span className="sel-count">{selection.size}</span>
              <span className="flex-1 text-sm font-bold">{t('select.count')}</span>
              <button
                onClick={() => {
                  setSelection(new Set())
                  setPicking(false)
                }}
                className="icon-btn h-8 w-8 text-xs"
                aria-label="✕"
              >
                ✕
              </button>
            </div>
            <div className="flex items-stretch justify-around gap-1">
              <button
                onClick={() => {
                  void queueExport(chosen())
                  done(`📲 ${selection.size} ${t('exports.queued')}`)
                }}
                disabled={busy}
                className="sel-action"
              >
                <span className="emoji-tile tint-blue">📲</span>
                <span>{t('action.save')}</span>
              </button>
              <button
                onClick={() =>
                  act(async () => {
                    const n = selection.size
                    await moveToShared([...selection])
                    done(`🤝 ${n} · ${t('shared.moved')}`)
                  })
                }
                disabled={busy}
                className="sel-action"
              >
                <span className="emoji-tile tint-violet">🤝</span>
                <span>{t('shared.title')}</span>
              </button>
              <button onClick={() => setMoving(true)} disabled={busy} className="sel-action">
                <span className="emoji-tile tint-yellow">📁</span>
                <span>{t('action.move')}</span>
              </button>
              <button
                onClick={() =>
                  act(async () => {
                    const ids = [...selection]
                    for (const id of ids) await trashFile(id)
                    done(`🗑️ ${ids.length} · ${t('select.trashed')}`)
                  })
                }
                disabled={busy}
                className="sel-action text-[var(--color-danger)]"
              >
                <span className="emoji-tile tint-red">{busy ? <Spinner className="h-4 w-4" /> : '🗑️'}</span>
                <span>{t('action.delete')}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <FileChoiceSheet
        file={choice}
        onClose={() => setChoice(null)}
        onView={
          choice && choice.kind !== 'other'
            ? () => {
                setViewerList(files.filter((x) => x.kind !== 'other'))
                nav(`/view/${choice.scope}/${choice.id}`)
              }
            : undefined
        }
      />

      {moving && (
        <MoveDialog
          ids={[...selection]}
          scope="personal"
          onClose={() => setMoving(false)}
          onMoved={(count) => {
            setMoving(false)
            done(`📁 ${count} · ${t('select.moved')}`)
          }}
        />
      )}
    </section>
  )
}
