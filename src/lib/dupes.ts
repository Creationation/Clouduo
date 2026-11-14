/**
 * Doublons entre les deux personnes.
 *
 * - Côté expéditeur : `recipientHas` demande à la base quelles empreintes
 *   le destinataire possède déjà (perso ou Commun). Ces fichiers ne sont pas
 *   renvoyés, et l'expéditeur est prévenu.
 * - Côté destinataire : `myCopies` retrouve, pour un fichier proposé, ma
 *   propre copie (ou celle du Commun), pour la montrer et la retrouver.
 *
 * L'empreinte (sha-256 du contenu) fait foi : même photo renommée, c'est la
 * même photo.
 */
import { supabase } from './supabase'
import { logger } from './log'
import type { FileRow } from './types'

const CHUNK = 200

export async function recipientHas(toUser: string, hashes: (string | null | undefined)[]): Promise<Set<string>> {
  const list = [...new Set(hashes.filter(Boolean) as string[])]
  const out = new Set<string>()
  for (let i = 0; i < list.length; i += CHUNK) {
    const { data, error } = await supabase.rpc('recipient_has', {
      p_to: toUser,
      p_hashes: list.slice(i, i + CHUNK),
    })
    if (error) {
      // Fonction absente (base pas encore à jour) : on n'empêche rien.
      logger.warn('app', 'vérification des doublons indisponible', { err: error.message })
      return out
    }
    for (const r of (data ?? []) as unknown[]) {
      const h = typeof r === 'string' ? r : (r as { recipient_has?: string }).recipient_has
      if (h) out.add(h)
    }
  }
  return out
}

/** Mes copies (ou celles du Commun) de ces empreintes : hash -> fichier. */
export async function myCopies(hashes: (string | null | undefined)[]): Promise<Map<string, FileRow>> {
  const list = [...new Set(hashes.filter(Boolean) as string[])]
  const out = new Map<string, FileRow>()
  if (!list.length) return out
  const { data: s } = await supabase.auth.getSession()
  const me = s.session?.user.id
  if (!me) return out
  for (let i = 0; i < list.length; i += 80) {
    const { data } = await supabase
      .from('files')
      .select('*')
      .in('content_hash', list.slice(i, i + 80))
      .is('deleted_at', null)
    for (const r of (data ?? []) as FileRow[]) {
      // Le fichier proposé lui-même est lisible pendant l'attente : ce n'est
      // pas « ma » copie. Seuls comptent mes fichiers et ceux du Commun.
      if (r.owner_id !== me && r.scope !== 'shared') continue
      const prev = out.get(r.content_hash as string)
      // On préfère ma copie perso à celle du Commun.
      if (!prev || (prev.owner_id !== me && r.owner_id === me)) out.set(r.content_hash as string, r)
    }
  }
  return out
}
