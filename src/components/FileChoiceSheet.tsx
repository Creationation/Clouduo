import type { ReactNode } from 'react'
import BottomSheet, { SheetButton } from './BottomSheet'
import { EmojiTile, type Tint } from './PageHeader'
import { useI18n } from '../lib/i18n'
import { useLocate } from '../lib/locate'
import type { FileRow } from '../lib/types'

export interface ExtraChoice {
  emoji: string
  tint: Tint
  label: ReactNode
  danger?: boolean
  run: () => void
}

/**
 * Le petit menu qui s'ouvre quand on touche un fichier dans Envois, Reçus ou
 * Tâches : le voir, le retrouver à sa place dans BubuCloud, et les actions
 * propres à l'écran (renvoyer, reprendre, accepter...).
 */
export default function FileChoiceSheet({
  file,
  name,
  onClose,
  onView,
  canLocate = true,
  extra = [],
  hint,
}: {
  /** Le fichier (null : menu fermé). */
  file: FileRow | null
  /** Nom affiché si la ligne n'est pas lisible. */
  name?: string
  onClose: () => void
  onView?: () => void
  canLocate?: boolean
  extra?: ExtraChoice[]
  hint?: ReactNode
}) {
  const { t } = useI18n()
  const locate = useLocate()
  const open = !!file || !!name
  return (
    <BottomSheet open={open} onClose={onClose} title={file?.name ?? name}>
      {onView && (
        <SheetButton
          onClick={() => {
            onClose()
            onView()
          }}
        >
          <EmojiTile emoji="👁️" tint="blue" /> {t('choice.view')}
        </SheetButton>
      )}
      {file && canLocate && !file.deleted_at && (
        <SheetButton
          onClick={() => {
            onClose()
            // Laisser la feuille se refermer avant de partir : pas de saut.
            window.setTimeout(() => locate(file), 180)
          }}
        >
          <EmojiTile emoji="📍" tint="violet" />
          <span className="flex-1">
            {t('choice.locate')}
            <span className="block text-xs font-medium text-[var(--color-muted)]">
              {t('choice.locateHint')}
            </span>
          </span>
        </SheetButton>
      )}
      {extra.map((x, i) => (
        <SheetButton
          key={i}
          danger={x.danger}
          onClick={() => {
            onClose()
            x.run()
          }}
        >
          <EmojiTile emoji={x.emoji} tint={x.tint} /> {x.label}
        </SheetButton>
      ))}
      {file?.deleted_at && (
        <p className="px-4 py-3 text-sm font-medium text-[var(--color-muted)]">🗑️ {t('choice.inTrash')}</p>
      )}
      {hint && <p className="px-4 py-3 text-xs font-medium text-[var(--color-muted)]">{hint}</p>}
    </BottomSheet>
  )
}
