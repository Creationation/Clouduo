/**
 * Mise à jour de l'application Android depuis l'app elle-même.
 *
 * Le site publie `/app/version.json` (versionCode, versionName, apk, sha256)
 * à côté de l'APK. L'app compare avec sa propre version et propose la mise à
 * jour : téléchargement, vérification (empreinte + même signature) et
 * installateur d'Android, voir AppUpdatePlugin.java.
 *
 * La plupart des nouveautés arrivent SANS installer quoi que ce soit (le
 * site est chargé en direct). Une installation n'est nécessaire que quand
 * la partie Android elle-même change.
 */
import { registerPlugin } from '@capacitor/core'
import { logger } from './log'

export interface RemoteVersion {
  versionCode: number
  versionName: string
  apk: string
  sha256: string
  notes?: string
}

interface AppUpdatePlugin {
  info(): Promise<{ versionCode: number; versionName: string; canInstall: boolean }>
  openInstallSettings(): Promise<void>
  downloadAndInstall(o: { url: string; sha256: string }): Promise<void>
  addListener(
    e: 'progress',
    cb: (p: { loaded: number; total: number }) => void,
  ): Promise<{ remove: () => Promise<void> }>
}

let cached: AppUpdatePlugin | null | undefined
function plugin(): AppUpdatePlugin | null {
  if (cached !== undefined) return cached
  try {
    const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor
    cached = cap?.isNativePlatform?.() ? registerPlugin<AppUpdatePlugin>('AppUpdate') : null
  } catch {
    cached = null
  }
  return cached
}

export async function installedVersion() {
  const p = plugin()
  if (!p) return null
  try {
    return await p.info()
  } catch {
    return null // APK avant 2.3 : pas de mise à jour intégrée
  }
}

export async function checkUpdate(): Promise<{ remote: RemoteVersion; canInstall: boolean } | null> {
  const mine = await installedVersion()
  if (!mine) return null
  try {
    const res = await fetch(`/app/version.json?t=${Date.now()}`, { cache: 'no-store' })
    if (!res.ok) return null
    const remote = (await res.json()) as RemoteVersion
    if (remote.versionCode > mine.versionCode) return { remote, canInstall: mine.canInstall }
  } catch {
    /* hors ligne : on réessaiera */
  }
  return null
}

export async function installUpdate(
  remote: RemoteVersion,
  onProgress?: (loaded: number, total: number) => void,
): Promise<'started' | 'need-permission'> {
  const p = plugin()
  if (!p) throw new Error('application Android requise')
  const mine = await p.info()
  if (!mine.canInstall) {
    await p.openInstallSettings()
    return 'need-permission'
  }
  const sub = onProgress ? await p.addListener('progress', (e) => onProgress(e.loaded, e.total)).catch(() => null) : null
  try {
    await p.downloadAndInstall({ url: new URL(remote.apk, window.location.origin).href, sha256: remote.sha256 })
    return 'started'
  } catch (e) {
    logger.error('app', 'mise à jour de l’application impossible', { err: String(e instanceof Error ? e.message : e) })
    throw e
  } finally {
    void sub?.remove().catch(() => {})
  }
}
