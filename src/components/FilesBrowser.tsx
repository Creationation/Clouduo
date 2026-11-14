import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, NavLink, useLocation } from 'react-router-dom'
import { folderPath, type LocateTarget } from '../lib/locate'
import { recipientHas } from '../lib/dupes'
import type { FileRow, FileKind, Folder, Scope } from '../lib/types'
import {
  listFiles,
  listFolders,
  createFolder,
  trashFile,
  copyFile,
  moveToShared,
  type KindFilter,
} from '../lib/files'
import { signBatch } from '../lib/urls'
import { useExports } from '../lib/exports'
import { createTransfer } from '../lib/transfers'
import { setViewerList } from '../lib/viewerStore'
import { useAuth } from '../lib/auth'
import { useI18n } from '../lib/i18n'
import { useToast } from '../lib/toast'
import FileTile from './FileTile'
import BottomSheet, { SheetButton } from './BottomSheet'
import FileEditDialog from './FileEditDialog'
import MoveDialog from './MoveDialog'
import TextPromptDialog from './TextPromptDialog'
import { IconChevron, IconCheck, IconDots } from './icons'
import { Button, EmptyState, Spinner, formatBytes } from './ui'
import PageHeader, { EmojiTile } from './PageHeader'

// media = galerie photos/vidéos, documents = tout le reste (kind 'other').
export type BrowserMode = 'media' | 'documents'

interface Crumb {
  id: string | null
  name: string
}

/**
 * Regroupement par JOUR et non par mois: c'est l'unité à laquelle on pense
 * ses photos ("la sortie de dimanche"), et ça rend la sélection d'une journée
 * entière possible en un geste. L'en-tête de chaque jour sert de case à
 * cocher pour tout le groupe.
 */
