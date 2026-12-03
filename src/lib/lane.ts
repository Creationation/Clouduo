/**
 * File commune des travaux réseau.
 *
 * Envois et enregistrements partagent la MEME ligne d'attente, dans l'ordre
 * où ils ont été demandés, avec au plus LANE_SLOTS travaux à la fois.
 * Avant : un seul à la fois. Mais chaque fichier perd du temps hors réseau
 * (empreinte, miniature, signature, enregistrement en base) : à trois, ces
 * temps morts se recouvrent et les photos partent nettement plus vite. Le
 * débit des grosses vidéos est partagé par un plafond global de parts en vol
 * (voir uploader.ts), donc trois vidéos ne saturent pas le téléphone.
 *
 * Le fait de passer d'un écran à l'autre ne change rien: la file vit au
 * niveau de l'application, pas de l'écran affiché.
 */

import { logger } from './log'

type Task<T> = () => Promise<T>

export const LANE_SLOTS = 3

const queue: (() => void)[] = []
const activeLabels = new Map<number, string>()
let seq = 0
let snapshot: string | null = null

/** Ce qui occupe la file en ce moment (affiché dans le Journal). */
export function laneActive(): string | null {
  return snapshot
}

const listeners = new Set<() => void>()
const notify = () => {
  snapshot = activeLabels.size ? [...activeLabels.values()].join(' · ') : null
  listeners.forEach((l) => l())
}

/** Nombre de travaux en attente ou en cours. */
export function laneSize(): number {
  return queue.length + activeLabels.size
}

/** Prévient à chaque changement (sert à afficher un compteur). */
export function onLaneChange(cb: () => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

const next = () => {
  while (activeLabels.size < LANE_SLOTS && queue.length) queue.shift()!()
}

/**
 * Exécute la tâche quand une place se libère. Rend exactement ce que la
 * tâche rend, et laisse passer ses erreurs: la file avance quoi qu'il arrive,
 * un travail qui échoue ne bloque jamais les suivants.
 */
export function runExclusive<T>(task: Task<T>, label = 'travail'): Promise<T> {
  const queuedAt = performance.now()
  return new Promise<T>((resolve, reject) => {
    queue.push(() => {
      const id = ++seq
      activeLabels.set(id, label)
      notify()
      const t0 = performance.now()
      const waited = Math.round(t0 - queuedAt)
      if (waited > 30_000) {
        logger.info('app', `${label}: a attendu son tour ${Math.round(waited / 1000)} s`, {
          enAttente: queue.length,
        })
      }
      // Un travail qui dure sans fin occupe une place : on le signale dans le
      // journal (toutes les 2 min) pour savoir lequel.
      const slow = window.setInterval(() => {
        logger.warn('app', `${label}: toujours en cours`, {
          depuis: `${Math.round((performance.now() - t0) / 1000)} s`,
          enAttente: queue.length,
        })
      }, 120_000)
      Promise.resolve()
        .then(task)
        .then(resolve, reject)
        .finally(() => {
          clearInterval(slow)
          activeLabels.delete(id)
          notify()
          next()
        })
    })
    notify()
    next()
  })
}
