import { supabase, invokeFunction } from './supabase'
import { type QueueItem } from './db'
import { fileHash } from './hash'
import { extractMeta } from './media'
import { makeThumbnail } from './thumbnail'
import { logger, errInfo } from './log'
import { recipientHas } from './dupes'
import { loadPhoneFile, phoneThumbBlob } from './gallery'

const MULTIPART_THRESHOLD = 100 * 1024 * 1024 // 100 Mo
const MIN_PART_SIZE = 16 * 1024 * 1024 // 16 Mo
const MAX_PARTS = 10_000 // plafond S3/R2
const PART_CONCURRENCY = 4 // parts envoyées en parallèle (saturer la ligne)
const SIGN_BATCH = 32 // parts signées par appel à l'Edge Function
const MAX_ATTEMPTS = 4 // par part: coupure réseau ou URL expirée
const PROGRESS_MS = 300 // throttle de la barre (chaque maj écrit en IndexedDB)
// Une connexion mobile peut « pendre » : ni octet envoyé, ni erreur, jamais.
// Sans garde, l'envoi restait figé pour toujours et, la file étant unique,
// bloquait tous les envois ET enregistrements suivants. Passé ce délai sans
// le moindre progrès, on coupe et on retente (classé comme coupure réseau).
const STALL_MS = 60_000

// R2 plafonne à 10 000 parts: sur un très gros fichier on agrandit la part
// au lieu d'échouer. 16 Mo couvre 160 Go, 32 Mo 320 Go, etc.
function pickPartSize(size: number): number {
  let part = MIN_PART_SIZE
  while (Math.ceil(size / part) > MAX_PARTS) part *= 2
  return part
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// Deux fichiers envoient leurs octets en même temps (choix de Diego, 03/12) ;
// le troisième de la file prépare pendant ce temps (empreinte, miniature,
// vérification des doublons) et attend ici, prêt à partir dès qu'une place
// se libère.
const SEND_SLOTS = 2
let sending = 0
const sendWaiters: (() => void)[] = []
async function acquireSend(signal: AbortSignal): Promise<void> {
  if (sending < SEND_SLOTS) {
    sending++
    return
  }
  await new Promise<void>((resolve, reject) => {
    const go = () => {
      signal.removeEventListener('abort', stop)
      resolve()
    }
    const stop = () => {
      const i = sendWaiters.indexOf(go)
      if (i >= 0) sendWaiters.splice(i, 1)
      reject(new DOMException('aborted', 'AbortError'))
    }
    if (signal.aborted) return stop()
    signal.addEventListener('abort', stop, { once: true })
    sendWaiters.push(go)
  })
}
function releaseSend() {
  const w = sendWaiters.shift()
  if (w) w()
  else sending--
}

// Plafond de parts en vol pour TOUS les fichiers ensemble : avec trois envois
// simultanés, trois vidéos à 4 parts ouvriraient 12 connexions de 16 Mo (trop
// de mémoire et de coupures sur un téléphone). 6 suffit à remplir la ligne.
const GLOBAL_PARTS = 6
let partsInFlight = 0
const partWaiters: (() => void)[] = []
async function acquirePart(): Promise<void> {
  if (partsInFlight < GLOBAL_PARTS) {
    partsInFlight++
    return
  }
  await new Promise<void>((r) => partWaiters.push(r))
}
function releasePart() {
  const w = partWaiters.shift()
  if (w) w()
  else partsInFlight--
}

type Update = (patch: Partial<QueueItem>) => Promise<void>

// PUT avec progression et abort (fetch ne donne pas la progression d'upload).
function putWithProgress(
  url: string,
  body: Blob,
  contentType: string,
  onProgress: (loaded: number) => void,
  signal: AbortSignal,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    let stalled = false
    let watchdog = 0
    const arm = () => {
      clearTimeout(watchdog)
      watchdog = window.setTimeout(() => {
        stalled = true
        xhr.abort()
      }, STALL_MS)
    }
    xhr.open('PUT', url)
    xhr.setRequestHeader('Content-Type', contentType)
    xhr.upload.onprogress = (e) => {
      arm()
      onProgress(e.loaded)
    }
    // Tout est parti : on attend la réponse du stockage, toujours sous garde.
    xhr.upload.onload = arm
    xhr.onloadend = () => clearTimeout(watchdog)
    arm()
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        // ETag nécessaire pour finaliser un multipart (exposé via CORS R2).
        resolve((xhr.getResponseHeader('ETag') ?? '').replace(/"/g, ''))
      } else {
        const body = (xhr.responseText || '').slice(0, 200)
        reject(new Error(`HTTP ${xhr.status} ${xhr.statusText} ${body}`.trim()))
      }
    }
    xhr.onerror = () => reject(new Error('erreur réseau (envoi vers le stockage)'))
    xhr.onabort = () =>
      reject(
        stalled
          ? new Error(`timeout réseau: aucun progrès depuis ${STALL_MS / 1000} s`)
          : new DOMException('aborted', 'AbortError'),
      )
    signal.addEventListener('abort', () => xhr.abort(), { once: true })
    xhr.send(body)
  })
}

