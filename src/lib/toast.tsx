import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { logger } from './log'

export type ToastKind = 'info' | 'success' | 'warning' | 'error'

export interface ToastAction {
  label: string
  run: () => void
}

interface Toast {
  id: number
  kind: ToastKind
  message: string
  action?: ToastAction
}

interface ToastApi {
  show: (message: string, kind?: ToastKind, ms?: number, action?: ToastAction) => void
}

const ToastContext = createContext<ToastApi>({ show: () => {} })

const DEFAULT_MS = 5000
const MAX_VISIBLE = 2

/**
 * Canal pour signaler une erreur depuis du code hors React. Elle va au
 * journal, pas à l'écran.
 */
const CHANNEL = 'clouduo:toast'
export function reportError(message: string) {
  window.dispatchEvent(new CustomEvent(CHANNEL, { detail: message }))
}

/**
 * Bandeaux d'information.
 *
 * Ils sont réservés à ce que la personne doit savoir MAINTENANT (un envoi
 * abandonné, une action réussie). Tout le reste, erreurs JavaScript, promesses
 * rejetées, requêtes lentes, va au journal (écran /logs). Avant, chaque
 * erreur technique devenait un bandeau rouge : pendant un lot de photos,
 * l'écran s'en couvrait alors que l'envoi, lui, se passait souvent bien.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const nextId = useRef(1)
  const lastError = useRef(0)

  const show = useCallback(
    (message: string, kind: ToastKind = 'info', ms = DEFAULT_MS, action?: ToastAction) => {
      logger.debug('ui', `bandeau ${kind}: ${message}`)
      // Pas plus d'un bandeau d'erreur toutes les 4 s : le reste est au journal.
      if (kind === 'error') {
        const now = Date.now()
        if (now - lastError.current < 4000) return
        lastError.current = now
      }
      const id = nextId.current++
      setToasts((prev) => {
        if (prev.some((t) => t.message === message)) return prev
        return [...prev, { id, kind, message, action }].slice(-MAX_VISIBLE)
      })
      window.setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), ms)
    },
    [],
  )

  useEffect(() => {
    const onCustom = (e: Event) => logger.error('app', (e as CustomEvent<string>).detail)
    window.addEventListener(CHANNEL, onCustom)
    return () => window.removeEventListener(CHANNEL, onCustom)
  }, [])

  const close = (id: number) => setToasts((prev) => prev.filter((x) => x.id !== id))

  return (
    <ToastContext.Provider value={{ show }}>
      {children}
      {/* Au-dessus de la barre du bas, sous les dialogues (z-50). */}
      <div className="pointer-events-none fixed inset-x-0 bottom-24 z-[45] flex flex-col items-center gap-2 px-4 md:bottom-6">
        {toasts.map((t) => (
          <div
            key={t.id}
            role="status"
            className={`toast toast-${t.kind} pointer-events-auto flex w-full max-w-sm items-center gap-3 rounded-2xl px-4 py-3 text-sm font-semibold`}
            onClick={() => close(t.id)}
          >
            <span className="toast-dot" aria-hidden />
            <span className="min-w-0 flex-1">{t.message}</span>
            {t.action && (
              <button
                onClick={(e) => {
                  e.stopPropagation()
                  close(t.id)
                  t.action!.run()
                }}
                className="shrink-0 rounded-full bg-[var(--color-accent)] px-3 py-1 text-xs font-bold text-white"
              >
                {t.action.label}
              </button>
            )}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  )
}

// eslint-disable-next-line react-refresh/only-export-components
export function useToast() {
  return useContext(ToastContext)
}
