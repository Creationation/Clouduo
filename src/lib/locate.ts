/**
 * « Retrouver dans BubuCloud »
 *
 * Depuis Envois, Reçus ou Tâches : on emmène la personne à l'endroit exact
 * où le fichier est rangé (bon espace, bon dossier), la page défile en
 * douceur jusqu'à lui, et il s'illumine jusqu'à ce qu'on le touche.
 *
 * La cible voyage dans l'état de navigation : la galerie la lit en arrivant,
 * ouvre le bon dossier, attend son chargement, puis fait le reste.
 */
import { useNavigate } from 'react-router-dom'
import { supabase } from './supabase'
import type { FileKind, FileRow, Scope } from './types'

export interface LocateTarget {
  id: string
  scope: Scope
  folderId: string | null
  kind: FileKind
}

export function locatePath(f: { scope: Scope; kind: FileKind }) {
  if (f.kind === 'other') return f.scope === 'shared' ? '/shared/docs' : '/docs'
  return f.scope === 'shared' ? '/shared' : '/'
}

export function useLocate() {
  const nav = useNavigate()
  return (f: Pick<FileRow, 'id' | 'scope' | 'folder_id' | 'kind'>) => {
    const target: LocateTarget = { id: f.id, scope: f.scope, folderId: f.folder_id, kind: f.kind }
    nav(locatePath(f), { state: { locate: target } })
  }
}

/** Chemin des dossiers, de la racine jusqu'au dossier donné. */
export async function folderPath(folderId: string | null): Promise<{ id: string; name: string }[]> {
  const chain: { id: string; name: string }[] = []
  let cur = folderId
  for (let guard = 0; cur && guard < 20; guard++) {
    const { data } = await supabase
      .from('folders')
      .select('id, name, parent_id')
      .eq('id', cur)
      .maybeSingle()
    if (!data) break
    chain.unshift({ id: data.id as string, name: data.name as string })
    cur = (data.parent_id as string | null) ?? null
  }
  return chain
}

/** Charge la ligne d'un fichier (pour retrouver depuis un simple id). */
export async function fileRow(id: string): Promise<FileRow | null> {
  const { data } = await supabase.from('files').select('*').eq('id', id).maybeSingle()
  return (data as FileRow | null) ?? null
}
