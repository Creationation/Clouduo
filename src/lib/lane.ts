/**
 * File unique des travaux réseau.
 *
 * Envois et enregistrements partagent la MEME ligne d'attente, et sont
 * traités un par un, dans l'ordre où ils ont été demandés. C'est un choix
 * délibéré: sur un téléphone, lancer trois envois et deux enregistrements en
 * même temps ne va pas plus vite, la bande passante est la même. Cela
 * multiplie seulement les délais d'attente, les URL signées qui expirent
 * pendant qu'on patiente, et les échecs qui n'ont l'air d'avoir aucune cause.
 *
 * Le fait de passer d'un écran à l'autre ne change rien: la file vit au
 * niveau de l'application, pas de l'écran affiché.
 */

import { logger } from './log'

type Task<T> = () => Promise<T>

let tail: Promise<unknown> = Promise.resolve()
let waiting = 0
let active = false
let activeLabel: string | null = null

/** Ce qui occupe la file en ce moment (affiché dans le Journal). */
export function laneActive(): string | null {
  return activeLabel
}

const listeners = new Set<() => void>()
const notify = () => listeners.forEach((l) => l())

/** Nombre de travaux en attente ou en cours. */
export function laneSize(): number {
  return waiting + (active ? 1 : 0)
}

/** Prévient à chaque changement (sert à afficher un compteur). */
export function onLaneChange(cb: () => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

/**
 * Exécute la tâche quand son tour vient. Rend exactement ce que la tâche
 * rend, et laisse passer ses erreurs: la file avance quoi qu'il arrive, un
 * travail qui échoue ne bloque jamais les suivants.
 */
export function runExclusive<T>(task: Task<T>, label = 'travail'): Promise<T> {
  waiting += 1
  notify()
  const queuedAt = performance.now()
  const result = tail.then(async () => {
    waiting -= 1
    active = true
    activeLabel = label
    notify()
    const t0 = performance.now()
    const waited = Math.round(t0 - queuedAt)
    if (waited > 30_000) {
      logger.info('app', `${label}: a attendu son tour ${Math.round(waited / 1000)} s`, {
        enAttente: waiting,
      })
    }
    // Un travail qui dure sans fin bloque tous les suivants : on le signale
    // dans le journal (toutes les 2 min) pour savoir lequel.
    const slow = window.setInterval(() => {
      logger.warn('app', `${label}: toujours en cours`, {
        depuis: `${Math.round((performance.now() - t0) / 1000)} s`,
        enAttente: waiting,
      })
    }, 120_000)
    try {
      return await task()
    } finally {
      clearInterval(slow)
      active = false
      activeLabel = null
      notify()
    }
  })
  // La queue suit le résultat sans jamais rejeter, sinon une seule erreur
  // casserait la chaîne pour tous les travaux suivants.
  tail = result.catch(() => {})
  return result
}
