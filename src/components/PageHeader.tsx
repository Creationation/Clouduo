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
 * En-tête de chaque écran.
 *
 * Les boutons (retour à gauche, actions à droite) ont leur propre ligne en
 * haut ; le titre vient dessous, ENTIER et centré. Avant, titre et boutons
 * partageaient la même ligne et sur téléphone le titre était coupé
 * (« Mes fichi… »). Un titre long passe à la ligne au lieu d'être tronqué.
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
    <header className="page-header" data-emoji={emoji} data-tint={tint}>
      {(left || right) && (
        <div className="page-toolbar">
          <div className="flex min-w-0 items-center gap-2">{left}</div>
          <div className="flex shrink-0 items-center gap-2">{right}</div>
        </div>
      )}
      <div className="page-titles">
        <h1 className="large-title">{title}</h1>
        {sub && <p className="page-sub">{sub}</p>}
      </div>
    </header>
  )
}
