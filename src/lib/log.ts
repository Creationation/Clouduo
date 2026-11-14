/**
 * Journal de l'application.
 *
 * Ne garde QUE les problèmes (choix de Diego, 14/11/2026) :
 *   - « warn »  = petite erreur : tentative ratée puis reprise, requête lente,
 *                 réseau perdu, miniature non envoyée...
 *   - « error » = erreur grave : envoi abandonné, erreur JavaScript, requête
 *                 en échec, panne.
 * L'activité normale (« X envoyé », « Y déplacé », démarrage...) n'est PAS
 * conservée : trop d'information pour rien. Tout ce qui a plus de 48 h est
 * effacé, ici comme dans le cloud.
 *
 * Avant, ces erreurs remontaient en bandeaux rouges à l'écran, des dizaines à
 * la suite, sans laisser de trace une fois disparus. Elles atterrissent
 * désormais dans ce journal, lisible depuis l'écran « Journal » (/logs),
 * copiable, téléchargeable, et envoyé au cloud pour pouvoir diagnostiquer
 * le téléphone de l'autre à distance.
 *
 * Stockage : base IndexedDB à part (`bubucloud-logs`), pour ne jamais toucher
 * à la version de la base de la file d'envoi. Anneau de MAX entrées.
 * Aucun jeton, mot de passe ni URL signée n'est écrit (voir clean()).
 */
import { openDB, type IDBPDatabase } from 'idb'

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'
export type LogCat =
  | 'upload'
  | 'export'
  | 'net'
  | 'auth'
  | 'app'
  | 'js'
  | 'ui'

export interface LogEntry {
  id: number
  ts: number
  level: LogLevel
  cat: LogCat
  msg: string
  data?: Record<string, unknown>
}

const MAX = 3000
/** Durée de conservation : 48 h, pas une minute de plus. */
export const KEEP_MS = 48 * 3600 * 1000
const fresh = (e: LogEntry) => Date.now() - e.ts < KEEP_MS
const DB = 'bubucloud-logs'
const STORE = 'entries'

let seq = Date.now() * 10
let buffer: LogEntry[] = []
let pending: LogEntry[] = []
let loaded = false
let flushTimer: number | null = null
const listeners = new Set<() => void>()

// --- Persistance locale ---------------------------------------------------

let dbp: Promise<IDBPDatabase> | null = null
function db() {
  if (!dbp) {
    dbp = openDB(DB, 1, {
      upgrade(d) {
        d.createObjectStore(STORE, { keyPath: 'id' })
      },
    })
  }
  return dbp
}

async function load() {
  try {
    const d = await db()
    const all = (await d.getAll(STORE)) as LogEntry[]
    // Ce qui a été noté avant la fin du chargement reste à la fin.
    buffer = [...all, ...buffer].filter(fresh).slice(-MAX)
    // Les entrées périmées partent aussi du disque.
    void purgeOld()
    if (buffer.length) seq = Math.max(seq, buffer[buffer.length - 1].id + 1)
  } catch {
    /* journal en mémoire seulement */
  }
  loaded = true
  emit()
}

async function purgeOld() {
  try {
    const d = await db()
    const tx = d.transaction(STORE, 'readwrite')
    let cur = await tx.store.openCursor()
    while (cur) {
      const e = cur.value as LogEntry
      if (!fresh(e) || (e.level !== 'warn' && e.level !== 'error')) await cur.delete()
      cur = await cur.continue()
    }
    await tx.done
  } catch {
    /* rien */
  }
}

function scheduleFlush() {
  if (flushTimer !== null) return
  flushTimer = window.setTimeout(flush, 1500)
}

