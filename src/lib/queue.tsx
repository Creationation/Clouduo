import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  allItems,
  deleteItem,
  dropBlob,
  pruneBlobs,
  putBlob,
  putItem,
  putItems,
  type QueueItem,
  type QueueStatus,
} from './db'
import { useI18n } from './i18n'
import { detectKind, resolveMime } from './media'
import { useToast } from './toast'
import { runExclusive } from './lane'
import { processItem } from './uploader'
import { invokeFunction, supabase } from './supabase'
import { errorText, uploadErrorKey } from './uploadErrors'
import { logger } from './log'
import { track, clearMeter } from './speed'
import { createTask, markTaskItem } from './tasks'
import { useNavigate } from 'react-router-dom'
import type { Scope } from './types'

// Un fichier à la fois. Trois envois simultanés ne vont pas plus vite (la
// bande passante du téléphone est la même), mais multiplient les délais
// d'attente, les URL signées qui expirent pendant qu'on patiente, et les
// échecs sans cause apparente. Un gros fichier ouvre de toute façon plusieurs
// parts en parallèle à l'intérieur de son propre envoi (voir uploader.ts).
const CONCURRENCY = 1

// Une coupure réseau ne doit pas transformer un envoi en échec définitif.
// L'app est souvent en fond, sur un téléphone qui change de wifi ou perd la
// 4G: on repart tout seul, en espaçant les tentatives, et on ne dérange
// l'utilisateur que si on finit par abandonner.
const RETRY_MAX = 10
const retryDelay = (n: number) => Math.min(120_000, 1500 * 2 ** n)
// Hors ligne : on n'use pas les tentatives, on attend le retour du réseau
// (l'événement « online » relance tout). Ce délai n'est qu'un filet.
const OFFLINE_WAIT = 5 * 60_000
// Session expirée pendant que l'app dormait, ou URL signée périmée (HTTP 403):
// une nouvelle session et une nouvelle signature suffisent presque toujours.
const AUTH_RETRY_MAX = 2

// Copie de sécurité des octets (pour reprendre après fermeture de l'app).
// Sans limite, deux cents fichiers dont des vidéos de plusieurs centaines de
// Mo étaient TOUS recopiés dans le stockage du site, en même temps que les
// envois lisaient ces mêmes fichiers: le téléphone saturait, le stockage du
// site refusait d'écrire et les envois tombaient en erreur rouge. Au-delà de
// ces seuils, l'envoi part sans copie: il ne survivra pas à une fermeture de
// l'app, mais il n'abîme plus rien.
const BLOB_MAX_FILE = 300 * 1024 * 1024
const BLOB_MAX_TOTAL = 1.5 * 1024 ** 3

async function roomForBlob(size: number): Promise<boolean> {
  if (size > BLOB_MAX_FILE) return false
  try {
    const est = await navigator.storage?.estimate?.()
    if (!est?.quota) return true
    const usage = est.usage ?? 0
    return usage + size < Math.min(BLOB_MAX_TOTAL, est.quota * 0.5)
  } catch {
    return true
  }
}

interface AddOptions {
  scope: Scope
  folderId?: string | null
  sendToUserId?: string
  note?: string
  /** Proposer d'effacer du téléphone une fois l'envoi terminé. */
  cleanAfter?: boolean
  /** Reprise depuis une tâche : « nom|taille » -> identifiant d'origine.
   *  L'envoi garde son identifiant (donc sa place dans la tâche et sa clé de
   *  stockage) au lieu de repartir comme un nouveau fichier. */
  reuse?: Map<string, string>
}

interface QueueContextValue {
  items: QueueItem[]
  add: (files: File[] | FileList, opts: AddOptions) => Promise<void>
  pause: (id: string) => void
  resume: (id: string) => void
  retry: (id: string) => void
  remove: (id: string) => void
  clearFinished: () => void
  activeCount: number
  /** Relance ces envois. Renvoie ceux qu'il faut resélectionner (fichier
   *  absent de l'appareil ou plus dans la file). */
  retryMany: (ids: string[]) => string[]
  /** Photos et vidéos de la galerie intégrée (lues seulement à leur tour). */
  addPhone: (items: PhoneSource[], opts: AddOptions) => Promise<void>
}