interface SignPut {
  r2_key: string
  thumb_key: string | null
  uploadUrl: string
  thumbUploadUrl: string | null
}
interface SignMultipart {
  r2_key: string
  thumb_key: string | null
  uploadId: string
  thumbUploadUrl: string | null
}

/**
 * Traite un élément de la file: prépare (hash/meta/thumb), déduplique,
 * upload (simple ou multipart avec reprise), insère la ligne files,
 * et déclenche un transfert si demandé. Idempotent sur reprise.
 */
export async function processItem(
  item: QueueItem,
  update: Update,
  signal: AbortSignal,
): Promise<void> {
  // getSession lit la session locale (et la rafraîchit si besoin) ; getUser
  // faisait un aller-retour au serveur d'auth avant CHAQUE fichier.
  const { data: auth } = await supabase.auth.getSession()
  const userId = auth.session?.user.id
  if (!userId) throw new Error('non authentifié')
  const tag = { file: item.name, size: item.size, id: item.id.slice(0, 8) }

  // Les octets vivent à part (voir db.ts). Une reprise dont le stockage a été
  // vidé par le système arrive ici sans fichier: on le dit clairement au lieu
  // de planter sur un accès à undefined.
  // Photo de la galerie du téléphone : lue maintenant, pas avant.
  if (!item.file && item.nativeUri) item.file = await loadPhoneFile(item.nativeUri)
  const file = item.file
  if (!file) throw new Error('fichier introuvable, a resélectionner')

  // 1) Préparation (une seule fois; ignorée si on reprend un upload en cours).
  if (!item.hash) {
    await update({ status: 'processing', progress: 0 })
    const t0 = performance.now()
    const meta = await extractMeta(file)
    const t1 = performance.now()
    const hash = await fileHash(file)
    const t2 = performance.now()
    // Miniature : Android la fabrique sans décoder la photo en grand pour
    // les fichiers de la galerie ; sinon le navigateur s'en charge.
    const thumbBlob =
      (item.nativeUri ? await phoneThumbBlob(item.nativeUri) : null) ??
      (await makeThumbnail(file, meta.kind))
    const t3 = performance.now()
    logger.info('upload', 'préparation terminée', {
      ...tag,
      kind: meta.kind,
      metaMs: Math.round(t1 - t0),
      hashMs: Math.round(t2 - t1),
      thumbMs: Math.round(t3 - t2),
      thumb: !!thumbBlob,
    })
    item.thumbBlob = thumbBlob ?? undefined
    await update({
      hash,
      kind: meta.kind,
      mime: meta.mime,
      width: meta.width,
      height: meta.height,
      duration: meta.duration,
      takenAt: meta.takenAt,
      hasThumb: !!thumbBlob,
    })

    // 2) Dédup: si ce hash existe déjà chez moi (actif), on n'upload pas.
    const { data: dup, error: dupErr } = await supabase
      .from('files')
      .select('id, scope')
      .eq('owner_id', userId)
      .eq('content_hash', hash)
      .is('deleted_at', null)
      .order('created_at')
    if (dupErr) throw dupErr
    if (dup && dup.length > 0) {
      // Déjà chez moi: aucun ré-upload. Mais « déjà sauvegardé » doit vouloir
      // dire « tu le trouveras là où tu l'as envoyé ». Une photo présente
      // seulement dans le Commun et renvoyée vers Mes fichiers n'apparaissait
      // nulle part dans la galerie: on y crée une référence vers le même
      // objet (aucun octet renvoyé, aucun espace en plus).
      let fileId = dup.find((d) => d.scope === item.scope)?.id
      if (!fileId) {
        const { data: copied, error: copyErr } = await supabase.rpc('copy_file', {
          p_file_id: dup[0].id,
          p_target_scope: item.scope,
          p_folder_id: item.folderId,
        })
        if (copyErr) throw copyErr
        fileId = copied as string
      }
      // Si c'était un envoi, on transfère la ligne existante plutôt que de
      // renvoyer les octets.
      if (item.sendToUserId) {
        await offerTransfer(fileId, userId, item)
      }
      logger.info('upload', 'déjà dans le cloud, rien à envoyer', { ...tag, remote: true })
      await update({ status: 'dedup', progress: 1, fileId })
      return
    }
  }

  const useMultipart = item.size > MULTIPART_THRESHOLD

  // Préparé : on attend une des deux places d'envoi (« En attente » à l'écran).
  if (sending >= SEND_SLOTS) await update({ status: 'pending' })
  await acquireSend(signal)
  const tUp = performance.now()
  try {
    logger.info('upload', useMultipart ? 'envoi en plusieurs parts' : 'envoi', tag)
    if (!useMultipart) {
      await uploadSimple(item, file, update, signal)
    } else {
      await uploadMultipart(item, file, update, signal)
    }
  } finally {
    releaseSend()
  }
  const upMs = Math.round(performance.now() - tUp)
  logger.info('upload', 'octets envoyés', {
    ...tag,
    ms: upMs,
    debit: `${(item.size / 1e6 / Math.max(0.001, upMs / 1000)).toFixed(2)} Mo/s`,
  })

  // 3) Insertion de la ligne files (référence l'objet original).
  //
  // Idempotent par la clé R2, qui découle de item.id et ne change donc pas
  // d'une tentative à l'autre. Sans cette garde, un envoi qui réussit mais
  // dont la réponse est perdue (réseau coupé juste après) était rejoué depuis
  // ici: deuxième ligne files, deuxième transfert, et le destinataire
  // recevait tout en double.
  const { data: already } = await supabase
    .from('files')
    .select('id')
    .eq('owner_id', userId)
    .eq('r2_key', item.r2_key!)
    .is('deleted_at', null)
    .limit(1)
  if (already && already.length > 0) {
    if (item.sendToUserId) await offerTransfer(already[0].id, userId, item)
    await update({ status: 'done', progress: 1, fileId: already[0].id })
    return
  }

  const { data: inserted, error } = await supabase
    .from('files')
    .insert({
      owner_id: userId,
      folder_id: item.folderId,
      scope: item.scope,
      name: item.name,
      mime_type: item.mime,
      kind: item.kind,
      size_bytes: item.size,
      r2_key: item.r2_key!,
      thumb_key: item.thumb_key ?? null,
      width: item.width ?? null,
      height: item.height ?? null,
      duration_seconds: item.duration ?? null,
      content_hash: item.hash!,
      taken_at: item.takenAt ?? null,
    })
    .select('id')
    .single()
  if (error) throw error

  // 4) Envoi direct (upload + transfert en une action).
  if (item.sendToUserId && inserted) {
    await offerTransfer(inserted.id, userId, item)
  }

  logger.info('upload', 'terminé', { ...tag, remote: true })
  await update({ status: 'done', progress: 1, fileId: inserted?.id })
}

