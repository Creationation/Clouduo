import type { ReactNode } from 'react'
import { useBackdropDismiss } from './overlay'
import Portal from './Portal'

export default function BottomSheet({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean
  onClose: () => void
  title?: string
  children: ReactNode
}) {
  if (!open) return null
  return (
    <Sheet onClose={onClose} title={title}>
      {children}
    </Sheet>
  )
}

// Contenu extrait dans son propre composant pour que le garde-fou du fond
// (voir useBackdropDismiss) reparte de zéro à chaque ouverture: il se règle au
// montage, et ce composant n'existe que pendant l'affichage.
function Sheet({
  onClose,
  title,
  children,
}: {
  onClose: () => void
  title?: string
  children: ReactNode
}) {
  const backdrop = useBackdropDismiss(onClose)
  return (
    <Portal>
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[var(--scrim)] backdrop-blur-[2px]"
      {...backdrop}
    >
      <div
        className="glass glass-menu sheet safe-bottom page-in w-full max-w-md px-3 pb-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="grabber" />
        {title && (
          <p className="truncate px-3 pb-3 pt-1 text-center text-sm font-bold">{title}</p>
        )}
        <div className="list-group flex flex-col">{children}</div>
      </div>
    </div>
    </Portal>
  )
}

export function SheetButton({
  onClick,
  danger,
  children,
}: {
  onClick: () => void
  danger?: boolean
  children: ReactNode
}) {
  return (
    <button
      onClick={onClick}
      className={`list-row ${danger ? 'text-[var(--color-danger)]' : ''}`}
    >
      {children}
    </button>
  )
}