export interface PhoneSource {
  uri: string
  name: string
  size: number
  mime: string
  modified: number
}

const QueueContext = createContext<QueueContextValue>({} as QueueContextValue)

function uuid() {
  return crypto.randomUUID()
}

const isFinished = (s: QueueStatus) => s === 'done' || s === 'dedup'

export function QueueProvider({ children }: { children: ReactNode }) {
  const { show: notify } = useToast()
  const { t } = useI18n()
  const nav = useNavigate()
  const itemsRef = useRef<QueueItem[]>([])
  // Une rafale d'échecs (le réseau qui saute au milieu de vingt photos) ne
  // doit pas empiler vingt bandeaux rouges: le premier est détaillé, la suite
  // est résumée en une ligne.
  const burst = useRef<{ n: number; first?: string; timer: number | null }>({
    n: 0,
    timer: null,
  })
  const controllers = useRef<Map<string, AbortController>>(new Map())
  const running = useRef<Set<string>>(new Set())
  const pausedIds = useRef<Set<string>>(new Set())
  // Envois en attente d'une nouvelle tentative: ils restent 'pending' à
  // l'écran (donc sans bandeau rouge) mais l'ordonnanceur les laisse dormir
  // jusqu'à l'échéance ou jusqu'au retour du réseau.
  const waiting = useRef<Set<string>>(new Set())
  const retries = useRef<Map<string, number>>(new Map())
  const timers = useRef<Map<string, number>>(new Map())
  const [, setVersion] = useState(0)
  const rerender = () => setVersion((v) => v + 1)

  // Charger la file persistée au démarrage; relancer ce qui était en cours.
  useEffect(() => {
    // D'abord rendre l'espace des octets qui ne servent plus (envois déjà
    // terminés, lignes disparues): sans ça le stockage du site grossit à
    // chaque envoi et finit par refuser d'écrire.
    pruneBlobs()
      .catch(() => {})
      .then(allItems)
      .then((items) => {
        for (const it of items) {
          if (it.status === 'uploading' || it.status === 'processing') {
            it.status = 'pending' // reprendre proprement
          }
          // Un envoi non terminé dont les octets ont disparu ne peut pas
          // reprendre. On le dit au lieu de le laisser tourner dans le vide.
          if (!it.file && !it.nativeUri && !isFinished(it.status)) {
            it.status = 'error'
            it.error = 'fichier introuvable, a resélectionner'
            putItem(it)
          }
        }
        itemsRef.current = items
        rerender()
        pump()
        // 30/11 (Vesna) : vingt lignes rouges « fichier introuvable » pour des
        // vidéos déjà arrivées, resélectionnées entre-temps. On vérifie dans
        // le cloud avant de lui demander quoi que ce soit.
        void settleFromCloud()
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // N'écrit QUE les métadonnées: les octets sont à part et ne bougent plus.
  //
  // Une écriture refusée (stockage du site plein) ne doit JAMAIS faire échouer
  // l'envoi lui-même: la file vit en mémoire, le disque ne sert qu'à reprendre
  // après fermeture. Avant, la barre de progression qui n'arrivait pas à
  // s'écrire faisait tomber un envoi qui se passait bien.
  const persist = (it: QueueItem) => putItem(it).catch(() => {})

  // Un envoi terminé n'a plus besoin de ses octets: on les rend tout de suite,
  // sans attendre que quelqu'un vide la liste à la main.
  const releaseBytes = (it: QueueItem) => {
    if (!isFinished(it.status)) return
    it.file = undefined
    it.thumbBlob = undefined
    dropBlob(it.id).catch(() => {})
  }

  // Fin d'un fichier (réussi, déjà présent ou en échec) : on le note dans
  // l'historique des tâches et on oublie sa mesure de débit.
  const finishTracking = (item: QueueItem) => {
    if (isFinished(item.status)) settleTwins(item)
    if (item.status === 'done' || item.status === 'dedup' || item.status === 'error') {
      clearMeter(item.id)
      markTaskItem(item.id, {
        status: item.status,
        fileId: item.fileId,
        hash: item.hash,
        error: item.status === 'error' ? item.error : undefined,
      })
    }
  }

  // Le même fichier, même destination, resté en erreur sur une autre ligne
  // (resélectionné depuis la galerie, date différente) : il est arrivé, la
  // vieille ligne rouge n'a plus de raison d'être.
  const markArrived = (it: QueueItem, fileId: string | undefined) => {
    it.status = 'dedup'
    it.error = undefined
    it.fileId = fileId
    it.file = undefined
    retries.current.delete(it.id)
    clearMeter(it.id)
    dropBlob(it.id).catch(() => {})
    markTaskItem(it.id, { status: 'dedup', fileId, error: undefined })
    persist(it)
  }

  const settleTwins = (done: QueueItem) => {
    let changed = false
    for (const it of itemsRef.current) {
      if (it === done || it.status !== 'error') continue
      if (it.name !== done.name || it.size !== done.size || it.scope !== done.scope) continue
      if ((it.sendToUserId ?? '') !== (done.sendToUserId ?? '')) continue
      markArrived(it, done.fileId)
      changed = true
    }
    if (changed) rerender()
  }

  // Envois personnels ou partagés en erreur sans leurs octets : si le même
  // fichier (nom + taille) est déjà dans le cloud, c'est fini, pas d'erreur.
  const settleFromCloud = async () => {
    const lost = itemsRef.current.filter(
      (i) => i.status === 'error' && !i.file && !i.nativeUri && !i.sendToUserId,
    )
    if (!lost.length) return
    try {
      const { data: auth } = await supabase.auth.getSession()
      const me = auth.session?.user.id
      if (!me) return
      const names = [...new Set(lost.map((i) => i.name))]
      let changed = false
      for (let k = 0; k < names.length; k += 100) {
        const { data } = await supabase
          .from('files')
          .select('id,name,size_bytes,scope')
          .eq('owner_id', me)
          .is('deleted_at', null)
          .in('name', names.slice(k, k + 100))
        for (const row of (data ?? []) as { id: string; name: string; size_bytes: number; scope: Scope }[]) {
          for (const it of lost) {
            if (it.status === 'error' && it.name === row.name && it.size === row.size_bytes && it.scope === row.scope) {
              markArrived(it, row.id)
              changed = true
            }
          }
        }
      }
      if (changed) {
        logger.info('upload', 'erreurs déjà arrivées dans le cloud, effacées', { n: lost.filter((i) => i.status === 'dedup').length })
        rerender()
      }
    } catch {
      /* hors ligne : on réessaiera au prochain démarrage */
    }
  }

  // « Erneut » sur une ligne dont l'app a perdu le fichier : réessayer tel
  // quel échouait aussitôt (« abandon, 0 essai »). On ouvre le sélecteur ;
  // tous les fichiers perdus qu'il contient reprennent à leur place.
  const reselect = (item: QueueItem) => {
    const lost = itemsRef.current.filter((i) => i.status === 'error' && !i.file && !i.nativeUri)
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = true
    if (item.kind === 'video') input.accept = 'video/*'
    else if (item.kind === 'photo') input.accept = 'image/*'
    input.onchange = () => {
      const files = Array.from(input.files ?? [])
      if (!files.length) return
      const groups = new Map<string, { opts: AddOptions; files: File[] }>()
      let matched = 0
      for (const f of files) {
        const it = lost.find((i) => i.name === f.name && i.size === f.size)
        if (!it) continue
        matched++
        const g = `${it.scope}|${it.sendToUserId ?? ''}|${it.folderId ?? ''}`
        if (!groups.has(g))
          groups.set(g, {
            opts: { scope: it.scope, folderId: it.folderId, sendToUserId: it.sendToUserId, note: it.note, reuse: new Map() },
            files: [],
          })
        const grp = groups.get(g)!
        grp.files.push(f)
        grp.opts.reuse!.set(`${f.name}|${f.size}`, it.id)
      }
      if (!matched) {
        notify?.(t('tasks.noMatch'), 'error')
        return
      }
      for (const { opts, files: fs } of groups.values()) void add(fs, opts)
    }
    input.click()
  }

  // La barre de progression n'est écrite sur le disque que de temps en
  // temps : la mesure de débit, elle, suit chaque avancée en mémoire.
  const lastPersist = useRef<Map<string, number>>(new Map())
  const makeUpdate = (item: QueueItem) => async (patch: Partial<QueueItem>) => {
    Object.assign(item, patch)
    if (patch.progress !== undefined && item.status === 'uploading') {
      track(item.id, patch.progress * item.size, item.size)
    }
    const onlyProgress = Object.keys(patch).length === 1 && patch.progress !== undefined
    const now = Date.now()
    if (!onlyProgress || now - (lastPersist.current.get(item.id) ?? 0) > 3000) {
      lastPersist.current.set(item.id, now)
      await persist(item)
    }
    releaseBytes(item)
    finishTracking(item)
    rerender()
  }

  const setStatus = (item: QueueItem, status: QueueStatus, error?: string) => {
    item.status = status
    if (error !== undefined) item.error = error
    finishTracking(item)
    persist(item)
    releaseBytes(item)
    rerender()
  }

  // Un seul bandeau par rafale, une fois la rafale finie, avec un accès
  // direct au journal. Avant : un bandeau par fichier, puis un résumé, puis
  // ceux des erreurs globales, le tout empilé pendant un lot de photos.
  const reportError = (name: string, msg: string) => {
    const key = uploadErrorKey(msg)
    const b = burst.current
    b.n += 1
    b.first = b.first ?? `${name} · ${key ? t(key) : msg}`
    if (b.timer) clearTimeout(b.timer)
    b.timer = window.setTimeout(() => {
      const text = b.n > 1 ? `${b.n} ${t('upload.errMany')}` : b.first!
      notify?.(text, 'error', 8000, { label: t('logs.open'), run: () => nav('/logs') })
      b.n = 0
      b.first = undefined
      b.timer = null
    }, 2500)
  }

  const start = async (item: QueueItem) => {
    running.current.add(item.id)
    const controller = new AbortController()
    controllers.current.set(item.id, controller)
    logger.debug('upload', 'en file commune', { file: item.name })
    try {
      // File commune aux envois et aux enregistrements: chacun son tour,
      // dans l'ordre où il a été demandé.
      await runExclusive(
        () => processItem(item, makeUpdate(item), controller.signal),
        `envoi ${item.name}`,
      )
    } catch (e) {
      if (controller.signal.aborted) {
        // Abort volontaire: pause si demandée, sinon l'item a été retiré.
        if (pausedIds.current.has(item.id)) setStatus(item, 'paused')
      } else {
        const msg = errorText(e)
        const n = retries.current.get(item.id) ?? 0
        const kind = uploadErrorKey(msg)
        // Session d'envoi en plusieurs parts expirée côté stockage (R2 les
        // oublie après quelques jours) : la reprise échouerait à l'infini.
        // On repart d'une session neuve, sans compter de tentative.
        const staleMultipart =
          !!item.uploadId && /nosuchupload|http 404/i.test(msg)
        if (staleMultipart) {
          logger.warn('upload', 'session d\'envoi expirée, on repart de zéro', { file: item.name })
          item.uploadId = undefined
          item.parts = []
          item.partSize = undefined
          item.status = 'pending'
          item.error = undefined
          persist(item)
          rerender()
          return
        }
        // Pas de réseau du tout : on attend son retour sans user les essais
        // et sans afficher d'erreur. L'envoi reprend tout seul.
        if (kind === 'upload.errNet' && !navigator.onLine) {
          clearMeter(item.id)
          waiting.current.add(item.id)
          item.status = 'pending'
          item.error = undefined
          persist(item)
          rerender()
          const timer = window.setTimeout(() => {
            timers.current.delete(item.id)
            waiting.current.delete(item.id)
            pump()
          }, OFFLINE_WAIT)
          timers.current.set(item.id, timer)
          return
        }
        // Perte de réseau: on retentera. Session expirée: on la renouvelle et
        // on retente, deux fois au plus. Manque de place ou fichier disparu
        // ne se règlent pas en réessayant, donc on s'arrête.
        const retryable =
          (kind === 'upload.errNet' && n < RETRY_MAX) ||
          (kind === 'upload.errAuth' && n < AUTH_RETRY_MAX)
        if (retryable) {
          logger.warn('upload', `nouvelle tentative ${n + 1} dans ${Math.round(retryDelay(n) / 1000)} s`, {
            file: item.name,
            cause: msg,
          })
          if (kind === 'upload.errAuth') {
            await supabase.auth.refreshSession().catch(() => {})
          }
          retries.current.set(item.id, n + 1)
          waiting.current.add(item.id)
          item.status = 'pending'
          item.error = undefined
          persist(item)
          rerender()
          const timer = window.setTimeout(() => {
            timers.current.delete(item.id)
            waiting.current.delete(item.id)
            pump()
          }, retryDelay(n))
          timers.current.set(item.id, timer)
        } else {
          if (item.nativeUri) item.file = undefined
          logger.error('upload', 'abandon', {
            file: item.name,
            size: item.size,
            cause: msg,
            essais: n,
            remote: true,
          })
          setStatus(item, 'error', msg)
          // Une erreur d'envoi restait invisible tant qu'on ne regardait pas
          // la file: on la remonte à l'écran, quel que soit l'onglet affiché.
          reportError(item.name, msg)
        }
      }
    } finally {
      running.current.delete(item.id)
      controllers.current.delete(item.id)
      pump()
    }
  }

  // Ordonnanceur: démarre des items 'pending' dans la limite de CONCURRENCY.
  const pump = () => {
    for (const item of itemsRef.current) {
      if (running.current.size >= CONCURRENCY) break
      if (
        item.status === 'pending' &&
        !running.current.has(item.id) &&
        !pausedIds.current.has(item.id) &&
        !waiting.current.has(item.id)
      ) {
        start(item)
      }
    }
  }

  const add: QueueContextValue['add'] = async (files, opts) => {
    const created: QueueItem[] = []
    // Le sélecteur Android peut revenir sans rien (photo seulement dans le
    // cloud de la galerie): sans ce message, rien ne bougeait et l'écran
    // continuait d'afficher le résumé vert des envois précédents.
    if (files.length === 0) {
      notify?.(t('upload.emptyPick'), 'error')
      return
    }
    // Un identifiant par sélection: c'est ce qui permet à la boîte de
    // réception de présenter « 20 fichiers » en un seul envoi plutôt qu'en
    // vingt cartes à traiter une par une.
    const batchId = opts.sendToUserId ? uuid() : undefined
    // Anti-doublon : le même fichier (nom + taille + date) déjà dans la file
    // vers la même destination n'est pas ajouté une seconde fois. S'il y est
    // en erreur ou sans ses octets (app fermée pendant un gros envoi), on lui
    // rend le fichier : il reprend là où il s'était arrêté, sans tout renvoyer.
    const keyOf = (name: string, size: number, lm: number | undefined) =>
      `${name}|${size}|${lm ?? ''}|${opts.scope}|${opts.sendToUserId ?? ''}`
    const known = new Map<string, QueueItem>()
    for (const it of itemsRef.current) {
      if (it.scope !== opts.scope || (it.sendToUserId ?? '') !== (opts.sendToUserId ?? '')) continue
      known.set(keyOf(it.name, it.size, it.lastModified), it)
    }
    let skipped = 0
    const revived: QueueItem[] = []
    const seen = new Set<string>() // doublons à l'intérieur d'une même sélection
    for (const file of Array.from(files)) {
      const k = keyOf(file.name, file.size, file.lastModified)
      // Dans une même sélection : nom + taille suffisent. Un fichier partagé
      // n'a pas de date, chaque copie recevait « maintenant » et passait le
      // filtre (la même vidéo apparaissait deux fois, puis « Déjà sauvegardé »).
      const inBatch = `${file.name}|${file.size}`
      if (seen.has(inBatch)) {
        skipped++
        continue
      }
      seen.add(inBatch)
      const reusedId = opts.reuse?.get(`${file.name}|${file.size}`)
      // Resélectionné depuis la galerie, le même fichier peut revenir avec une
      // autre date : la ligne désignée reprend quand même, au lieu d'être
      // ignorée en silence et de rester rouge.
      const prev = known.get(k) ?? (reusedId ? itemsRef.current.find((i) => i.id === reusedId) : undefined)
      if (prev && !isFinished(prev.status)) {
        if (prev.status === 'error' || !prev.file) {
          prev.file = file
          prev.status = 'pending'
          prev.error = undefined
          retries.current.delete(prev.id)
          markTaskItem(prev.id, { status: 'pending', error: undefined })
          revived.push(prev)
        } else {
          skipped++
        }
        continue
      }
      // Déjà envoyé (fini dans la file) : on le remet, la vérification
      // d'empreinte le confirmera sans renvoyer un seul octet.
      const mime = resolveMime(file)
      // Zéro octet: le téléphone a donné un nom sans contenu. Inutile de
      // l'envoyer, on le dit tout de suite au lieu de créer un fichier vide.
      const empty = file.size === 0
      if (reusedId && itemsRef.current.some((i) => i.id === reusedId)) continue
      created.push({
        id: reusedId ?? uuid(),
        file,
        name: file.name,
        size: file.size,
        lastModified: file.lastModified,
        mime,
        kind: detectKind(mime),
        scope: opts.scope,
        folderId: opts.folderId ?? null,
        status: empty ? 'error' : 'pending',
        error: empty ? 'fichier vide' : undefined,
        progress: 0,
        sendToUserId: opts.sendToUserId,
        note: opts.note,
        batchId,
        createdAt: Date.now(),
      })
    }
    if (skipped) notify?.(`${skipped} ${t('upload.alreadyQueued')}`, 'info')
    for (const it of revived) {
      persist(it)
      try {
        if (it.file && (await roomForBlob(it.file.size))) await putBlob(it.id, it.file)
      } catch {
        /* reprise possible tant que l'app reste ouverte */
      }
    }
    if (!created.length) {
      rerender()
      pump()
      return
    }
    const reusedIds = new Set(opts.reuse ? [...opts.reuse.values()] : [])
    for (const c of created) {
      if (reusedIds.has(c.id)) markTaskItem(c.id, { status: 'pending', error: undefined })
    }
    const fresh = created.filter((c) => !reusedIds.has(c.id))
    if (fresh.length) void createTask(
      'upload',
      fresh.map((c) => ({
        qid: c.id,
        name: c.name,
        size: c.size,
        kind: c.kind,
        status: c.status === 'error' ? 'error' : 'pending',
        error: c.error,
      })),
      opts.sendToUserId ? 'send' : opts.scope,
      { folderId: opts.folderId ?? null, note: opts.note, cleanAfter: opts.cleanAfter },
    )
    itemsRef.current.push(...created)
    // Une seule transaction: ajouter un dossier de milliers de fichiers doit
    // rester instantané. Les lignes sont légères, les octets suivent à part.
    await putItems(created)
    rerender()
    pump()
    // Les octets, une fois chacun, uniquement pour pouvoir reprendre après
    // fermeture de l'app. Si le stockage refuse (téléphone plein), l'envoi
    // part quand même: il ne sera simplement pas reprenable. Jamais de blocage.
    for (const it of created) {
      if (!it.file || isFinished(it.status) || it.status === 'error') continue
      if (!(await roomForBlob(it.file.size))) continue
      try {
        await putBlob(it.id, it.file)
        // Un petit fichier peut être arrivé avant qu'on ait fini de l'écrire:
        // dans ce cas ses octets ne servent déjà plus à rien.
        if (isFinished(it.status)) await dropBlob(it.id)
      } catch {
        /* pas de reprise possible pour celui-là, l'envoi continue */
      }
    }
  }

  const pause = (id: string) => {
    pausedIds.current.add(id)
    const c = controllers.current.get(id)
    if (c) c.abort()
    else {
      const it = itemsRef.current.find((i) => i.id === id)
      if (it) setStatus(it, 'paused')
    }
  }

  const resume = (id: string) => {
    pausedIds.current.delete(id)
    clearWait(id)
    const it = itemsRef.current.find((i) => i.id === id)
    if (it) {
      it.status = 'pending'
      persist(it)
      rerender()
      pump()
    }
  }

  const clearWait = (id: string) => {
    const timer = timers.current.get(id)
    if (timer) clearTimeout(timer)
    timers.current.delete(id)
    waiting.current.delete(id)
  }

  const retry = (id: string) => {
    const it = itemsRef.current.find((i) => i.id === id)
    if (it && it.status === 'error' && !it.file && !it.nativeUri) {
      reselect(it)
      return
    }
    // Demande explicite: on repart de zéro, sans traîner le compteur de
    // tentatives automatiques.
    retries.current.delete(id)
    clearWait(id)
    markTaskItem(id, { status: 'pending', error: undefined })
    if (it) {
      it.status = 'pending'
      it.error = undefined
      persist(it)
      rerender()
      pump()
    }
  }

  const remove = (id: string) => {
    const it = itemsRef.current.find((i) => i.id === id)
    clearWait(id)
    retries.current.delete(id)
    const c = controllers.current.get(id)
    if (c) c.abort()
    // Best-effort: annuler un multipart entamé côté R2.
    if (it?.uploadId && it.r2_key) {
      invokeFunction('sign-upload', {
        action: 'multipart-abort',
        r2_key: it.r2_key,
        uploadId: it.uploadId,
      }).catch(() => {})
    }
    if (it && !isFinished(it.status)) markTaskItem(id, { status: 'removed' })
    clearMeter(id)
    itemsRef.current = itemsRef.current.filter((i) => i.id !== id)
    deleteItem(id)
    rerender()
  }

  const retryMany = (ids: string[]): string[] => {
    const missing: string[] = []
    for (const id of ids) {
      const it = itemsRef.current.find((i) => i.id === id)
      if (!it || (!it.file && !it.nativeUri)) {
        missing.push(id)
        continue
      }
      if (it.status === 'error' || it.status === 'paused') {
        pausedIds.current.delete(id)
        retry(id)
      }
    }
    return missing
  }

  // Galerie intégrée : pas d'octets à l'ajout, seulement l'adresse du fichier
  // dans la galerie. Même anti-doublon, même tâche, même destination.
  const addPhone: QueueContextValue['addPhone'] = async (sources, opts) => {
    if (!sources.length) return
    const batchId = opts.sendToUserId ? uuid() : undefined
    const inQueue = new Set(
      itemsRef.current
        .filter((i) => !isFinished(i.status) && i.scope === opts.scope && (i.sendToUserId ?? '') === (opts.sendToUserId ?? ''))
        .map((i) => i.nativeUri ?? `${i.name}|${i.size}|${i.lastModified ?? ''}`),
    )
    const created: QueueItem[] = []
    let skipped = 0
    for (const s of sources) {
      if (inQueue.has(s.uri) || inQueue.has(`${s.name}|${s.size}|${s.modified}`)) {
        skipped++
        continue
      }
      inQueue.add(s.uri)
      const mime = s.mime || 'application/octet-stream'
      created.push({
        id: uuid(),
        nativeUri: s.uri,
        name: s.name,
        size: s.size,
        lastModified: s.modified,
        mime,
        kind: detectKind(mime),
        scope: opts.scope,
        folderId: opts.folderId ?? null,
        status: 'pending',
        progress: 0,
        sendToUserId: opts.sendToUserId,
        note: opts.note,
        batchId,
        createdAt: Date.now(),
      })
    }
    if (skipped) notify?.(`${skipped} ${t('upload.alreadyQueued')}`, 'info')
    if (!created.length) return
    void createTask(
      'upload',
      created.map((c) => ({ qid: c.id, name: c.name, size: c.size, kind: c.kind, status: 'pending' as const })),
      opts.sendToUserId ? 'send' : opts.scope,
      { folderId: opts.folderId ?? null, note: opts.note, cleanAfter: opts.cleanAfter },
    )
    itemsRef.current.push(...created)
    await putItems(created)
    rerender()
    pump()
  }

  const clearFinished = () => {
    const finished = itemsRef.current.filter((i) => isFinished(i.status))
    finished.forEach((i) => deleteItem(i.id))
    itemsRef.current = itemsRef.current.filter((i) => !isFinished(i.status))
    rerender()
  }

  const activeCount = itemsRef.current.filter(
    (i) => !isFinished(i.status) && i.status !== 'error',
  ).length

  // Sur Android, l'écran qui s'éteint suspend la WebView: l'envoi s'arrête et
  // ne reprend qu'au réveil. Sur un gros fichier en 4G, ça donne l'impression
  // que l'app traîne alors qu'elle est simplement gelée. On garde donc
  // l'écran allumé tant qu'il reste quelque chose à envoyer, et pas une
  // seconde de plus (la veille se rétablit dès la file vide).
  useEffect(() => {
    type Sentinel = { release: () => Promise<void> }
    const wl = (
      navigator as unknown as {
        wakeLock?: { request: (t: 'screen') => Promise<Sentinel> }
      }
    ).wakeLock
    if (!wl || activeCount === 0) return

    let lock: Sentinel | null = null
    let cancelled = false
    const acquire = async () => {
      try {
        const s = await wl.request('screen')
        if (cancelled) await s.release()
        else lock = s
      } catch {
        /* refus possible si l'onglet n'est pas au premier plan */
      }
    }
    acquire()
    // Le verrou saute dès que la page passe en arrière-plan: on le reprend.
    const onVisible = () => {
      if (!document.hidden && !lock) acquire()
    }
    document.addEventListener('visibilitychange', onVisible)

    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', onVisible)
      lock?.release().catch(() => {})
    }
  }, [activeCount])

  // Reprise automatique. Sur telephone l'app passe son temps en arriere-plan:
  // la WebView est gelee, les requetes en vol meurent, et au retour rien ne
  // repartait tant qu'on ne touchait pas un bouton. Le retour du reseau ou du
  // premier plan est un bien meilleur signal qu'un minuteur: on annule les
  // attentes en cours et on relance tout de suite.
  useEffect(() => {
    const wake = () => {
      for (const timer of timers.current.values()) clearTimeout(timer)
      timers.current.clear()
      waiting.current.clear()
      pump()
    }
    const onVisible = () => {
      if (!document.hidden) wake()
    }
    window.addEventListener('online', wake)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('online', wake)
      document.removeEventListener('visibilitychange', onVisible)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Fermer l'onglet au milieu d'un envoi ne perd rien (la file est persistee)
  // mais interrompt le transfert en cours: sur ordinateur on previent.
  useEffect(() => {
    if (activeCount === 0) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [activeCount])

  // Aucun minuteur ne doit survivre au demontage.
  useEffect(() => {
    const pending = timers.current
    return () => {
      for (const timer of pending.values()) clearTimeout(timer)
      pending.clear()
    }
  }, [])

  return (
    <QueueContext.Provider
      value={{
        items: itemsRef.current,
        add,
        pause,
        resume,
        retry,
        remove,
        clearFinished,
        activeCount,
        retryMany,
        addPhone,
      }}
    >
      {children}
    </QueueContext.Provider>
  )
}

// eslint-disable-next-line react-refresh/only-export-components
export function useQueue() {
  return useContext(QueueContext)
}
