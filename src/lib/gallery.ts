/**
 * Libérer de l'espace sur le téléphone : effacer de la galerie ce qui est
 * déjà dans BubuCloud, À L'IDENTIQUE.
 *
 * Trois verrous, dans cet ordre, pour ne jamais effacer le mauvais fichier :
 *  1. Correspondance par EMPREINTE (sha-256 du contenu complet), jamais par
 *     nom ni par date : une photo renommée est reconnue, une photo
 *     « ressemblante » ne l'est pas.
 *  2. Juste avant l'effacement, le téléphone RELIT chaque fichier et refait
 *     l'empreinte, et vérifie que l'original existe dans le stockage du cloud
 *     avec exactement la même taille (voir GalleryPlugin.java).
 *  3. Android affiche SA fenêtre avec les fichiers exacts ; ils vont à la
 *     corbeille du téléphone (30 jours), puis chacun est revérifié.
 *
 * Tout est noté dans le journal (avertissement en cas d'écart).
 */
import { registerPlugin } from '@capacitor/core'
import { openDB, type IDBPDatabase } from 'idb'
import { supabase } from './supabase'
import { signBatch } from './urls'
import { logger } from './log'
import type { FileRow } from './types'

export interface LocalMedia {
  uri: string
  id: number
  kind: 'photo' | 'video'
  name: string
  size: number
  mime: string
  taken: number
  modified: number
  path?: string
}

interface TrashResult {
  confirmed: boolean
  trashed: string[]
  missed: string[]
  rejected: { uri: string; reason: string }[]
}

export interface PickedFile {
  id: string
  name: string
  mime: string
  size: number
  modified: number
  /** vrai si c'est l'original (position GPS comprise) */
  original: boolean
}

interface GalleryPlugin {
  pick(): Promise<{ files: PickedFile[]; originals: number }>
  status(): Promise<{ supported: boolean; access: 'granted' | 'partial' | 'denied'; location?: boolean }>
  requestAccess(): Promise<{ supported: boolean; access: 'granted' | 'partial' | 'denied' }>
  list(o: { offset: number; limit: number }): Promise<{ items: LocalMedia[] }>
  findByNameSize(o: { items: { key: string; name: string; size: number }[] }): Promise<{ items: { key: string; uri: string }[] }>
  hash(o: { uris: string[] }): Promise<{
    items: { uri: string; hash?: string; hashOriginal?: string; size?: number; error?: string }[]
  }>
  trash(o: { items: { uri: string; hash: string; size: number; cloudUrl: string }[] }): Promise<TrashResult>
  countSince(o: { afterId: number }): Promise<{ count: number; maxId: number }>
  thumbs(o: { uris: string[]; size: number }): Promise<{ thumbs: Record<string, string> }>
  prepare(o: { uri: string }): Promise<PickedFile>
  exists(o: { uris: string[] }): Promise<{ uris: string[] }>
  addListener(
    e: 'hashProgress' | 'verifyProgress' | 'pickProgress',
    cb: (p: { done: number; total: number }) => void,
  ): Promise<{ remove: () => Promise<void> }>
}

let cached: GalleryPlugin | null | undefined
export function gallery(): GalleryPlugin | null {
  if (cached !== undefined) return cached
  try {
    const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor
    cached = cap?.isNativePlatform?.() ? registerPlugin<GalleryPlugin>('Gallery') : null
  } catch {
    cached = null
  }
  return cached
}

export type GalleryState = 'web' | 'too-old' | 'unsupported' | 'denied' | 'partial' | 'granted'

export async function galleryState(): Promise<GalleryState> {
  const g = gallery()
  if (!g) return 'web'
  try {
    const s = await g.status()
    if (!s.supported) return 'unsupported'
    return s.access
  } catch {
    return 'too-old' // APK sans le module (avant 2.1)
  }
}

export async function askGalleryAccess(): Promise<GalleryState> {
  const g = gallery()
  if (!g) return 'web'
  try {
    const s = await g.requestAccess()
    return s.supported ? s.access : 'unsupported'
  } catch {
    return 'too-old'
  }
}

// --- Index du cloud : ce que je peux voir (mes fichiers + le Commun) ---------