async function flush() {
  flushTimer = null
  const batch = pending
  pending = []
  if (!batch.length) return
  try {
    const d = await db()
    const tx = d.transaction(STORE, 'readwrite')
    for (const e of batch) tx.store.put(e)
    // Anneau : on retire les plus anciennes au-delà de MAX.
    const count = await tx.store.count()
    if (count > MAX + 200) {
      let cur = await tx.store.openCursor()
      let toDrop = count - MAX
      while (cur && toDrop > 0) {
        await cur.delete()
        toDrop--
        cur = await cur.continue()
      }
    }
    await tx.done
  } catch {
    /* stockage plein ou refusé : le journal reste en mémoire */
  }
}

// --- Nettoyage des données sensibles ------------------------------------

const SECRET_KEYS = /token|password|secret|authorization|apikey|signature|credential/i

function cleanStr(s: string): string {
  // URL présignées R2 : on garde l'hôte et le chemin, jamais la signature.
  return s
    .replace(/(X-Amz-[A-Za-z-]+=)[^&\s"]+/g, '$1…')
    .replace(/(access_token|refresh_token|apikey)=[^&\s"]+/gi, '$1=…')
    .replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, 'jwt…')
}

function clean(v: unknown, depth = 0): unknown {
  if (v == null) return v
  if (typeof v === 'string') return cleanStr(v).slice(0, 2000)
  if (typeof v === 'number' || typeof v === 'boolean') return v
  if (v instanceof Error) return errInfo(v)
  if (depth > 3) return '…'
  if (Array.isArray(v)) return v.slice(0, 30).map((x) => clean(x, depth + 1))
  if (typeof v === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      out[k] = SECRET_KEYS.test(k) ? '…' : clean(x, depth + 1)
    }
    return out
  }
  return String(v)
}

/** Erreur lisible : type + message + code éventuel (erreurs supabase-js). */
export function errInfo(e: unknown): Record<string, unknown> {
  if (e instanceof Error) {
    const x = e as Error & { code?: unknown; status?: unknown; context?: unknown }
    return {
      name: x.name,
      message: cleanStr(x.message),
      ...(x.code !== undefined ? { code: x.code } : {}),
      ...(x.status !== undefined ? { status: x.status } : {}),
      stack: x.stack ? cleanStr(x.stack).split('\n').slice(0, 5).join('\n') : undefined,
    }
  }
  if (e && typeof e === 'object') {
    const o = e as Record<string, unknown>
    return {
      message: cleanStr(String(o.message ?? JSON.stringify(o).slice(0, 300))),
      ...(o.code !== undefined ? { code: o.code } : {}),
      ...(o.details !== undefined ? { details: String(o.details) } : {}),
      ...(o.hint !== undefined ? { hint: String(o.hint) } : {}),
    }
  }
  return { message: String(e) }
}

// --- API -------------------------------------------------------------------

function emit() {
  listeners.forEach((l) => l())
}

export function log(
  level: LogLevel,
  cat: LogCat,
  msg: string,
  data?: Record<string, unknown>,
) {
  // Seuls les problèmes sont gardés. info et debug : écartés d'office.
  if (level !== 'warn' && level !== 'error') return
  const e: LogEntry = {
    id: seq++,
    ts: Date.now(),
    level,
    cat,
    msg: cleanStr(msg).slice(0, 500),
    // Version et réseau du moment : le contexte utile, sans journal d'activité.
    data: {
      ...(data ? (clean(data) as Record<string, unknown>) : {}),
      v: __APP_VERSION__,
      ...(navigator.onLine ? {} : { horsLigne: true }),
    },
  }
  buffer.push(e)
  if (buffer.length > MAX + 200) buffer = buffer.filter(fresh).slice(-MAX)
  pending.push(e)
  scheduleFlush()
  remoteEnqueue(e)
  if (level === 'error' || level === 'warn') unseenErrors += level === 'error' ? 1 : 0
  emit()
}

export const logger = {
  debug: (cat: LogCat, msg: string, data?: Record<string, unknown>) =>
    log('debug', cat, msg, data),
  info: (cat: LogCat, msg: string, data?: Record<string, unknown>) =>
    log('info', cat, msg, data),
  warn: (cat: LogCat, msg: string, data?: Record<string, unknown>) =>
    log('warn', cat, msg, data),
  error: (cat: LogCat, msg: string, data?: Record<string, unknown>) =>
    log('error', cat, msg, data),
}

export function getLogs(): LogEntry[] {
  // Une app restée ouverte deux jours ne doit pas montrer de vieilles lignes.
  if (buffer.length && !fresh(buffer[0])) buffer = buffer.filter(fresh)
  return buffer
}

export function isLogLoaded() {
  return loaded
}

export function onLog(cb: () => void): () => void {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}

export async function clearLogs() {
  buffer = []
  pending = []
  unseenErrors = 0
  try {
    const d = await db()
    await d.clear(STORE)
  } catch {
    /* rien */
  }
  emit()
}

// Erreurs pas encore vues : pastille sur l'entrée « Journal » du menu.
let unseenErrors = 0
export function unseenErrorCount() {
  return unseenErrors
}
export function markErrorsSeen() {
  unseenErrors = 0
  emit()
}

// --- Contexte de l'appareil ------------------------------------------------

export async function deviceInfo(): Promise<Record<string, unknown>> {
  const nav = navigator as Navigator & {
    connection?: { effectiveType?: string; downlink?: number; rtt?: number; saveData?: boolean }
    deviceMemory?: number
  }
  const info: Record<string, unknown> = {
    version: __APP_VERSION__,
    build: __BUILD_TIME__,
    ua: navigator.userAgent,
    app: !!(window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } })
      .Capacitor?.isNativePlatform?.(),
    online: navigator.onLine,
    screen: `${window.innerWidth}x${window.innerHeight}@${window.devicePixelRatio}`,
    lang: navigator.language,
  }
  if (nav.connection) {
    info.network = `${nav.connection.effectiveType ?? '?'} ${nav.connection.downlink ?? '?'}Mb/s rtt ${nav.connection.rtt ?? '?'}ms`
  }
  if (nav.deviceMemory) info.ram = `${nav.deviceMemory} Go`
  try {
    const est = await navigator.storage?.estimate?.()
    if (est) {
      info.storage = `${Math.round((est.usage ?? 0) / 1e6)} Mo / ${Math.round((est.quota ?? 0) / 1e6)} Mo`
    }
  } catch {
    /* rien */
  }
  return info
}