/**
 * Propose un fichier à l'autre personne, une seule fois.
 *
 * Un index unique (migration 20260824000012) interdit deux propositions en
 * attente du même fichier vers la même personne. Une seconde tentative n'est
 * donc pas une erreur à remonter: c'est la preuve que la proposition existe
 * déjà, et l'envoi doit continuer normalement.
 */
async function offerTransfer(fileId: string, userId: string, item: QueueItem) {
  // Le destinataire a déjà ce contenu : rien à proposer, on le note sur la
  // ligne (« déjà chez Vesna ») au lieu de lui envoyer un doublon.
  if (item.sendToUserId && item.hash) {
    const has = await recipientHas(item.sendToUserId, [item.hash])
    if (has.has(item.hash)) {
      item.atRecipient = true
      return
    }
  }
  const { error } = await supabase.from('transfers').insert({
    file_id: fileId,
    from_user: userId,
    to_user: item.sendToUserId,
    note: item.note ?? null,
    batch_id: item.batchId ?? null,
  })
  // 23505 = violation d'unicité: la proposition est déjà là.
  if (error && error.code !== '23505') throw error
}

async function uploadThumb(
  thumbUploadUrl: string | null,
  item: QueueItem,
  file: File,
  signal: AbortSignal,
) {
  if (!thumbUploadUrl) return
  // La miniature n'est plus rangée sur le disque avec la ligne de file: sur
  // une reprise elle n'existe plus en mémoire. On la refabrique, sinon le
  // fichier arriverait dans la galerie sans aperçu.
  if (!item.thumbBlob) {
    item.thumbBlob = (await makeThumbnail(file, item.kind).catch(() => null)) ?? undefined
  }
  if (!item.thumbBlob) return
  await putWithProgress(
    thumbUploadUrl,
    item.thumbBlob,
    'image/webp',
    () => {},
    signal,
  ).catch((e) => {
    /* miniature best-effort: si elle échoue, on affichera un placeholder */
    logger.warn('upload', 'miniature non envoyée', { file: item.name, err: errInfo(e) })
  })
}