export interface CloudIndex {
  byHash: Map<string, FileRow>
  byId: Map<string, FileRow>
  sizes: Set<number>
}

export async function cloudIndex(): Promise<CloudIndex> {
  const { data: s } = await supabase.auth.getSession()
  const me = s.session?.user.id
  const byHash = new Map<string, FileRow>()
  const byId = new Map<string, FileRow>()
  const sizes = new Set<number>()
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from('files')
      .select('*')
      .is('deleted_at', null)
      .not('content_hash', 'is', null)
      .range(from, from + 999)
    if (error) throw error
    const rows = (data ?? []) as FileRow[]
    for (const r of rows) {
      // Lisible par la RLS mais pas « à moi » (fichier proposé en attente) :
      // ce n'est PAS une sauvegarde, on l'ignore.
      if (r.owner_id !== me && r.scope !== 'shared') continue
      byHash.set(r.content_hash as string, r)
      byId.set(r.id, r)
      sizes.add(r.size_bytes)
    }
    if (rows.length < 1000) break
  }
  return { byHash, byId, sizes }
}

// --- Cache des empreintes du téléphone ---------------------------------------

let dbp: Promise<IDBPDatabase> | null = null
function db() {
  if (!dbp) {
    dbp = openDB('bubucloud-gallery', 2, {
      upgrade(d, old) {
        if (old < 1) d.createObjectStore('hashes')
        // v2 : la liste de la dernière analyse (sur l'appareil, rien dans Supabase).
        if (!d.objectStoreNames.contains('state')) d.createObjectStore('state')
      },
    })
  }
  return dbp
}
const keyOf = (m: Pick<LocalMedia, 'id' | 'size' | 'modified'>) => `${m.id}|${m.size}|${m.modified}`

async function hashAll(
  items: LocalMedia[],
  onProgress?: (done: number, total: number) => void,
): Promise<Map<string, Hashes>> {
  const g = gallery()!
  const out = new Map<string, Hashes>()
  const todo: LocalMedia[] = []
  const d = await db().catch(() => null)
  for (const m of items) {
    // Ancien cache (une seule empreinte, chaîne) : on recalcule pour avoir
    // aussi celle de l'original.
    const h = d ? ((await d.get('hashes', keyOf(m)).catch(() => undefined)) as Hashes | string | undefined) : undefined
    if (h && typeof h === 'object') out.set(m.uri, h)
    else todo.push(m)
  }
  let done = items.length - todo.length
  onProgress?.(done, items.length)
  for (let i = 0; i < todo.length; i += 12) {
    const chunk = todo.slice(i, i + 12)
    const res = await g.hash({ uris: chunk.map((m) => m.uri) })
    for (const r of res.items) {
      const m = chunk.find((x) => x.uri === r.uri)
      if (!m || !r.hash) continue
      // Le fichier a changé de taille entre la liste et la lecture : on ne
      // lui fait pas confiance.
      if (r.size !== m.size) continue
      const v: Hashes = { h: r.hash, ho: r.hashOriginal }
      out.set(m.uri, v)
      if (d) await d.put('hashes', v, keyOf(m)).catch(() => {})
    }
    done += chunk.length
    onProgress?.(done, items.length)
  }
  return out
}

// --- Analyse du téléphone ------------------------------------------------------

export interface Match {
  local: LocalMedia
  hash: string
  cloud: FileRow
  /** La copie du cloud n'a pas la position GPS de l'original (envoyée avant
   *  la correction de 2.2) : effacer le téléphone perdrait ce lieu. */
  gpsLost: boolean
  /** Quand ce fichier est entré dans la liste (analyse ou mise à jour). */
  foundAt?: number
}

// --- Liste mémorisée -----------------------------------------------------------
//
// La liste de la dernière analyse est gardée sur l'appareil. On ne repart
// jamais de zéro : une « mise à jour » ne relit que les photos nouvelles
// (les autres ont leur empreinte en cache) et confronte le tout à l'état
// actuel du cloud. Le bouton n'apparaît que s'il y a du nouveau.

interface SavedMatch {
  local: LocalMedia
  hash: string
  cloudId: string
  gpsLost: boolean
  foundAt: number
}

