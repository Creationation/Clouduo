/**
 * Effacer du téléphone les fichiers d'un envoi terminé.
 *
 * Seuls les fichiers RÉUSSIS (envoyés ou déjà présents) comptent, et chacun
 * passe par les mêmes vérifications que « Libérer de l'espace » : empreinte
 * relue sur le téléphone, original présent dans le cloud à la bonne taille,
 * fenêtre de confirmation d'Android, corbeille 30 jours.
 */
import { askGalleryAccess, galleryState, matchesForUpload, trashVerified, type CleanReport } from './gallery'
import { setTaskMeta, type Task } from './tasks'

export type CleanOutcome =
  | { kind: 'done'; report: CleanReport }
  | { kind: 'none' } // aucun de ces fichiers n'est (plus) dans la galerie
  | { kind: 'blocked'; reason: 'web' | 'too-old' | 'unsupported' | 'denied' }

export async function cleanTaskFromPhone(task: Task): Promise<CleanOutcome> {
  let state = await galleryState()
  if (state === 'denied') state = await askGalleryAccess()
  if (state === 'web' || state === 'too-old' || state === 'unsupported' || state === 'denied') {
    return { kind: 'blocked', reason: state }
  }
  const sent = task.items
    .filter((i) => (i.status === 'done' || i.status === 'dedup') && i.hash)
    .map((i) => ({ name: i.name, size: i.size, hash: i.hash as string }))
  const matches = await matchesForUpload(sent)
  if (!matches.length) {
    await setTaskMeta(task.id, { cleanAsked: true, cleaned: { at: Date.now(), trashed: 0, rejected: 0, bytes: 0 } })
    return { kind: 'none' }
  }
  const report = await trashVerified(matches)
  await setTaskMeta(task.id, {
    cleanAsked: true,
    cleaned: {
      at: Date.now(),
      trashed: report.trashed.length,
      rejected: report.rejected.length,
      bytes: report.bytes,
    },
  })
  return { kind: 'done', report }
}
