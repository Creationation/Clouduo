/**
 * Centre de tâches : l'historique des envois et des enregistrements.
 *
 * Tout reste SUR L'APPAREIL (IndexedDB à part, `bubucloud-tasks`) : zéro
 * octet dans Supabase, dont le plan gratuit est limité. Une tâche ne garde
 * que l'essentiel par fichier (nom, taille, état, identifiant cloud), soit
 * une centaine d'octets : mille fichiers tiennent dans 100 Ko.
 * Conservation : 60 tâches et 30 jours au plus, purgé tout seul.
 *
 * Les miniatures ne sont jamais copiées ici : l'écran les redemande au
 * stockage Cloudflare, là où elles sont déjà.
 */
import { openDB, type IDBPDatabase } from 'idb'

export type TaskKind = 'upload' | 'export'
export type TaskItemStatus = 'pending' | 'done' | 'dedup' | 'error' | 'removed'

export interface TaskItem {
  /** id de l'élément de file (envoi) ou de l'enregistrement */
  qid: string
  name: string
  size: number
  kind?: string
  status: TaskItemStatus
  fileId?: string
  error?: string
  /** empreinte du contenu (pour retrouver le fichier sur le téléphone) */
  hash?: string
}

export interface Task {
  id: string
  kind: TaskKind
  createdAt: number
  updatedAt: number
  /** destination : 'personal' | 'shared' | 'send' */
  dest?: string
  /** pour reprendre un envoi exactement comme la première fois */
  folderId?: string | null
  note?: string
  /** quand le dernier fichier a fini (réussi ou non) */
  finishedAt?: number
  /** « Effacer du téléphone après l'envoi » demandé à l'envoi */
  cleanAfter?: boolean
  /** proposition déjà faite (acceptée ou « plus tard ») */
  cleanAsked?: boolean
  /** bilan de l'effacement sur le téléphone */
  cleaned?: { at: number; trashed: number; rejected: number; bytes: number }
  items: TaskItem[]
}

const MAX_TASKS = 60
const MAX_AGE = 30 * 86400 * 1000

let dbp: Promise<IDBPDatabase> | null = null
function db() {
  if (!dbp) {
    dbp = openDB('bubucloud-tasks', 1, {
      upgrade(d) {
        d.createObjectStore('tasks', { keyPath: 'id' })
      },
    })
  }
  return dbp
}

const cache = new Map<string, Task>()
const index = new Map<string, string>() // qid -> taskId
const dirty = new Set<string>()
let loaded: Promise<void> | null = null
let flushTimer: number | null = null
const listeners = new Set<() => void>()
let version = 0

function emit() {
  version++
  listeners.forEach((l) => l())
}
export function onTasks(cb: () => void) {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}
export function tasksVersion() {
  return version
}

function load() {
  if (!loaded) {
    loaded = (async () => {
      try {
        const all = (await (await db()).getAll('tasks')) as Task[]
        const now = Date.now()
        const keep = all
          .filter((t) => now - t.updatedAt < MAX_AGE)
          .sort((a, b) => b.createdAt - a.createdAt)
          .slice(0, MAX_TASKS)
        const keepIds = new Set(keep.map((t) => t.id))
        for (const t of keep) {
          cache.set(t.id, t)
          for (const it of t.items) index.set(it.qid, t.id)
        }
        const d = await db()
        for (const t of all) if (!keepIds.has(t.id)) await d.delete('tasks', t.id)
      } catch {
        /* historique indisponible : on continue sans */
      }
      emit()
    })()
  }
  return loaded
}

function scheduleFlush(id: string) {
  dirty.add(id)
  // Écritures groupées : une tâche de 500 fichiers ne doit pas être
  // réécrite 500 fois de suite.
  if (flushTimer !== null) return
  flushTimer = window.setTimeout(async () => {
    flushTimer = null
    const ids = [...dirty]
    dirty.clear()
    try {
      const d = await db()
      const tx = d.transaction('tasks', 'readwrite')
      for (const tid of ids) {
        const t = cache.get(tid)
        if (t) tx.store.put(t)
      }
      await tx.done
    } catch {
      /* rien */
    }
  }, 1500)
}

export async function createTask(
  kind: TaskKind,
  items: TaskItem[],
  dest?: string,
  extra?: { folderId?: string | null; note?: string; cleanAfter?: boolean },
) {
  await load()
  if (!items.length) return
  const t: Task = {
    id: crypto.randomUUID(),
    kind,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    dest,
    folderId: extra?.folderId ?? null,
    note: extra?.note,
    cleanAfter: extra?.cleanAfter,
    items,
  }
  cache.set(t.id, t)
  for (const it of items) index.set(it.qid, t.id)
  // Plafond : la plus ancienne part.
  const sorted = [...cache.values()].sort((a, b) => b.createdAt - a.createdAt)
  for (const old of sorted.slice(MAX_TASKS)) {
    cache.delete(old.id)
    void db().then((d) => d.delete('tasks', old.id)).catch(() => {})
  }
  scheduleFlush(t.id)
  emit()
}

/** Met à jour l'état d'un fichier dans sa tâche (appelé par les files). */
export function markTaskItem(qid: string, patch: Partial<TaskItem>) {
  void load().then(() => {
    const tid = index.get(qid)
    const t = tid ? cache.get(tid) : undefined
    const it = t?.items.find((i) => i.qid === qid)
    if (!t || !it) return
    Object.assign(it, patch)
    t.updatedAt = Date.now()
    // La tâche est finie quand plus rien n'attend ; une reprise la rouvre.
    t.finishedAt = t.items.some((i) => i.status === 'pending') ? undefined : Date.now()
    scheduleFlush(t.id)
    emit()
  })
}

export async function listTasks(): Promise<Task[]> {
  await load()
  return [...cache.values()].sort((a, b) => b.createdAt - a.createdAt)
}

export async function getTask(id: string): Promise<Task | undefined> {
  await load()
  return cache.get(id)
}

export async function deleteTask(id: string) {
  await load()
  const t = cache.get(id)
  if (!t) return
  cache.delete(id)
  for (const it of t.items) index.delete(it.qid)
  await (await db()).delete('tasks', id).catch(() => {})
  emit()
}

/** Met à jour les informations d'une tâche (effacement sur le téléphone). */
export async function setTaskMeta(id: string, patch: Partial<Pick<Task, 'cleanAsked' | 'cleaned'>>) {
  await load()
  const t = cache.get(id)
  if (!t) return
  Object.assign(t, patch)
  scheduleFlush(t.id)
  emit()
}

/** La tâche à laquelle appartient un élément de file (pour la reprise). */
export async function taskOf(qid: string): Promise<Task | undefined> {
  await load()
  const id = index.get(qid)
  return id ? cache.get(id) : undefined
}

export function taskCounts(t: Task) {
  let done = 0
  let error = 0
  let pending = 0
  let bytes = 0
  for (const it of t.items) {
    bytes += it.size
    if (it.status === 'done' || it.status === 'dedup') done++
    else if (it.status === 'error') error++
    else if (it.status === 'pending') pending++
  }
  return { done, error, pending, bytes, total: t.items.length }
}
