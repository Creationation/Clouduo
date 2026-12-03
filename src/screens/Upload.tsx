import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQueue } from '../lib/queue'
import { useI18n } from '../lib/i18n'
import { useAuth } from '../lib/auth'
import { filesFromDataTransfer, filesFromInput } from '../lib/dropFiles'
import type { Scope } from '../lib/types'
import QueueList from '../components/QueueList'
import TransferPanel from '../components/TransferPanel'
import BackgroundHint from '../components/BackgroundHint'
import { galleryState, pickOriginals } from '../lib/gallery'
import { installedVersion } from '../lib/appUpdate'
import { logger } from '../lib/log'
import PageHeader from '../components/PageHeader'
import { Button, Spinner, formatBytes } from '../components/ui'
import { useToast } from '../lib/toast'
import {
  pendingShared,
  onShared,
  fetchSharedFile,
  type SharedFileMeta,
} from '../lib/shareTarget'

// personal / shared = où le fichier atterrit. send = il reste chez moi et
// part en attente chez l'autre (transfert), sans passer par le Commun.
type Dest = 'personal' | 'shared' | 'send'

export default function Upload() {
  const { add } = useQueue()
  const nav = useNavigate()
  const { t } = useI18n()
  const { other } = useAuth()
  const { show: toast } = useToast()
  const [dest, setDest] = useState<Dest>('personal')
  const [note, setNote] = useState('')
  const [dragOver, setDragOver] = useState(false)
  const [scanning, setScanning] = useState(0)
  const [lastAdded, setLastAdded] = useState<{ n: number; bytes: number } | null>(null)
  const [shared, setShared] = useState<SharedFileMeta[]>([])
  const [ingest, setIngest] = useState<{ done: number; total: number } | null>(null)
  // « Effacer du téléphone après l'envoi » : seulement dans l'app Android.
  const [canClean, setCanClean] = useState(false)
  // Galerie intégrée : seulement avec l'app 2.4 ou plus (lecture à la demande).
  const [hasPicker, setHasPicker] = useState(false)
  useEffect(() => {
    installedVersion().then((v) => setHasPicker(!!v && v.versionCode >= 11))
  }, [])
  const [cleanAfter, setCleanAfter] = useState(() => {
    try {
      return localStorage.getItem('bubucloud:cleanAfter') === '1'
    } catch {
      return false
    }
  })
  useEffect(() => {
    galleryState().then((s) => setCanClean(s !== 'web' && s !== 'too-old' && s !== 'unsupported'))
  }, [])
  const setClean = (v: boolean) => {
    setCleanAfter(v)
    try {
      localStorage.setItem('bubucloud:cleanAfter', v ? '1' : '0')
    } catch {
      /* rien */
    }
  }
  const fileInput = useRef<HTMLInputElement>(null)
  const folderInput = useRef<HTMLInputElement>(null)
  const cameraInput = useRef<HTMLInputElement>(null)

  // webkitdirectory n'existe pas dans les types JSX: on le pose sur le DOM.
  useEffect(() => {
    folderInput.current?.setAttribute('webkitdirectory', '')
  }, [])

  // --- Partage Android ---
  // Les fichiers partagés attendent dans le cache natif. On les annonce ici
  // et on ne les rapatrie qu'après accord: rien ne part sans confirmation,
  // et surtout pas vers le Commun par accident.
  // Le même partage arrive par les DEUX chemins (liste d'attente au démarrage
  // + événement conservé et rejoué à l'abonnement) : on fusionne par id,
  // sinon un seul fichier partagé s'affichait « 0/2 ».
  useEffect(() => {
    const merge = (f: SharedFileMeta[]) =>
      setShared((prev) => {
        const seen = new Set(prev.map((m) => m.id))
        const fresh = f.filter((m) => !seen.has(m.id) && seen.add(m.id))
        return fresh.length ? [...prev, ...fresh] : prev
      })
    pendingShared().then((f) => f.length && merge(f))
    return onShared(merge)
  }, [])

  const acceptShared = async () => {
    const metas = shared
    setShared([])
    setIngest({ done: 0, total: metas.length })
    const files: File[] = []
    try {
      for (const m of metas) {
        const f = await fetchSharedFile(m)
        if (f) files.push(f)
        setIngest((p) => (p ? { ...p, done: p.done + 1 } : p))
      }
      if (files.length) await push(files)
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      setIngest(null)
    }
  }

  const push = async (files: File[]) => {
    if (!files.length) {
      setLastAdded({ n: 0, bytes: 0 })
      return
    }

    // Pas de plafond: R2 facture à l'usage, l'espace n'est jamais bloqué.
    const scope: Scope = dest === 'shared' ? 'shared' : 'personal'
    await add(files, {
      scope,
      sendToUserId: dest === 'send' ? other?.id : undefined,
      note: dest === 'send' && note.trim() ? note.trim() : undefined,
      cleanAfter: canClean && cleanAfter,
    })
    setLastAdded({ n: files.length, bytes: files.reduce((s, f) => s + f.size, 0) })
    setNote('')
  }

  // Photos et vidéos du téléphone : sélecteur natif qui lit l'ORIGINAL
  // (position GPS comprise). Sur ordinateur ou ancienne APK, le sélecteur
  // du navigateur prend le relais.
  const pickPhotos = async () => {
    try {
      const res = await pickOriginals((done, total) => setIngest({ done, total }))
      if (res === null) {
        fileInput.current?.click()
        return
      }
      // Certains sélecteurs rendent deux fois la même photo : une seule suffit.
      const seen = new Set<string>()
      const picked = res.files.filter((m) => {
        const k = `${m.name}|${m.size}|${m.modified}`
        return !seen.has(k) && !!seen.add(k)
      })
      if (!picked.length) return
      setIngest({ done: 0, total: picked.length })
      const files: File[] = []
      for (const m of picked) {
        const f = await fetchSharedFile(m)
        if (f) files.push(f)
        setIngest((p) => (p ? { ...p, done: p.done + 1 } : p))
      }
      if (res.originals < res.files.length) {
        logger.warn('upload', 'photos envoyées sans position GPS', {
          sansGps: res.files.length - res.originals,
          total: res.files.length,
        })
      }
      await push(files)
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      setIngest(null)
    }
  }

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault()
    setDragOver(false)
    setScanning(1)
    try {
      const files = await filesFromDataTransfer(e.dataTransfer, setScanning)
      await push(files)
    } finally {
      setScanning(0)
    }
  }

  const destButtons: { key: Dest; label: string; icon?: boolean }[] = [
    { key: 'personal', label: t('gallery.mine') },
    { key: 'shared', label: t('shared.title') },
  ]
  // Le prénom suffit, l'icône dit "envoyer": le libellé complet faisait
  // déborder le sélecteur sur un écran de téléphone.
  if (other) destButtons.push({ key: 'send', label: other.display_name, icon: true })

  return (
    <div className="safe-top mx-auto max-w-2xl px-4">
      <PageHeader
        emoji="⬆️"
        tint="violet"
        title={t('upload.title')}
        right={
          <button onClick={() => nav('/tasks')} className="pill">
            🗂️ {t('tasks.title')}
          </button>
        }
      />
      <TransferPanel kind="up" />
      <BackgroundHint />

      {/* Destination: perso, Commun, ou envoi direct à l'autre */}
      <p className="section-label mt-0">{t('upload.dest')}</p>
      {/* Passage à la ligne, jamais de défilement horizontal: sur téléphone,
          un onglet qui dépasse doit descendre dessous, pas obliger à faire
          glisser du doigt pour découvrir qu'il existe. */}
      <div className="mb-4 grid grid-cols-3 gap-2">
        {destButtons.map((d) => (
          <button
            key={d.key}
            onClick={() => setDest(d.key)}
            className={`glass flex flex-col items-center gap-1.5 rounded-2xl px-2 py-3 text-sm font-semibold transition active:scale-[0.97] ${
              dest === d.key ? 'outline-2 outline-offset-0 outline-[var(--color-accent)] [outline-style:solid]' : 'opacity-75'
            }`}
          >
            <span className={`emoji-tile lg ${d.key === 'personal' ? 'tint-blue' : d.key === 'shared' ? 'tint-pink' : 'tint-peach'}`}>
              {d.key === 'personal' ? '🖼️' : d.key === 'shared' ? '🤝' : '💌'}
            </span>
            <span className="max-w-full truncate">{d.label}</span>
          </button>
        ))}
      </div>

      {dest === 'send' && other && (
        <div className="mb-4">
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t('upload.note')}
            className="field w-full"
          />
          <p className="mt-1.5 text-xs text-[var(--color-muted)]">
            {t('upload.sendHint')} {other.display_name}
          </p>
        </div>
      )}

      {canClean && (
        <button onClick={() => setClean(!cleanAfter)} className="list-group mb-4 w-full">
          <span className="list-row">
            <span className="emoji-tile tint-mint">🧹</span>
            <span className="flex-1 text-left">
              {t('free.toggle')}
              <span className="block text-xs font-medium text-[var(--color-muted)]">{t('free.toggleHint')}</span>
            </span>
            <span className={`switch ${cleanAfter ? 'on' : ''}`} aria-hidden />
          </span>
        </button>
      )}

      {/* Partage Android reçu: on demande confirmation avant de rapatrier */}
      {(shared.length > 0 || ingest) && (
        <div className="glass page-in mb-4 rounded-2xl p-4">
          {ingest ? (
            <div className="flex items-center gap-3 text-sm">
              <Spinner className="h-4 w-4" />
              {t('share.reading')} {ingest.done}/{ingest.total}
            </div>
          ) : (
            <>
              <p className="text-sm font-semibold">
                {t('share.accept')} {shared.length} {t('share.files')}
              </p>
              <p className="mt-1 text-xs text-[var(--color-muted)]">
                {shared
                  .slice(0, 3)
                  .map((f) => f.name)
                  .join(', ')}
                {shared.length > 3 ? ` +${shared.length - 3}` : ''}
                {' · '}
                {formatBytes(shared.reduce((s, f) => s + f.size, 0))}
              </p>
              <p className="mt-1 text-xs text-[var(--color-muted)]">
                {t('share.dest')} <strong>{destButtons.find((d) => d.key === dest)?.label}</strong>
              </p>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <Button variant="ghost" onClick={() => setShared([])}>
                  {t('action.cancel')}
                </Button>
                <Button onClick={acceptShared}>{t('share.confirm')}</Button>
              </div>
            </>
          )}
        </div>
      )}

      {/* Zone drop (PC): fichiers ET dossiers */}
      <div
        onDragOver={(e) => {
          e.preventDefault()
          setDragOver(true)
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
        onClick={() => fileInput.current?.click()}
        className={`glass flex cursor-pointer flex-col items-center justify-center rounded-[26px] border-2 border-dashed px-6 py-12 text-center transition ${
          dragOver
            ? 'scale-[1.01] border-[var(--color-accent)]'
            : 'border-[rgb(var(--accent-rgb)/0.25)]'
        }`}
      >
        <span className="emoji-tile xl tint-violet mb-4">☁️</span>
        {scanning ? (
          <p className="text-sm text-[var(--color-muted)]">
            {t('upload.scanning')} {scanning > 1 ? scanning : ''}
          </p>
        ) : (
          <>
            <p className="text-lg font-extrabold tracking-tight">{t('upload.drop')}</p>
            <p className="mt-1 text-sm font-medium text-[var(--color-muted)]">{t('upload.dropHint')}</p>
          </>
        )}
      </div>

      {lastAdded && !scanning && (
        <p className="mt-2 text-center text-sm text-[var(--color-muted)]">
          {lastAdded.n === 0
            ? t('upload.none')
            : `${lastAdded.n} ${t('upload.added')} · ${formatBytes(lastAdded.bytes)}`}
        </p>
      )}

      {/* Galerie intégrée : journées entières, sans limite (app Android) */}
      {hasPicker && (
        <button
          onClick={() =>
            nav('/pick', {
              state: {
                target: {
                  scope: dest === 'shared' ? 'shared' : 'personal',
                  sendToUserId: dest === 'send' ? other?.id : undefined,
                  note: dest === 'send' && note.trim() ? note.trim() : undefined,
                  cleanAfter: cleanAfter,
                  label: destButtons.find((d) => d.key === dest)?.label ?? '',
                },
              },
            })
          }
          className="picker-cta mt-4 w-full"
        >
          <span className="emoji-tile lg tint-violet">📅</span>
          <span className="min-w-0 flex-1 text-left">
            <span className="block text-base font-extrabold tracking-tight">{t('picker.cta')}</span>
            <span className="block text-xs font-medium text-[var(--color-muted)]">{t('picker.ctaHint')}</span>
          </span>
          <span className="list-chevron">›</span>
        </button>
      )}

      {/* Sélection manuelle: fichiers, dossier (PC), caméra (mobile) */}
      <div className="list-group mt-4">
        {[
          { ref: fileInput, emoji: '🖼️', tint: 'tint-blue', label: t('upload.mobile') },
          { ref: folderInput, emoji: '📁', tint: 'tint-yellow', label: t('upload.folder') },
          { ref: cameraInput, emoji: '📸', tint: 'tint-pink', label: t('upload.camera') },
        ].map((b) => (
          <button
            key={b.emoji}
            onClick={() => (b.ref === fileInput ? void pickPhotos() : b.ref.current?.click())}
            className="list-row"
          >
            <span className={`emoji-tile ${b.tint}`}>{b.emoji}</span>
            <span className="flex-1">{b.label}</span>
            <span className="list-chevron">›</span>
          </button>
        ))}
      </div>

      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          void push(filesFromInput(e.target.files))
          e.target.value = ''
        }}
      />
      <input
        ref={folderInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          void push(filesFromInput(e.target.files))
          e.target.value = ''
        }}
      />
      <input
        ref={cameraInput}
        type="file"
        accept="image/*,video/*"
        capture="environment"
        hidden
        onChange={(e) => {
          void push(filesFromInput(e.target.files))
          e.target.value = ''
        }}
      />

      <QueueList />
    </div>
  )
}
