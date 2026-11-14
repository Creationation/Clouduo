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

interface GalleryPlugin {
  status(): Promise<{ supported: boolean; access: 'granted' | 'partial' | 'denied' }>
  requestAccess(): Promise<{ supported: boolean; access: 'granted' | 'partial' | 'denied' }>
  list(o: { offset: number; limit: number }): Promise<{ items: LocalMedia[] }>
  findByNameSize(o: { items: { key: string; name: string; size: number }[] }): Promise<{ items: { key: string; uri: string }[] }>
  hash(o: { uris: string[] }): Promise<{ items: { uri: string; hash?: string; size?: number; error?: string }[] }>
  trash(o: { items: { uri: string; hash: string; size: number; cloudUrl: string }[] }): Promise<TrashResult>
  addListener(
    e: 'hashProgress' | 'verifyProgress',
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
  sizes: Set<number>
}

export async function cloudIndex(): Promise<CloudIndex> {
  const { data: s } = await supabase.auth.getSession()
  const me = s.session?.user.id
  const byHash = new Map<string, FileRow>()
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
      sizes.add(r.size_bytes)
    }
    if (rows.length < 1000) break
  }
  return { byHash, sizes }
}

// --- Cache des empreintes du téléphone ---------------------------------------

let dbp: Promise<IDBPDatabase> | null = null
function db() {
  if (!dbp) {
    dbp = openDB('bubucloud-gallery', 1, {
      upgrade(d) {
        d.createObjectStore('hashes')
      },
    })
  }
  return dbp
}
const keyOf = (m: Pick<LocalMedia, 'id' | 'size' | 'modified'>) => `${m.id}|${m.size}|${m.modified}`

async function hashAll(
  items: LocalMedia[],
  onProgress?: (done: number, total: number) => void,
): Promise<Map<string, string>> {
  const g = gallery()!
  const out = new Map<string, string>()
  const todo: LocalMedia[] = []
  const d = await db().catch(() => null)
  for (const m of items) {
    const h = d ? ((await d.get('hashes', keyOf(m)).catch(() => undefined)) as string | undefined) : undefined
    if (h) out.set(m.uri, h)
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
      out.set(m.uri, r.hash)
      if (d) await d.put('hashes', r.hash, keyOf(m)).catch(() => {})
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
    const cloud = h ? idx.byHash.get(h) : undefined
    if (h && cloud && cloud.size_bytes === m.size) matches.push({ local: m, hash: h, cloud })
  }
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
  // Ces fichiers n'existent plus côté téléphone : leur empreinte en cache ne
  // sert plus.
  const d = await db().catch(() => null)
  if (d) for (const m of trashed) await d.delete('hashes', keyOf(m.local)).catch(() => {})
  return report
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
      if (!h || h.hash !== s.hash || h.size !== s.size) continue
      out.push({
        local: { uri, id: 0, kind: 'photo', name: s.name, size: s.size, mime: '', taken: 0, modified: 0 },
        hash: s.hash,
        cloud: idx.byHash.get(s.hash) as FileRow,
      })
    }
  }
  return out
}
