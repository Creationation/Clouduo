/**
 * Appui long fiable sur téléphone.
 *
 * Sur un vrai Android, garder le doigt sur une photo déclenche les gestes du
 * navigateur (glisser l'image, menu de l'image) qui envoient `pointercancel`.
 * L'ancien code prenait ce signal pour « le doigt est parti » et annulait la
 * sélection : on voyait la vignette bouger, puis rien. Sur ordinateur, la
 * souris n'envoie jamais ce signal, d'où « ça marche sur le site ».
 *
 * Ici :
 *  - on suit les événements tactiles (touchstart / touchmove / touchend) en
 *    plus de la souris, et `pointercancel` n'annule plus rien ;
 *  - seul un vrai déplacement du doigt (au-delà de 12 px, un défilement)
 *    annule ;
 *  - le menu contextuel du navigateur (appui long natif) déclenche AUSSI la
 *    sélection, au cas où il arrive avant notre minuteur ;
 *  - le clic qui suit l'appui long est ignoré une seule fois, et cette
 *    consigne expire seule (le navigateur n'envoie pas toujours ce clic).
 */
import { useRef } from 'react'

const DELAY = 420
const SLOP = 12

export function useLongPress() {
  const timer = useRef<number | null>(null)
  const start = useRef<{ x: number; y: number } | null>(null)
  const fired = useRef(false)
  const swallowUntil = useRef(0)

  const cancel = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    start.current = null
  }

  const trigger = (onLong: () => void) => {
    if (fired.current) return
    fired.current = true
    cancel()
    swallowUntil.current = Date.now() + 700
    navigator.vibrate?.(12)
    onLong()
  }

  const begin = (x: number, y: number, onLong: () => void) => {
    cancel()
    fired.current = false
    start.current = { x, y }
    timer.current = window.setTimeout(() => trigger(onLong), DELAY)
  }

  const move = (x: number, y: number) => {
    const s = start.current
    if (s && (Math.abs(x - s.x) > SLOP || Math.abs(y - s.y) > SLOP)) cancel()
  }

  /** À étaler sur l'élément qui reçoit l'appui long. */
  const bind = (onLong: () => void) => ({
    onTouchStart: (e: React.TouchEvent) => {
      const t = e.touches[0]
      if (t) begin(t.clientX, t.clientY, onLong)
    },
    onTouchMove: (e: React.TouchEvent) => {
      const t = e.touches[0]
      if (t) move(t.clientX, t.clientY)
    },
    onTouchEnd: cancel,
    onMouseDown: (e: React.MouseEvent) => {
      if (e.button === 0) begin(e.clientX, e.clientY, onLong)
    },
    onMouseMove: (e: React.MouseEvent) => move(e.clientX, e.clientY),
    onMouseUp: cancel,
    onMouseLeave: cancel,
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault()
      // Appui long natif d'Android : c'est aussi une demande de sélection.
      if (start.current || 'ontouchstart' in window) trigger(onLong)
    },
  })

  /** Vrai si ce clic suit un appui long (à ignorer). */
  const consumed = (): boolean => {
    if (Date.now() < swallowUntil.current) {
      swallowUntil.current = 0
      return true
    }
    return false
  }

  return { bind, consumed }
}
