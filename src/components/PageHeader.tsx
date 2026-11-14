import type { ReactNode } from 'react'

export type Tint = 'blue' | 'violet' | 'pink' | 'peach' | 'mint' | 'yellow' | 'red' | 'gray'

/** Emoji posé dans une tuile de couleur, comme les icônes des Réglages iOS. */
export function EmojiTile({
  emoji,
  tint = 'gray',
  size = '',
  className = '',
}: {
  emoji: string
  tint?: Tint
  size?: '' | 'lg' | 'xl'
  className?: string
}) {
  return (
    <span className={`emoji-tile ${size} tint-${tint} ${className}`} aria-hidden>
      {emoji}
    </span>
  )
}

/**
 * Grand titre façon iOS : emoji en tuile, titre extra-gras, sous-titre
 * discret, actions à droite. Le même en-tête sur tous les écrans, c'est ce
 * qui donne l'impression d'une seule app et non d'écrans cousus ensemble.
 */
export default function PageHeader({
  emoji,
  tint,
  title,
  sub,
  right,
  left,
}: {
  emoji?: string
  tint?: Tint
  title: ReactNode
  sub?: ReactNode
  right?: ReactNode
  left?: ReactNode
}) {
  return (
    <header className="mb-5 flex items-end gap-3 pt-4" data-emoji={emoji} data-tint={tint}>
      {left}
      <div className="min-w-0 flex-1">
        <h1 className="large-title truncate">{title}</h1>
        {sub && <p className="page-sub truncate">{sub}</p>}
      </div>
      {right && <div className="mb-1 flex shrink-0 items-center gap-2">{right}</div>}
    </header>
  )
}