function groupByDay(files: FileRow[], locale: string) {
  const map = new Map<string, FileRow[]>()
  for (const f of files) {
    const d = new Date(f.taken_at ?? f.created_at)
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
      d.getDate(),
    ).padStart(2, '0')}`
    if (!map.has(key)) map.set(key, [])
    map.get(key)!.push(f)
  }
  const today = new Date().toDateString()
  return [...map].map(([key, fs]) => {
    const [y, m, day] = key.split('-')
    const date = new Date(Number(y), Number(m) - 1, Number(day))
    const isToday = date.toDateString() === today
    return {
      key,
      label: isToday
        ? date.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' })
        : date.toLocaleDateString(locale, {
            weekday: 'long',
            day: 'numeric',
            month: 'long',
            year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
          }),
      files: fs,
    }
  })
}

// Quatre densités, de la planche-contact à la grande vignette. Les valeurs
// montent d'un cran sur écran large: à surface égale, un bureau tient plus de
// colonnes qu'un téléphone sans que les vignettes deviennent minuscules.
type TileSize = 'xs' | 's' | 'm' | 'l'
const GRID: Record<TileSize, string> = {
  xs: 'grid-cols-5 gap-0.5 sm:grid-cols-8',
  s: 'grid-cols-4 gap-1 sm:grid-cols-6',
  m: 'grid-cols-3 gap-1.5 sm:grid-cols-5',
  l: 'grid-cols-2 gap-2 sm:grid-cols-3',
}
const SIZES: { key: TileSize; label: string }[] = [
  { key: 'xs', label: 'XS' },
  { key: 's', label: 'S' },
  { key: 'm', label: 'M' },
  { key: 'l', label: 'L' },
]

export default function FilesBrowser({
  scope,
  mode = 'media',
}: {
  scope: Scope
  mode?: BrowserMode
}) {
  const nav = useNavigate()
  const { other } = useAuth()
  const { t, lang } = useI18n()
  const { show: toast } = useToast()
  const { add: queueExport, activeCount: exporting } = useExports()
  const locale = lang === 'de' ? 'de-AT' : 'fr-FR'

  const [crumbs, setCrumbs] = useState<Crumb[]>([{ id: null, name: '' }])
  const [kind, setKind] = useState<KindFilter>('all')
  const [asc, setAsc] = useState(false)
  const [folders, setFolders] = useState<Folder[]>([])
  const [files, setFiles] = useState<FileRow[]>([])
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [sheet, setSheet] = useState<FileRow | null>(null)
  const [editing, setEditing] = useState<FileRow | null>(null)
  const [selection, setSelection] = useState<Set<string>>(new Set())
  const [moving, setMoving] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [sending, setSending] = useState(false)
  const [newFolder, setNewFolder] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)

  // --- Retrouver un fichier (venu d'Envois, Reçus ou Tâches) -------------
  // La cible arrive dans l'état de navigation. On ouvre son dossier, on
  // attend le chargement, on fait défiler en douceur, puis la vignette
  // s'illumine jusqu'à ce qu'on la touche.
  const location = useLocation()
  const pendingLocate = useRef<LocateTarget | null>(null)
  const [glow, setGlow] = useState<{ id: string; leaving: boolean } | null>(null)
  useEffect(() => {
    const target = (location.state as { locate?: LocateTarget } | null)?.locate
    if (!target) return
    // L'état est consommé : un retour arrière ne relance pas la recherche.
    nav(location.pathname, { replace: true, state: null })
    pendingLocate.current = target
    setGlow(null)
    setKind('all')
    void folderPath(target.folderId).then((chain) =>
      setCrumbs([{ id: null, name: '' }, ...chain]),
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key])

  // Toucher le fichier illuminé éteint la lumière, en fondu.
  const releaseGlow = (id: string): boolean => {
    if (!glow || glow.id !== id || glow.leaving) return false
    setGlow({ id, leaving: true })
    window.setTimeout(() => setGlow((g) => (g?.id === id ? null : g)), 450)
    return true
  }

  // Taille des vignettes: liée à l'APPAREIL, comme le thème. On ne veut pas
  // la même densité sur un téléphone et sur un écran de bureau.
  const [size, setSize] = useState<TileSize>(
    () => (localStorage.getItem('tileSize') as TileSize) || 'm',
  )
  const chooseSize = (s: TileSize) => {
    localStorage.setItem('tileSize', s)
    setSize(s)
  }

  // Mode sélection: tant qu'il est éteint, les tuiles restent nues. Les
  // pastilles et le bouton d'actions sur chaque vignette, c'est exactement ce
  // qui faisait « vieux gestionnaire de fichiers ». Un appui long les rappelle.
  const [picking, setPicking] = useState(false)
  const selecting = picking || selection.size > 0
  // Dès qu'on décoche la dernière photo, le mode sélection se referme et les
  // pastilles disparaissent, jusqu'au prochain appui long. On ne réagit qu'au
  // passage de « quelque chose » à « rien » : le bouton Sélectionner, qui
  // ouvre le mode sans rien cocher, ne doit pas se refermer aussitôt.
  const prevCount = useRef(selection.size)
  useEffect(() => {
    if (prevCount.current > 0 && selection.size === 0) setPicking(false)
    prevCount.current = selection.size
  }, [selection.size])
  // Appui long. Deux details qui l'empechaient de marcher sur un vrai doigt:
  //  - le moindre mouvement annulait l'appui, or un doigt bouge toujours de
  //    quelques pixels. On tolere donc une marge avant d'abandonner;
  //  - au relachement, le clic de la tuile partait quand meme, et comme on
  //    venait de passer en mode selection il DESELECTIONNAIT aussitot ce
  //    qu'on venait de selectionner. Rien ne se passait, en apparence.
  const longPress = useRef<number | null>(null)
  const pressAt = useRef<{ x: number; y: number } | null>(null)
  const pressed = useRef(false)
  const SLOP = 12 // pixels toleres avant de considerer que le doigt defile

  const cancelPress = () => {
    if (longPress.current) clearTimeout(longPress.current)
    longPress.current = null
    pressAt.current = null
  }

  // Memes gestes pour une tuile de galerie et pour une ligne de document.
  const pressProps = (f: FileRow) => ({
    onPointerDown: (e: React.PointerEvent) => {
      pressAt.current = { x: e.clientX, y: e.clientY }
      longPress.current = window.setTimeout(() => {
        longPress.current = null
        pressed.current = true
        setPicking(true)
        if (!selection.has(f.id)) toggle(f.id)
        // Selectionner, et c'est tout : la barre de selection propose deja
        // les actions. Ouvrir en plus le menu empilait deux fenetres.
        navigator.vibrate?.(12)
      }, 450)
    },
    onPointerUp: cancelPress,
    onPointerMove: (e: React.PointerEvent) => {
      const p = pressAt.current
      if (!p) return
      if (Math.abs(e.clientX - p.x) > SLOP || Math.abs(e.clientY - p.y) > SLOP)
        cancelPress()
    },
    onPointerCancel: cancelPress,
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
  })

  // Un clic qui suit un appui long ne doit rien defaire: l'appui a tranche.
  const afterPress = (): boolean => {
    if (!pressed.current) return false
    pressed.current = false
    return true
  }

  const folderId = crumbs[crumbs.length - 1].id
  const isDocs = mode === 'documents'

  // La galerie ne montre QUE photos et vidéos, les documents ont leur section.
  const kinds: FileKind[] = useMemo(
    () => (isDocs ? ['other'] : kind === 'all' ? ['photo', 'video'] : [kind as FileKind]),
    [isDocs, kind],
  )

  /**
   * Sans try/finally, une simple coupure réseau laissait `loading` à true
   * pour toujours: l'utilisateur restait devant un rond qui tourne, sans
   * message ni moyen de réessayer. Constaté en production, une requête vers
   * Supabase peut échouer en 503 sans prévenir.
   */
  const load = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const [fl, fi] = await Promise.all([
        listFolders(scope, folderId),
        listFiles({ scope, folderId, kinds, asc }),
      ])
      setFolders(fl)
      setFiles(fi)
      if (!isDocs) setViewerList(fi)

      // Les miniatures ne doivent pas empêcher la galerie de s'afficher, mais
      // leur échec ne doit plus être muet non plus: une galerie entièrement
      // grise, sans un mot, ne laisse aucune prise pour comprendre.
      const keys = fi.map((f) => f.thumb_key).filter(Boolean) as string[]
      if (keys.length)
        signBatch(keys)
          .then(setThumbs)
          .catch((e) => {
            setThumbs({})
            toast(
              `${t('common.thumbsFailed')} ${
                e instanceof Error ? e.message : String(e)
              }`,
              'error',
            )
          })
      else setThumbs({})
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, folderId, kinds, asc, isDocs])

  useEffect(() => {
    load()
  }, [load])

  useEffect(() => {
    const target = pendingLocate.current
    if (!target || loading) return
    if ((target.folderId ?? null) !== (folderId ?? null)) return
    // Le filtre Photos/Vidéos repasse sur Tout : on attend la liste complète.
    if (!isDocs && kind !== 'all') return
    if (!files.some((f) => f.id === target.id)) {
      // Pas (encore) dans la liste chargée : soit le dossier vient de
      // changer et la liste suit, soit le fichier n'est plus là.
      if (!loading) {
        pendingLocate.current = null
        toast(t('locate.notHere'), 'info')
      }
      return
    }
    pendingLocate.current = null
    // On laisse la page finir d'entrer (animation) avant de défiler.
    window.setTimeout(() => {
      const el = document.querySelector(`[data-file-id="${target.id}"]`)
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      window.setTimeout(() => setGlow({ id: target.id, leaving: false }), 350)
    }, 320)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, files, folderId, kind])

  // Une sélection n'a plus de sens après un changement de dossier ou de tri.
  useEffect(() => {
    setSelection(new Set())
    setPicking(false)
  }, [folderId, scope, mode, kind, asc])

  const groups = useMemo(() => groupByDay(files, locale), [files, locale])

  const allSelected = files.length > 0 && selection.size === files.length

  const toggleAll = () =>
    setSelection(allSelected ? new Set() : new Set(files.map((f) => f.id)))

  // Cocher/décocher une journée entière depuis son en-tête.
  const toggleDay = (dayFiles: FileRow[]) =>
    setSelection((prev) => {
      const next = new Set(prev)
      const allIn = dayFiles.every((f) => next.has(f.id))
      for (const f of dayFiles) {
        if (allIn) next.delete(f.id)
        else next.add(f.id)
      }
      return next
    })

  // Suppression d'une sélection: vers la corbeille, jamais directement
  // détruite. La destruction définitive reste un geste séparé, depuis la
  // corbeille, et elle est irréversible.
  const trashSelection = async () => {
    const ids = [...selection]
    setSending(true)
    try {
      for (const id of ids) await trashFile(id)
      toast(`${ids.length} · ${t('select.trashed')}`, 'success')
      setSelection(new Set())
      load()
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      setSending(false)
    }
  }

  const openFolder = (f: Folder) => setCrumbs([...crumbs, { id: f.id, name: f.name }])
  const goCrumb = (i: number) => setCrumbs(crumbs.slice(0, i + 1))

  // Tout est ecrit par l'app: la pellicule pour une photo ou une video,
  // Telechargements pour un document. Le navigateur n'intervient que sur
  // ordinateur, ou il est la seule voie possible.
  // Enregistrer ne bloque plus l'ecran: les fichiers partent dans la file
  // commune et s'enregistrent un par un, dans l'ordre, pendant qu'on continue
  // a naviguer. L'avancement se suit dans l'ecran Enregistrements.
  const saveMany = async (chosen: FileRow[]) => {
    if (!chosen.length) return
    await queueExport(chosen)
    toast(`${chosen.length} · ${t('file.queued')}`, 'success')
  }

  const saveOne = (f: FileRow) => saveMany([f])
  const saveSelection = () => saveMany(files.filter((f) => selection.has(f.id)))

  // Un document n'a rien à faire dans la visionneuse: on l'enregistre.
  const openFile = (f: FileRow) => {
    if (isDocs) {
      void saveOne(f)
      return
    }
    setViewerList(files)
    nav(`/view/${scope}/${f.id}`)
  }

  const toggle = (id: string) =>
    setSelection((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const onNewFolder = async (name: string) => {
    setNewFolder(false)
    try {
      await createFolder(name, scope, folderId)
      load()
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    }
  }

  // --- Actions sur un fichier ---
  const act = {
    // Une photo doit atterrir dans la Galerie, pas dans « Telechargements ».
    // saveFile s'en charge sur telephone et retombe sur le telechargement
    // classique ailleurs; on dit ensuite ou le fichier est reellement alle.
    download: saveOne,
    edit: (f: FileRow) => setEditing(f),
    toShared: async (f: FileRow) => {
      await copyFile(f.id, 'shared', null)
    },
    recover: async (f: FileRow) => {
      await copyFile(f.id, 'personal', null)
    },
    send: async (f: FileRow) => {
      await sendFiles([f])
    },
    remove: async (f: FileRow) => {
      await trashFile(f.id)
      load()
    },
  }

  // --- Actions sur la sélection ---
  // Envoi à l'autre : ce qu'il a déjà (même contenu, perso ou Commun) n'est
  // pas renvoyé, et on le dit. Tout part dans UN envoi (un seul lot côté
  // Reçus), et un fichier déjà en attente chez lui n'est pas une erreur.
  const sendFiles = async (list: FileRow[]): Promise<boolean> => {
    if (!other || !list.length) return false
    const has = await recipientHas(other.id, list.map((f) => f.content_hash))
    const fresh = list.filter((f) => !f.content_hash || !has.has(f.content_hash))
    const skipped = list.length - fresh.length
    const batch = crypto.randomUUID()
    let sent = 0
    for (const f of fresh) {
      try {
        await createTransfer(f.id, other.id, undefined, batch)
        sent++
      } catch (e) {
        if ((e as { code?: string }).code === '23505') sent++
        else throw e
      }
    }
    const parts: string[] = []
    if (sent) parts.push(`💌 ${sent} ${t('select.sent')}`)
    if (skipped) parts.push(`🔁 ${skipped} ${t('dupes.alreadyThere')} ${other.display_name}`)
    toast(parts.join(' · '), skipped && !sent ? 'info' : 'success', 6000)
    return true
  }

  const sendSelection = async () => {
    if (!other) return
    setSending(true)
    try {
      await sendFiles(files.filter((f) => selection.has(f.id)))
      setSelection(new Set())
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      setSending(false)
    }
  }

  // Vers le Commun: soit la ligne y va (déplacer), soit une seconde
  // référence y est créée et l'original reste (copier). Aucun octet ne bouge
  // dans les deux cas, c'est le même objet R2.
  const toShared = async (mode: 'move' | 'copy') => {
    const ids = [...selection]
    setSharing(false)
    setSending(true)
    try {
      if (mode === 'move') {
        await moveToShared(ids)
      } else {
        for (const id of ids) await copyFile(id, 'shared', null)
      }
      toast(
        `${ids.length} · ${t(mode === 'move' ? 'shared.moved' : 'shared.copied')}`,
        'success',
      )
      setSelection(new Set())
      load()
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      setSending(false)
    }
  }

  const title = isDocs
    ? scope === 'shared'
      ? t('docs.shared')
      : t('docs.title')
    : scope === 'shared'
      ? t('shared.title')
      : t('gallery.mine')

  return (
    <div className="safe-top mx-auto max-w-3xl p-4">
      <PageHeader
        emoji={isDocs ? '📄' : scope === 'shared' ? '🤝' : '🖼️'}
        tint={isDocs ? 'peach' : scope === 'shared' ? 'pink' : 'blue'}
        title={crumbs.length > 1 ? crumbs[crumbs.length - 1].name : title}
        sub={
          crumbs.length > 1
            ? crumbs.slice(0, -1).map((c) => c.name).join(' › ')
            : !loading && files.length > 0
              ? `${files.length} ${isDocs ? t('common.files') : t('gallery.items')}`
              : undefined
        }
        left={
          crumbs.length > 1 ? (
            <button
              onClick={() => goCrumb(crumbs.length - 2)}
              aria-label={t('action.back')}
              title={t('action.back')}
              className="icon-btn mb-1.5"
            >
              <IconChevron size={18} />
            </button>
          ) : undefined
        }
        right={
          <>
            {files.length > 0 && (
              <button
                onClick={() => {
                  if (selecting) {
                    setSelection(new Set())
                    setPicking(false)
                  } else setPicking(true)
                }}
                className={`pill ${selecting ? 'pill-on' : ''}`}
              >
                {selecting ? t('select.done') : t('select.start')}
              </button>
            )}
            {isDocs && (
              <button
                onClick={() => setAsc((v) => !v)}
                className="icon-btn"
                title={asc ? t('sort.oldest') : t('sort.newest')}
                aria-label={asc ? t('sort.oldest') : t('sort.newest')}
              >
                <span className={`inline-block text-sm font-bold transition ${asc ? 'rotate-180' : ''}`}>↓</span>
              </button>
            )}
            <button
              onClick={() => setNewFolder(true)}
              aria-label={t('action.newFolder')}
              title={t('action.newFolder')}
              className="icon-btn"
            >
              <span className="text-[1.05rem]">📁</span>
            </button>
          </>
        }
      />

      {/* Le Commun gère ses deux onglets lui-même. */}
      {scope === 'shared' && (
        <div className="seg mb-3">
          {[
            { to: '/shared', label: `🖼️ ${t('shared.media')}` },
            { to: '/shared/docs', label: `📄 ${t('nav.docs')}` },
          ].map((tab) => (
            <NavLink key={tab.to} to={tab.to} end>
              {tab.label}
            </NavLink>
          ))}
        </div>
      )}

      {/* Filtres : le segment prend la largeur, tri et taille en boutons ronds */}
      <div className={`mb-5 flex items-center gap-2 ${isDocs ? 'hidden' : ''}`}>
        {!isDocs && (
          <div className="seg flex-1">
            {(['all', 'photo', 'video'] as KindFilter[]).map((k) => (
              <button
                key={k}
                onClick={() => setKind(k)}
                className={`flex-1 ${kind === k ? 'seg-on' : ''}`}
              >
                {k === 'all'
                  ? t('gallery.all')
                  : k === 'photo'
                    ? t('gallery.photos')
                    : t('gallery.videos')}
              </button>
            ))}
          </div>
        )}
        {isDocs && <div className="flex-1" />}
        <button
          onClick={() => setAsc((v) => !v)}
          className="icon-btn"
          title={asc ? t('sort.oldest') : t('sort.newest')}
          aria-label={asc ? t('sort.oldest') : t('sort.newest')}
        >
          <span className={`inline-block text-sm font-bold transition ${asc ? 'rotate-180' : ''}`}>↓</span>
        </button>
        {!isDocs && (
          <button
            onClick={() => {
              const i = SIZES.findIndex((x) => x.key === size)
              chooseSize(SIZES[(i + 1) % SIZES.length].key)
            }}
            className="icon-btn text-[0.7rem] font-extrabold"
            title={t('view.size')}
            aria-label={t('view.size')}
          >
            {SIZES.find((x) => x.key === size)?.label}
          </button>
        )}
      </div>

      {loading ? (
        <div className="flex justify-center py-16 text-[var(--color-muted)]">
          <Spinner />
        </div>
      ) : loadError ? (
        <div className="glass glass-menu mx-auto mt-6 max-w-sm rounded-2xl p-4 text-center">
          <p className="mb-1 text-sm font-semibold">{t('common.loadFailed')}</p>
          <p className="mb-3 break-words text-xs text-[var(--color-muted)]">
            {loadError}
          </p>
          <Button onClick={load} className="w-full">
            {t('upload.retry')}
          </Button>
        </div>
      ) : folders.length === 0 && files.length === 0 ? (
        <EmptyState emoji={isDocs ? '📄' : scope === 'shared' ? '🤝' : '🖼️'}>
          {isDocs
            ? t('docs.empty')
            : scope === 'shared'
              ? t('shared.empty')
              : t('gallery.empty')}
        </EmptyState>
      ) : (
        <>
          {/* Dossiers */}
          {folders.length > 0 && (
            <div className="mb-7">
              <p className="mb-2.5 px-0.5 text-[1.05rem] font-bold tracking-tight">
                {isDocs ? t('gallery.folders') : t('gallery.albums')}
              </p>
              <div className="no-scrollbar -mx-4 flex gap-3 overflow-x-auto px-4 pb-1">
                {folders.map((f, i) => (
                  <button
                    key={f.id}
                    onClick={() => openFolder(f)}
                    className="w-[7.5rem] shrink-0 text-left transition active:scale-[0.97]"
                  >
                    <span
                      className={`album-cover ${['tint-blue', 'tint-pink', 'tint-mint', 'tint-peach', 'tint-violet', 'tint-yellow'][i % 6]}`}
                    >
                      📁
                    </span>
                    <span className="mt-1.5 block truncate text-sm font-semibold">{f.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Fichiers groupés par mois */}
          {groups.map((g) => (
            <section key={g.key} className="mb-7">
              {/* L'en-tête du jour est cliquable: un geste pour toute la
                  journée, ce qui évite de cocher trente photos une à une. */}
              <button
                onClick={() => toggleDay(g.files)}
                className="mb-2.5 flex items-center gap-2 px-0.5 text-[1.05rem] font-bold tracking-tight transition"
              >
                {selecting && (
                  <span
                    className={`sel-dot sel-dot-sm ${
                      g.files.every((f) => selection.has(f.id)) ? 'on' : 'off-light'
                    }`}
                  >
                    <IconCheck size={11} />
                  </span>
                )}
                <span className="capitalize-first">{g.label}</span>
                <span className="text-sm font-medium text-[var(--color-muted)]">
                  {g.files.length}
                </span>
              </button>

              {isDocs ? (
                <div className="flex flex-col gap-1.5">
                  {g.files.map((f) => (
                    <div
                      key={f.id}
                      data-file-id={f.id}
                      className={glow?.id === f.id ? (glow.leaving ? 'locate-glow leaving' : 'locate-glow') : ''}
                      {...pressProps(f)}
                    >
                      <DocRow
                        file={f}
                        locale={locale}
                        selected={selection.has(f.id)}
                        onToggle={() => toggle(f.id)}
                        onOpen={() => {
                          if (afterPress()) return
                          if (releaseGlow(f.id)) return
                          if (selecting) toggle(f.id)
                          else openFile(f)
                        }}
                        onMore={() => setSheet(f)}
                      />
                    </div>
                  ))}
                </div>
              ) : (
                <div className={`grid ${GRID[size]}`}>
                  {g.files.map((f) => (
                    <div
                      key={f.id}
                      data-file-id={f.id}
                      className={`relative ${glow?.id === f.id ? (glow.leaving ? 'locate-glow leaving' : 'locate-glow') : ''}`}
                      // Appui long: on entre en sélection avec cet élément
                      // déjà coché, comme dans une galerie de téléphone. Le
                      // minuteur est annulé dès que le doigt bouge, sinon un
                      // simple défilement déclencherait la sélection.
                      {...pressProps(f)}
                    >
                      <FileTile
                        file={f}
                        thumbUrl={f.thumb_key ? thumbs[f.thumb_key] : undefined}
                        onClick={() => {
                          if (afterPress()) return
                          if (releaseGlow(f.id)) return
                          if (selecting) toggle(f.id)
                          else openFile(f)
                        }}
                      />
                      {/* Sélectionnée : voile léger + liseré, comme Photos. */}
                      {selection.has(f.id) && <span className="tile-selected" />}
                      {selecting && (
                        <SelectDot
                          selected={selection.has(f.id)}
                          onClick={() => toggle(f.id)}
                        />
                      )}
                      {/* Les actions de la photo, toujours accessibles. */}
                      <button
                        onClick={(e) => {
                          e.stopPropagation()
                          setSheet(f)
                        }}
                        onPointerDown={(e) => e.stopPropagation()}
                        className="more-dot"
                        aria-label="actions"
                      >
                        <IconDots size={16} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          ))}
        </>
      )}

      {/* Barre de sélection : une seule, flottante, au-dessus des onglets.
          Masquée pendant qu'une fenêtre d'actions est ouverte : jamais deux
          panneaux l'un sur l'autre. */}
      {selection.size > 0 && !sheet && !sharing && !moving && (
        <div className="sticky bottom-24 z-30 mt-4 md:bottom-4">
          <div className="sel-bar mx-auto max-w-lg">
            <div className="flex items-center gap-2 px-1 pb-2.5">
              <span className="sel-count">{selection.size}</span>
              <span className="flex-1 text-sm font-bold">{t('select.count')}</span>
              <button onClick={toggleAll} className="whitespace-nowrap text-sm font-semibold text-[var(--color-accent)]">
                {allSelected ? t('select.none') : t('select.all')}
              </button>
              <button
                onClick={() => {
                  setSelection(new Set())
                  setPicking(false)
                }}
                aria-label={t('select.none')}
                className="icon-btn ml-1 h-8 w-8 text-xs"
              >
                ✕
              </button>
            </div>
            <div className="flex items-stretch justify-around gap-1">
              {other && (
                <button
                  onClick={sendSelection}
                  disabled={sending}
                  className="sel-action"
                  title={`${t('action.send')} ${other.display_name}`}
                >
                  <span className="emoji-tile tint-pink">{sending ? <Spinner className="h-4 w-4" /> : '💌'}</span>
                  <span className="truncate">{other.display_name}</span>
                </button>
              )}
              {scope === 'personal' && (
                <button onClick={() => setSharing(true)} className="sel-action">
                  <span className="emoji-tile tint-violet">🤝</span>
                  <span>{t('shared.title')}</span>
                </button>
              )}
              <button onClick={saveSelection} className="sel-action">
                <span className="emoji-tile tint-blue">📲</span>
                <span>
                  {t('action.save')}
                  {exporting > 0 ? ` (${exporting})` : ''}
                </span>
              </button>
              <button onClick={() => setMoving(true)} className="sel-action">
                <span className="emoji-tile tint-yellow">📁</span>
                <span>{t('action.move')}</span>
              </button>
              <button onClick={trashSelection} disabled={sending} className="sel-action text-[var(--color-danger)]">
                <span className="emoji-tile tint-red">🗑️</span>
                <span>{t('action.delete')}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Feuille d'actions */}
      <BottomSheet open={!!sheet} onClose={() => setSheet(null)} title={sheet?.name}>
        {sheet && (
          <>
            <SheetButton onClick={() => run(act.download, sheet, setSheet)}>
              <EmojiTile emoji="📲" tint="blue" /> {t('action.download')}
            </SheetButton>
            {other && (
              <SheetButton onClick={() => run(act.send, sheet, setSheet)}>
                <EmojiTile emoji="💌" tint="pink" /> {t('action.send')} {other.display_name}
              </SheetButton>
            )}
            {scope === 'personal' ? (
              <SheetButton onClick={() => run(act.toShared, sheet, setSheet)}>
                <EmojiTile emoji="🤝" tint="violet" /> {t('action.moveToShared')}
              </SheetButton>
            ) : (
              <SheetButton onClick={() => run(act.recover, sheet, setSheet)}>
                <EmojiTile emoji="↩️" tint="mint" /> {t('action.recover')}
              </SheetButton>
            )}
            <SheetButton onClick={() => run(act.edit, sheet, setSheet)}>
              <EmojiTile emoji="✏️" tint="yellow" /> {t('action.edit')}
            </SheetButton>
            <SheetButton danger onClick={() => run(act.remove, sheet, setSheet)}>
              <EmojiTile emoji="🗑️" tint="red" /> {t('action.delete')}
            </SheetButton>
          </>
        )}
      </BottomSheet>

      {editing && (
        <FileEditDialog
          file={editing}
          onClose={() => setEditing(null)}
          onSaved={load}
        />
      )}

      {/* Choix déplacer / copier vers le Commun */}
      <BottomSheet
        open={sharing}
        onClose={() => setSharing(false)}
        title={`${selection.size} ${t('select.count')}`}
      >
        <SheetButton onClick={() => toShared('move')}>
          <EmojiTile emoji="🚚" tint="violet" /> {t('shared.moveHere')}
        </SheetButton>
        <SheetButton onClick={() => toShared('copy')}>
          <EmojiTile emoji="📑" tint="blue" /> {t('shared.copyHere')}
        </SheetButton>
        <p className="px-4 pb-2 pt-1 text-xs text-[var(--color-muted)]">
          {t('shared.moveCopyHint')}
        </p>
      </BottomSheet>

      {newFolder && (
        <TextPromptDialog
          title={t('action.newFolder')}
          placeholder={t('folder.name')}
          confirmLabel={t('action.create')}
          onCancel={() => setNewFolder(false)}
          onConfirm={onNewFolder}
        />
      )}

      {moving && (
        <MoveDialog
          ids={[...selection]}
          scope={scope}
          onClose={() => setMoving(false)}
          onMoved={(count) => {
            // Sans confirmation, un déplacement réussi ressemble à un
            // déplacement raté: la fenêtre se referme et les fichiers ont
            // simplement disparu de l'écran où on se trouve.
            toast(`${count} · ${t('select.moved')}`, 'success')
            setSelection(new Set())
            load()
          }}
        />
      )}
    </div>
  )
}

// Pastille de sélection sur une tuile de galerie. Toujours au même endroit,
// même taille cochée ou non : seul le remplissage change.
function SelectDot({ selected, onClick }: { selected: boolean; onClick: () => void }) {
  return (
    <button
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
      onPointerDown={(e) => e.stopPropagation()}
      aria-label="select"
      aria-pressed={selected}
      className={`sel-dot sel-dot-tile ${selected ? 'on' : ''}`}
    >
      <IconCheck size={13} />
    </button>
  )
}

// Ligne de document: chaque fichier porte sa propre date.
function DocRow({
  file,
  locale,
  selected,
  onToggle,
  onOpen,
  onMore,
}: {
  file: FileRow
  locale: string
  selected: boolean
  onToggle: () => void
  onOpen: () => void
  onMore: () => void
}) {
  const d = new Date(file.taken_at ?? file.created_at)
  const ext = file.name.slice(file.name.lastIndexOf('.') + 1).toUpperCase()
  return (
    <div
      className={`glass flex items-center gap-3 rounded-2xl p-2.5 transition ${
        selected ? 'outline-2 outline-[var(--color-accent)] [outline-style:solid]' : ''
      }`}
    >
      <button
        onClick={onToggle}
        aria-label="select"
        className={`sel-dot shrink-0 ${selected ? 'on' : 'off-light'}`}
      >
        <IconCheck size={12} />
      </button>

      <button onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        <span className="relative shrink-0">
          <span className={`emoji-tile lg ${docTint(ext)}`}>{docEmoji(ext)}</span>
          <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 rounded-full bg-[var(--glass-menu-bg)] px-1 text-[8px] font-extrabold shadow-sm">
            {ext.slice(0, 4)}
          </span>
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold">{file.name}</span>
          <span className="block text-xs text-[var(--color-muted)]">
            {d.toLocaleDateString(locale, {
              day: '2-digit',
              month: 'short',
              year: 'numeric',
            })}
            {' · '}
            {formatBytes(file.size_bytes)}
          </span>
        </span>
      </button>

      <button onClick={onMore} aria-label="actions" className="icon-btn h-8 w-8 text-[var(--color-muted)]">
        <IconDots size={16} />
      </button>
    </div>
  )
}

// Emoji selon le type de document.
function docEmoji(ext: string): string {
  if (ext === 'PDF') return '📕'
  if (['DOC', 'DOCX', 'ODT', 'TXT', 'RTF', 'MD'].includes(ext)) return '📝'
  if (['XLS', 'XLSX', 'CSV', 'ODS'].includes(ext)) return '📊'
  if (['PPT', 'PPTX', 'KEY', 'ODP'].includes(ext)) return '📽️'
  if (['ZIP', 'RAR', '7Z', 'TAR', 'GZ'].includes(ext)) return '🗜️'
  if (['MP3', 'WAV', 'M4A', 'AAC', 'OGG', 'FLAC'].includes(ext)) return '🎵'
  if (['APK', 'EXE', 'MSI', 'DMG'].includes(ext)) return '📦'
  return '📄'
}
function docTint(ext: string): string {
  if (ext === 'PDF') return 'tint-red'
  if (['XLS', 'XLSX', 'CSV', 'ODS'].includes(ext)) return 'tint-mint'
  if (['DOC', 'DOCX', 'ODT', 'TXT', 'RTF', 'MD'].includes(ext)) return 'tint-blue'
  return 'tint-peach'
}

// Exécute une action puis ferme la feuille.
function run(
  fn: (f: FileRow) => void | Promise<void>,
  file: FileRow,
  close: (v: null) => void,
) {
  Promise.resolve(fn(file)).finally(() => close(null))
}