export interface SavedScan {
  at: number
  /** analyse précédente (pour distinguer les nouveautés) */
  prevAt: number
  maxId: number
  scanned: number
  matches: SavedMatch[]
}

async function saveScan(scan: SavedScan) {
  const d = await db().catch(() => null)
  if (d) await d.put('state', scan, 'last').catch(() => {})
}

async function readScan(): Promise<SavedScan | null> {
  const d = await db().catch(() => null)
  if (!d) return null
  return ((await d.get('state', 'last').catch(() => undefined)) as SavedScan | undefined) ?? null
}

/** La liste mémorisée, nettoyée : fichiers encore sur le téléphone ET au cloud. */
export async function loadSavedScan(): Promise<{ scan: SavedScan; matches: Match[] } | null> {
  const g = gallery()
  const scan = await readScan()
  if (!g || !scan) return null
  const idx = await cloudIndex()
  const alive = new Set((await g.exists({ uris: scan.matches.map((m) => m.local.uri) }).catch(() => ({ uris: [] as string[] }))).uris)
  const matches: Match[] = []
  for (const m of scan.matches) {
    const cloud = idx.byId.get(m.cloudId)
    if (!cloud || cloud.content_hash !== m.hash || !alive.has(m.local.uri)) continue
    matches.push({ local: m.local, hash: m.hash, cloud, gpsLost: m.gpsLost, foundAt: m.foundAt })
  }
  return { scan, matches }
}

/** Ce qui est nouveau depuis la dernière analyse, côté téléphone et côté cloud. */
export async function whatsNew(scan: SavedScan): Promise<{ phone: number; cloud: number }> {
  const g = gallery()
  if (!g) return { phone: 0, cloud: 0 }
  const phone = (await g.countSince({ afterId: scan.maxId }).catch(() => ({ count: 0 }))).count
  const { count } = await supabase
    .from('files')
    .select('id', { count: 'exact', head: true })
    .is('deleted_at', null)
    .gt('created_at', new Date(scan.at).toISOString())
  return { phone, cloud: count ?? 0 }
}

/** Retire de la liste mémorisée les fichiers effacés du téléphone. */
export async function forgetFromScan(uris: string[]) {
  const scan = await readScan()
  if (!scan) return
  const gone = new Set(uris)
  scan.matches = scan.matches.filter((m) => !gone.has(m.local.uri))
  await saveScan(scan)
}

interface Hashes {
  h: string
  ho?: string
}

export interface ScanProgress {
  step: 'cloud' | 'list' | 'hash'
  done: number
  total: number
}

export async function scanPhone(onProgress: (p: ScanProgress) => void): Promise<{ matches: Match[]; scanned: number }> {
  const g = gallery()
  if (!g) throw new Error('application Android requise')
  onProgress({ step: 'cloud', done: 0, total: 0 })
  const idx = await cloudIndex()
  const before = await readScan()
  const g2 = g
  const all: LocalMedia[] = []
  for (let offset = 0; ; offset += 500) {
    const { items } = await g.list({ offset, limit: 500 })
    all.push(...items)
    onProgress({ step: 'list', done: all.length, total: all.length })
    if (items.length < 500) break
  }
  // On ne lit que les fichiers dont la taille existe dans le cloud : une
  // taille différente ne peut pas être le même contenu.
  const candidates = all.filter((m) => idx.sizes.has(m.size))
  const hashes = await hashAll(candidates, (done, total) => onProgress({ step: 'hash', done, total }))
  const matches: Match[] = []
  for (const m of candidates) {
    const h = hashes.get(m.uri)
    if (!h) continue
    // L'original (avec GPS) d'abord ; sinon la lecture sans GPS (envois
    // faits avant la correction).
    const viaOriginal = h.ho ? idx.byHash.get(h.ho) : undefined
    const viaPlain = idx.byHash.get(h.h)
    const cloud = viaOriginal ?? viaPlain
    if (!cloud || cloud.size_bytes !== m.size) continue
    matches.push({
      local: m,
      hash: viaOriginal ? (h.ho as string) : h.h,
      cloud,
      gpsLost: !viaOriginal && !!h.ho && h.ho !== h.h,
    })
  }
  // Ce qui était déjà dans la liste garde sa date d'entrée ; le reste est
  // marqué « nouveau » pour cette mise à jour.
  const now = Date.now()
  const known = new Map((before?.matches ?? []).map((m) => [m.local.uri, m.foundAt]))
  for (const m of matches) m.foundAt = known.get(m.local.uri) ?? now
  const maxId = all.reduce((a, m) => Math.max(a, m.id), 0) ||
    (await g2.countSince({ afterId: 0 }).catch(() => ({ maxId: 0 }))).maxId
  await saveScan({
    at: now,
    prevAt: before?.at ?? 0,
    maxId,
    scanned: all.length,
    matches: matches.map((m) => ({
      local: m.local,
      hash: m.hash,
      cloudId: m.cloud.id,
      gpsLost: m.gpsLost,
      foundAt: m.foundAt as number,
    })),
  })
  return { matches, scanned: all.length }
}