async function uploadSimple(
  item: QueueItem,
  file: File,
  update: Update,
  signal: AbortSignal,
) {
  // La clé dépend de item.id: re-signer redonne la MÊME clé, donc réessayer
  // est sans effet de bord (pas d'objet orphelin).
  for (let attempt = 1; ; attempt++) {
    const sign = await invokeFunction<SignPut>('sign-upload', {
      action: 'put',
      name: item.name,
      mime: item.mime,
      uuid: item.id,
      withThumb: item.hasThumb,
    })
    await update({ status: 'uploading', r2_key: sign.r2_key, thumb_key: sign.thumb_key })
    if (attempt === 1) await uploadThumb(sign.thumbUploadUrl, item, file, signal)

    let last = 0
    try {
      await putWithProgress(
        sign.uploadUrl,
        file,
        item.mime,
        (loaded) => {
          const now = performance.now()
          if (now - last < PROGRESS_MS) return
          last = now
          void update({ progress: loaded / item.size }).catch(() => {})
        },
        signal,
      )
      return
    } catch (e) {
      if (signal.aborted) throw e
      logger.warn('upload', `tentative ${attempt}/${MAX_ATTEMPTS} échouée`, {
        file: item.name,
        err: errInfo(e),
      })
      if (attempt >= MAX_ATTEMPTS) throw e
      await sleep(1000 * attempt)
    }
  }
}

