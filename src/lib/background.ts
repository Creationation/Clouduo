/**
 * Travail en arrière-plan sur Android.
 *
 * Tant qu'il reste un envoi ou un enregistrement, l'app démarre son service
 * au premier plan (TransferService) : Android ne gèle plus ni ne tue l'app
 * quand on la quitte, et une notification montre la progression. Dès que la
 * file est vide, le service s'arrête.
 *
 * Sur ordinateur et sur une APK plus ancienne, tout ceci ne fait rien.
 */
import { registerPlugin } from '@capacitor/core'
import { useEffect, useRef } from 'react'
import { useTransferSummary, type Summary } from './transferSummary'
import { fmtEta, fmtSpeed } from './speed'
import { logger } from './log'

interface BackgroundWorkPlugin {
  start(o: { title: string; text: string; progress: number; upload: boolean }): Promise<void>
  update(o: { title: string; text: string; progress: number; upload: boolean }): Promise<void>
  stop(): Promise<void>
  status(): Promise<{ unrestricted: boolean; notifications: boolean }>
  openBatterySettings(): Promise<void>
}

let plugin: BackgroundWorkPlugin | null | undefined
function bg(): BackgroundWorkPlugin | null {
  if (plugin !== undefined) return plugin
  try {
    const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor
    plugin = cap?.isNativePlatform?.() ? registerPlugin<BackgroundWorkPlugin>('BackgroundWork') : null
  } catch {
    plugin = null
  }
  return plugin
}

export async function backgroundStatus() {
  const p = bg()
  if (!p) return null
  try {
    return await p.status()
  } catch {
    return null // APK sans le service
  }
}

export async function openBatterySettings() {
  await bg()?.openBatterySettings().catch(() => {})
}

function line(s: Summary, verb: string): { title: string; text: string } {
  const pct = Math.floor(s.percent)
  const title = `${verb} ${Math.min(s.done + 1, s.total)}/${s.total} · ${pct} %`
  const parts = s.offline
    ? ['En attente du réseau…']
    : [fmtSpeed(s.speed), `reste ${fmtEta(s.eta)}`]
  if (s.current) parts.push(s.current)
  return { title, text: parts.join(' · ') }
}

/** Monté une fois au niveau de l'app : pilote le service Android. */
export function BackgroundKeeper() {
  const { up, down } = useTransferSummary()
  const running = useRef(false)
  const last = useRef(0)
  const refused = useRef(false)
  const busy = up.active + down.active > 0

  useEffect(() => {
    const p = bg()
    if (!p) return
    if (!busy) {
      if (running.current) {
        running.current = false
        void p.stop().catch(() => {})
      }
      return
    }
    // Refus d'Android (app passée en arrière-plan avant le démarrage) : on
    // n'insiste pas, on retentera au retour au premier plan.
    if (refused.current && document.hidden) return
    const now = Date.now()
    // La notification est mise à jour toutes les 2 s au plus.
    if (now - last.current < 2000) return
    last.current = now
    const useUp = up.active > 0
    const s = useUp ? up : down
    const { title, text } = line(s, useUp ? 'Envoi' : 'Enregistrement')
    const payload = { title, text, progress: Math.floor(s.percent), upload: useUp }
    const call = running.current ? p.update(payload) : p.start(payload)
    call.then(
      () => {
        running.current = true
        refused.current = false
      },
      (e) => {
        if (refused.current) return
        refused.current = true
        // Démarrage refusé (app déjà en arrière-plan) : on réessaiera au retour.
        logger.warn('app', 'service arrière-plan refusé', { err: String(e?.message ?? e) })
      },
    )
  })

  // Retour au premier plan : relancer le service si Android l'avait refusé.
  useEffect(() => {
    const onVisible = () => {
      if (!document.hidden) {
        last.current = 0
        refused.current = false
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [])

  return null
}