// --- Effacement vérifié ----------------------------------------------------------

export interface CleanReport {
  confirmed: boolean
  trashed: Match[]
  missed: Match[]
  rejected: { match?: Match; uri: string; reason: string }[]
  bytes: number
}

export async function trashVerified(
  matches: Match[],
  onVerify?: (done: number, total: number) => void,
): Promise<CleanReport> {
  const g = gallery()
  if (!g) throw new Error('application Android requise')
  // Lien de lecture frais vers chaque original : le téléphone s'en sert pour
  // vérifier que l'original existe et a la même taille.
  const urls = await signBatch([...new Set(matches.map((m) => m.cloud.r2_key))])
  const items: { uri: string; hash: string; size: number; cloudUrl: string }[] = []
  for (const m of matches) {
    const cloudUrl = urls[m.cloud.r2_key]
    // Sans lien vers l'original, impossible de vérifier : on n'efface pas.
    if (cloudUrl) items.push({ uri: m.local.uri, hash: m.hash, size: m.local.size, cloudUrl })
  }
  if (!items.length) throw new Error('originaux du cloud injoignables, rien n’a été effacé')
  const sub = onVerify ? await g.addListener('verifyProgress', (p) => onVerify(p.done, p.total)).catch(() => null) : null
  let res: TrashResult
  try {
    res = await g.trash({ items })
  } finally {
    void sub?.remove().catch(() => {})
  }
  const byUri = new Map(matches.map((m) => [m.local.uri, m]))
  const trashed = res.trashed.map((u) => byUri.get(u)).filter(Boolean) as Match[]
  const report: CleanReport = {
    confirmed: res.confirmed,
    trashed,
    // Fenêtre d'Android annulée : rien n'a été effacé, ce n'est pas un échec.
    missed: res.confirmed ? (res.missed.map((u) => byUri.get(u)).filter(Boolean) as Match[]) : [],
    rejected: res.rejected.map((r) => ({ ...r, match: byUri.get(r.uri) })),
    bytes: trashed.reduce((a, m) => a + m.local.size, 0),
  }
  if (report.rejected.length || report.missed.length) {
    logger.warn('app', 'libérer de l’espace : fichiers écartés', {
      ecartes: report.rejected.map((r) => `${r.match?.local.name ?? r.uri}: ${r.reason}`).slice(0, 20),
      nonEffaces: report.missed.length,
    })
  }
  await forgetFromScan(trashed.map((m) => m.local.uri))
  // Ces fichiers n'existent plus côté téléphone : leur empreinte en cache ne
  // sert plus.
  const d = await db().catch(() => null)
  if (d) for (const m of trashed) await d.delete('hashes', keyOf(m.local)).catch(() => {})
  return report
}

/** Toutes les photos et vidéos du téléphone (pour la galerie intégrée). */
export async function listPhone(): Promise<LocalMedia[]> {
  const g = gallery()
  if (!g) return []
  const all: LocalMedia[] = []
  for (let offset = 0; ; offset += 500) {
    const { items } = await g.list({ offset, limit: 500 })
    all.push(...items)
    if (items.length < 500) break
  }
  return all
}

/** Miniatures fabriquées par Android (data URL JPEG), sans décoder en grand. */
export async function phoneThumbs(uris: string[], size = 220): Promise<Record<string, string>> {
  const g = gallery()
  if (!g || !uris.length) return {}
  try {
    const { thumbs } = await g.thumbs({ uris, size })
    const out: Record<string, string> = {}
    for (const [u, b64] of Object.entries(thumbs)) out[u] = `data:image/jpeg;base64,${b64}`
    return out
  } catch {
    return {}
  }
}