export function formatEntry(e: LogEntry): string {
  const d = new Date(e.ts)
  const time = `${d.toLocaleDateString('fr-FR')} ${d.toLocaleTimeString('fr-FR')}.${String(d.getMilliseconds()).padStart(3, '0')}`
  const data = e.data ? ' ' + JSON.stringify(e.data) : ''
  return `${time} ${e.level.toUpperCase().padEnd(5)} [${e.cat}] ${e.msg}${data}`
}

export async function exportText(entries: LogEntry[]): Promise<string> {
  const info = await deviceInfo()
  const head = Object.entries(info)
    .map(([k, v]) => `# ${k}: ${v}`)
    .join('\n')
  return `${head}\n# entrées: ${entries.length}\n\n${entries.map(formatEntry).join('\n')}\n`
}

// --- Envoi au cloud --------------------------------------------------------
//
// Les avertissements, les erreurs et le bilan de chaque envoi partent dans la
// table `client_logs`, par paquets. C'est ce qui permet de diagnostiquer le
// téléphone de l'autre sans l'avoir en main. Un journal ne doit jamais
// gêner l'app : tout échec est avalé, et la requête d'envoi elle-même n'est
// pas journalisée (sinon une panne réseau se nourrirait d'elle-même).

type Shipper = (rows: LogEntry[], device: string) => Promise<void>
let shipper: Shipper | null = null
let remoteQueue: LogEntry[] = []
let remoteTimer: number | null = null
const DEVICE_KEY = 'bubucloud:device-id'

