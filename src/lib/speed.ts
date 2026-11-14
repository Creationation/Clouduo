/**
 * Mesure du débit et du temps restant, par transfert.
 *
 * Le débit est lissé (moyenne mobile exponentielle) : une valeur brute
 * sautait de 0 à 20 Mo/s d'une seconde à l'autre et le temps restant
 * devenait illisible. Tout est en mémoire, rien n'est enregistré.
 */

export interface Meter {
  loaded: number
  total: number
  /** octets par seconde, lissé */
  speed: number
  startedAt: number
  lastAt: number
  lastLoaded: number
}

const meters = new Map<string, Meter>()
const listeners = new Set<() => void>()
let version = 0
let emitTimer: number | null = null

function emit() {
  if (emitTimer !== null) return
  // Au plus 4 rafraîchissements d'écran par seconde.
  emitTimer = window.setTimeout(() => {
    emitTimer = null
    version++
    listeners.forEach((l) => l())
  }, 250)
}

export function track(id: string, loaded: number, total: number) {
  const now = performance.now()
  const m = meters.get(id)
  if (!m) {
    meters.set(id, { loaded, total, speed: 0, startedAt: now, lastAt: now, lastLoaded: loaded })
    emit()
    return
  }
  const dt = (now - m.lastAt) / 1000
  if (dt >= 0.4) {
    const inst = Math.max(0, loaded - m.lastLoaded) / dt
    m.speed = m.speed === 0 ? inst : m.speed * 0.7 + inst * 0.3
    m.lastAt = now
    m.lastLoaded = loaded
  }
  // Un retour en arrière (nouvelle tentative) repart proprement.
  if (loaded < m.loaded) m.lastLoaded = loaded
  m.loaded = loaded
  m.total = total
  emit()
}

export function meter(id: string): Meter | undefined {
  return meters.get(id)
}

export function clearMeter(id: string) {
  if (meters.delete(id)) emit()
}

export function onSpeed(cb: () => void): () => void {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}
export function speedVersion() {
  return version
}

// --- Mise en forme --------------------------------------------------------

/** « 2,4 Mo/s · 19 Mbit/s » ou « 380 Ko/s · 3 Mbit/s ». */
export function fmtSpeed(bps: number): string {
  if (!bps || bps < 1) return '…'
  const mbit = (bps * 8) / 1e6
  const bits = mbit >= 1 ? `${mbit.toFixed(mbit >= 10 ? 0 : 1)} Mbit/s` : `${Math.round(mbit * 1000)} kbit/s`
  const bytes = bps >= 1e6 ? `${(bps / 1e6).toFixed(1)} Mo/s` : `${Math.round(bps / 1e3)} Ko/s`
  return `${bytes} · ${bits}`.replace('.', ',')
}

/** Temps restant lisible : « 12 s », « 3 min 20 s », « 1 h 05 ». */
export function fmtEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '…'
  const s = Math.round(seconds)
  if (s < 60) return `${s} s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} min ${String(s % 60).padStart(2, '0')} s`
  const h = Math.floor(m / 60)
  return `${h} h ${String(m % 60).padStart(2, '0')}`
}

export function fmtBytes(n: number): string {
  if (!n) return '0 o'
  const u = ['o', 'Ko', 'Mo', 'Go', 'To']
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)))
  return `${(n / 1024 ** i).toFixed(i === 0 ? 0 : 1).replace('.', ',')} ${u[i]}`
}