/**
 * Lit UN fichier de la galerie au moment de son envoi (original, GPS
 * compris). Rien n'est lu ni copié d'avance : c'est ce qui permet d'envoyer
 * des centaines de photos sans saturer le téléphone.
 */
export async function loadPhoneFile(uri: string): Promise<File> {
  const g = gallery()
  if (!g) throw new Error('application Android requise')
  const meta = await g.prepare({ uri })
  const { fetchSharedFile } = await import('./shareTarget')
  const f = await fetchSharedFile(meta)
  if (!f) throw new Error('fichier introuvable sur le téléphone')
  return f
}

/** Miniature d'un fichier de la galerie, en Blob (pour l'envoi). */
export async function phoneThumbBlob(uri: string): Promise<Blob | null> {
  const t = (await phoneThumbs([uri], 512))[uri]
  if (!t) return null
  try {
    return await (await fetch(t)).blob()
  } catch {
    return null
  }
}

/**
 * Choisir des photos et vidéos à envoyer, en VERSION ORIGINALE (position GPS
 * comprise). Rend des fichiers prêts pour la file d'envoi, ou null si le
 * sélecteur natif n'existe pas (site sur ordinateur, APK avant 2.2).
 */
export async function pickOriginals(
  onProgress?: (done: number, total: number) => void,
): Promise<{ files: PickedFile[]; originals: number } | null> {
  const g = gallery()
  if (!g) return null
  try {
    const s = await g.status()
    // La position GPS demande l'autorisation « photos » ; on la propose une fois.
    if (!s.location) await g.requestAccess().catch(() => null)
  } catch {
    return null // APK sans le module
  }
  const sub = onProgress ? await g.addListener('pickProgress', (p) => onProgress(p.done, p.total)).catch(() => null) : null
  try {
    return await g.pick()
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e)
    if (/not implemented|unimplemented|not available/i.test(m)) return null
    throw e
  } finally {
    void sub?.remove().catch(() => {})
  }
}

/**
 * Après un envoi : retrouve sur le téléphone les fichiers envoyés (nom +
 * taille, puis taille seule en secours) et ne garde que ceux dont
 * l'empreinte est exactement celle du fichier envoyé ET présent au cloud.
 */
export async function matchesForUpload(
  sent: { name: string; size: number; hash: string }[],
): Promise<Match[]> {
  const g = gallery()
  if (!g || !sent.length) return []
  const idx = await cloudIndex()
  const wanted = sent.filter((s) => idx.byHash.has(s.hash))
  const found = new Map<string, string[]>() // hash -> uris candidates
  const ask = async (byName: boolean, list: typeof wanted) => {
    const { items } = await g.findByNameSize({
      items: list.map((s) => ({ key: s.hash, name: byName ? s.name : '', size: s.size })),
    })
    for (const it of items) found.set(it.key, [...(found.get(it.key) ?? []), it.uri])
  }
  await ask(true, wanted)
  const notFound = wanted.filter((s) => !found.has(s.hash))
  if (notFound.length) await ask(false, notFound)

  const uris = [...new Set([...found.values()].flat())]
  if (!uris.length) return []
  const { items } = await g.hash({ uris })
  const hashOf = new Map(items.filter((x) => x.hash).map((x) => [x.uri, x]))
  const out: Match[] = []
  for (const s of wanted) {
    for (const uri of found.get(s.hash) ?? []) {
      const h = hashOf.get(uri)
      if (!h || h.size !== s.size) continue
      const viaOriginal = h.hashOriginal === s.hash
      if (h.hash !== s.hash && !viaOriginal) continue
      out.push({
        gpsLost: !viaOriginal && !!h.hashOriginal && h.hashOriginal !== h.hash,
        local: { uri, id: 0, kind: 'photo', name: s.name, size: s.size, mime: '', taken: 0, modified: 0 },
        hash: s.hash,
        cloud: idx.byHash.get(s.hash) as FileRow,
      })
    }
  }
  return out
}
