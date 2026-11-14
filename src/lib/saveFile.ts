/**
 * Enregistrement d'un fichier sur l'appareil.
 *
 * Dans l'application, TOUT passe par le natif: rien ne sort vers le
 * navigateur. Un lien de téléchargement HTML ne peut pas faire autrement que
 * déléguer au navigateur, qui ouvre l'adresse de stockage et dépose le
 * fichier dans « Téléchargements »: on quittait l'app, on voyait passer une
 * adresse technique, et une photo n'arrivait jamais dans la Galerie.
 *
 * Le plugin MediaSave écrit lui-même: photo et vidéo dans la pellicule (album
 * BubuCloud), document dans Téléchargements. Le téléchargement classique ne
 * subsiste que là où il est la seule voie possible: sur ordinateur.
 */
import { registerPlugin } from '@capacitor/core'
import { signOne, downloadOriginal } from './urls'

/** Le strict necessaire pour enregistrer: pas besoin d'une ligne complete. */
export interface Savable {
  name: string
  r2_key: string
  mime_type: string
  /** Date de prise de vue connue du cloud: la galerie du telephone range le
   *  fichier a ce jour-la, comme une photo prise avec l'appareil. */
  taken_at?: string | null
}

interface MediaSavePlugin {
  isSupported(): Promise<{ supported: boolean }>
  saveFromUrl(o: {
    url: string
    name: string
    mime: string
    takenAt?: number
  }): Promise<{ uri: string; gallery: boolean }>
  /** Progression du téléchargement (APK 2.0 et plus ; ignoré avant). */
  addListener(
    event: 'progress',
    cb: (e: { name: string; loaded: number; total: number }) => void,
  ): Promise<{ remove: () => Promise<void> }>
}

interface CapacitorGlobal {
  isNativePlatform?: () => boolean
}

let cached: MediaSavePlugin | null | undefined

/**
 * Comme pour ShareTarget, tout passe par registerPlugin et un try/catch: un
 * plugin absent ne doit jamais faire tomber l'interface (l'écran blanc du
 * 2026-07-27 venait exactement de là).
 */
function plugin(): MediaSavePlugin | null {
  if (cached !== undefined) return cached
  try {
    const cap = (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor
    if (!cap?.isNativePlatform?.()) {
      cached = null
      return null
    }
    cached = registerPlugin<MediaSavePlugin>('MediaSave')
  } catch {
    cached = null
  }
  return cached
}

/** Vrai dans l'application (par opposition au site ouvert sur ordinateur). */
export function isApp(): boolean {
  return plugin() !== null
}

/**
 * Une application plus ancienne que le site.
 *
 * Le site est mis a jour tout seul, l'APK non: une application installee
 * avant l'ajout de MediaSave execute le code d'aujourd'hui sans posseder le
 * plugin. Capacitor repond alors "methode inconnue". Sans ce test, l'echec
 * etait illisible: on croyait le telechargement casse alors qu'il manquait
 * simplement la mise a jour de l'application.
 */
export class AppTooOldError extends Error {
  constructor() {
    super('app-too-old')
    this.name = 'AppTooOldError'
  }
}

function missingPlugin(e: unknown): boolean {
  const m = (e instanceof Error ? e.message : String(e)).toLowerCase()
  return (
    m.includes('not implemented') ||
    m.includes('unimplemented') ||
    m.includes('does not have') ||
    m.includes('not available') ||
    m.includes('no such method')
  )
}

/** Une APK plus ancienne ignore ce champ: elle garde son propre classement. */
function takenAtMs(iso: string | null | undefined): number | undefined {
  if (!iso) return undefined
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? ms : undefined
}

/** Où le fichier a réellement atterri. */
export type SaveResult = 'gallery' | 'downloads' | 'browser'

/**
 * Enregistre le fichier et dit où il est allé, pour que l'écran ne promette
 * pas la galerie en livrant autre chose.
 *
 * Dans l'app, un échec est signalé comme tel: on ne bascule pas en douce vers
 * le navigateur, qui est précisément ce qu'on cherche à éviter.
 */
export async function saveFile(
  file: Savable,
  onProgress?: (loaded: number, total: number) => void,
): Promise<SaveResult> {
  const p = plugin()
  if (p) {
    const url = await signOne(file.r2_key)
    let sub: { remove: () => Promise<void> } | null = null
    if (onProgress) {
      try {
        sub = await p.addListener('progress', (e) => {
          if (e.name === file.name) onProgress(e.loaded, e.total)
        })
      } catch {
        /* APK sans progression : pas grave */
      }
    }
    try {
      const res = await p.saveFromUrl({
        url,
        name: file.name,
        mime: file.mime_type,
        takenAt: takenAtMs(file.taken_at),
      })
      return res.gallery ? 'gallery' : 'downloads'
    } catch (e) {
      if (missingPlugin(e)) throw new AppTooOldError()
      throw e
    } finally {
      void sub?.remove().catch(() => {})
    }
  }
  // Ordinateur: le téléchargement du navigateur est la seule voie.
  await downloadOriginal(file.r2_key, file.name)
  return 'browser'
}