export function deviceId(): string {
  try {
    let id = localStorage.getItem(DEVICE_KEY)
    if (!id) {
      id = crypto.randomUUID().slice(0, 8)
      localStorage.setItem(DEVICE_KEY, id)
    }
    return id
  } catch {
    return 'inconnu'
  }
}

/** Branché par supabase.ts une fois le client prêt. */
export function setShipper(fn: Shipper) {
  shipper = fn
}

function remoteEnqueue(e: LogEntry) {
  remoteQueue.push(e)
  if (remoteQueue.length > 500) remoteQueue = remoteQueue.slice(-500)
  if (remoteTimer === null) remoteTimer = window.setTimeout(shipRemote, 15_000)
}

async function shipRemote() {
  remoteTimer = null
  if (!shipper || !remoteQueue.length || !navigator.onLine) {
    if (remoteQueue.length) remoteTimer = window.setTimeout(shipRemote, 60_000)
    return
  }
  const rows = remoteQueue.splice(0, 200)
  try {
    await shipper(rows, deviceId())
  } catch {
    // On remet en tête, on retentera plus tard.
    remoteQueue = [...rows, ...remoteQueue].slice(-500)
  }
  if (remoteQueue.length) remoteTimer = window.setTimeout(shipRemote, 20_000)
}

/** Envoie tout le journal au cloud (bouton de l'écran Journal). */
export async function shipAll(): Promise<number> {
  if (!shipper) throw new Error('non connecté')
  const all = buffer.slice(-1500)
  for (let i = 0; i < all.length; i += 200) {
    await shipper(all.slice(i, i + 200), deviceId())
  }
  return all.length
}

// --- Captures globales -----------------------------------------------------

let installed = false
export function installGlobalCapture() {
  if (installed) return
  installed = true
  void load()

  window.addEventListener('error', (e) => {
    // Une image ou un script qui ne charge pas arrive ici sans e.error.
    logger.error('js', e.message || 'erreur JavaScript', {
      ...(e.error ? errInfo(e.error) : {}),
      src: e.filename ? `${e.filename}:${e.lineno}:${e.colno}` : undefined,
    })
  })
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason
    logger.error('js', 'promesse rejetée sans traitement', errInfo(r))
  })
  window.addEventListener('online', () => logger.info('net', 'réseau revenu'))
  window.addEventListener('offline', () => logger.warn('net', 'réseau perdu'))
  document.addEventListener('visibilitychange', () =>
    logger.debug('app', document.hidden ? 'app en arrière-plan' : 'app au premier plan'),
  )
  window.addEventListener('pagehide', () => void flush())

  // console.error / console.warn : on garde l'affichage normal et on note.
  const origErr = console.error.bind(console)
  const origWarn = console.warn.bind(console)
  console.error = (...args: unknown[]) => {
    origErr(...args)
    logger.error('js', args.map(argText).join(' ').slice(0, 500))
  }
  console.warn = (...args: unknown[]) => {
    origWarn(...args)
    logger.warn('js', args.map(argText).join(' ').slice(0, 500))
  }

}

function argText(a: unknown): string {
  if (typeof a === 'string') return a
  if (a instanceof Error) return `${a.name}: ${a.message}`
  try {
    return JSON.stringify(a)
  } catch {
    return String(a)
  }
}

/** Mesure le temps d'une étape et la note (succès ou échec). */
export async function timed<T>(
  cat: LogCat,
  label: string,
  fn: () => Promise<T>,
  data?: Record<string, unknown>,
): Promise<T> {
  const t0 = performance.now()
  try {
    const r = await fn()
    logger.debug(cat, `${label} ok`, { ...data, ms: Math.round(performance.now() - t0) })
    return r
  } catch (e) {
    logger.warn(cat, `${label} échec`, {
      ...data,
      ms: Math.round(performance.now() - t0),
      err: errInfo(e),
    })
    throw e
  }
}