async function uploadMultipart(
  item: QueueItem,
  file: File,
  update: Update,
  signal: AbortSignal,
) {
  // Créer la session si nouvelle, sinon reprendre l'existante.
  if (!item.uploadId) {
    const chosen = pickPartSize(item.size)
    const sign = await invokeFunction<SignMultipart>('sign-upload', {
      action: 'multipart-create',
      name: item.name,
      mime: item.mime,
      uuid: item.id,
      withThumb: item.hasThumb,
    })
    item.uploadId = sign.uploadId
    item.r2_key = sign.r2_key
    item.thumb_key = sign.thumb_key
    item.partSize = chosen
    item.parts = []
    await update({
      status: 'uploading',
      uploadId: sign.uploadId,
      r2_key: sign.r2_key,
      thumb_key: sign.thumb_key,
      partSize: chosen,
      parts: [],
    })
    await uploadThumb(sign.thumbUploadUrl, item, file, signal)
  } else {
    await update({ status: 'uploading' })
  }

  const partSize = item.partSize ?? MIN_PART_SIZE
  const totalParts = Math.ceil(item.size / partSize)
  // La dernière part est plus courte: la compter exactement, sinon la barre
  // de progression dépasse 100% sur les gros fichiers.
  const sizeOf = (n: number) =>
    n === totalParts ? item.size - (totalParts - 1) * partSize : partSize

  const done = new Map((item.parts ?? []).map((p) => [p.PartNumber, p]))
  const remaining: number[] = []
  for (let n = 1; n <= totalParts; n++) if (!done.has(n)) remaining.push(n)

  let completedBytes = 0
  for (const n of done.keys()) completedBytes += sizeOf(n)

  // Progression = parts terminées + avancement des parts en vol.
  const inflight = new Map<number, number>()
  let lastEmit = 0
  const emit = (force = false) => {
    const now = performance.now()
    if (!force && now - lastEmit < PROGRESS_MS) return
    lastEmit = now
    let sent = completedBytes
    for (const v of inflight.values()) sent += v
    void update({ progress: Math.min(1, sent / item.size) }).catch(() => {})
  }

  // Signature paresseuse par lots. Plusieurs workers tirent ici en même temps,
  // d'où la sérialisation: sans elle on signerait le même lot en double.
  const urls = new Map<number, string>()
  let cursor = 0
  let lock: Promise<unknown> = Promise.resolve()

  const signFrom = async (i: number) => {
    const batch = remaining.slice(i, i + SIGN_BATCH).filter((n) => !urls.has(n))
    if (!batch.length) return
    const res = await invokeFunction<{
      urls: { partNumber: number; url: string }[]
    }>('sign-upload', {
      action: 'multipart-sign',
      r2_key: item.r2_key,
      uploadId: item.uploadId,
      partNumbers: batch,
    })
    for (const u of res.urls) urls.set(u.partNumber, u.url)
  }

  const take = (): Promise<number | null> => {
    const run = lock.then(async () => {
      if (cursor >= remaining.length) return null
      const i = cursor++
      const n = remaining[i]
      if (!urls.has(n)) await signFrom(i)
      return n
    })
    lock = run.catch(() => {})
    return run
  }

  // Une URL présignée expire; sur un upload très long il faut la renouveler.
  const resign = async (n: number) => {
    const res = await invokeFunction<{
      urls: { partNumber: number; url: string }[]
    }>('sign-upload', {
      action: 'multipart-sign',
      r2_key: item.r2_key,
      uploadId: item.uploadId,
      partNumbers: [n],
    })
    const url = res.urls[0]?.url
    if (url) urls.set(n, url)
  }

  let fatal: unknown = null

  const worker = async () => {
    for (;;) {
      if (fatal) return
      if (signal.aborted) throw new DOMException('aborted', 'AbortError')
      const n = await take()
      if (n === null) return

      const start = (n - 1) * partSize
      const blob = file.slice(start, start + sizeOf(n))

      for (let attempt = 1; ; attempt++) {
        inflight.set(n, 0)
        try {
          await acquirePart()
          let etag: string
          try {
            if (signal.aborted) throw new DOMException('aborted', 'AbortError')
            etag = await putWithProgress(
              urls.get(n)!,
              blob,
              'application/octet-stream',
              (loaded) => {
                inflight.set(n, loaded)
                emit()
              },
              signal,
            )
          } finally {
            releasePart()
          }
          inflight.delete(n)
          completedBytes += sizeOf(n)
          done.set(n, { PartNumber: n, ETag: etag })
          item.parts = [...done.values()]
          // Persister après CHAQUE part => reprise fine après coupure réseau.
          await update({ parts: item.parts })
          emit(true)
          break
        } catch (e) {
          inflight.delete(n)
          if (!signal.aborted) {
            logger.warn('upload', `part ${n}/${totalParts} tentative ${attempt} échouée`, {
              file: item.name,
              err: errInfo(e),
            })
          }
          if (signal.aborted || attempt >= MAX_ATTEMPTS) {
            fatal = e
            throw e
          }
          await sleep(500 * attempt)
          await resign(n).catch(() => {})
        }
      }
    }
  }

  const workers = Math.max(1, Math.min(PART_CONCURRENCY, remaining.length))
  await Promise.all(Array.from({ length: workers }, worker))

  await invokeFunction('sign-upload', {
    action: 'multipart-complete',
    r2_key: item.r2_key,
    uploadId: item.uploadId,
    parts: [...done.values()],
  })
}
