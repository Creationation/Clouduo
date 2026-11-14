/**
 * Mode démo, UNIQUEMENT en développement local.
 *
 * Ouvre l'app connectée avec de fausses données (photos d'exemple, dossiers,
 * envois reçus) sans toucher à aucun compte ni à la base : toutes les
 * requêtes Supabase sont interceptées et reçoivent une réponse inventée.
 * Sert à travailler le design écran par écran.
 *
 * Activation : http://localhost:5173/?demo  (désactivation : ?demo=off).
 * Absent du site en ligne : import.meta.env.DEV vaut false au build.
 */

const KEY = 'bubucloud:demo'

const REF = (import.meta.env.VITE_SUPABASE_URL as string).match(/https:\/\/([^.]+)/)?.[1]
const AUTH = `sb-${REF}-auth-token`
// La vraie session est mise de côté pendant la démo, puis rendue en sortant.
const SAVED = 'bubucloud:demo-saved-session'

function readFlag(): boolean {
  if (!import.meta.env.DEV) return false
  try {
    const p = new URLSearchParams(window.location.search)
    if (p.has('demo')) {
      if (p.get('demo') === 'off') {
        if (localStorage.getItem(KEY) === '1') {
          const real = localStorage.getItem(SAVED)
          if (real) localStorage.setItem(AUTH, real)
          else localStorage.removeItem(AUTH)
          localStorage.removeItem(SAVED)
        }
        localStorage.removeItem(KEY)
      } else if (localStorage.getItem(KEY) !== '1') {
        const real = localStorage.getItem(AUTH)
        if (real) localStorage.setItem(SAVED, real)
        localStorage.setItem(KEY, '1')
      }
    }
    return localStorage.getItem(KEY) === '1'
  } catch {
    return false
  }
}

export const demoActive = readFlag()

const ME = '00000000-0000-4000-8000-00000000d1e9'
const HER = '00000000-0000-4000-8000-0000000000e5'

const b64 = (o: unknown) =>
  btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')

/** Pose une fausse session avant la création du client Supabase. */
export function seedDemoSession() {
  if (!demoActive || !REF) return
  const exp = Math.floor(Date.now() / 1000) + 30 * 86400
  const token = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: ME, exp, role: 'authenticated' })}.demo`
  const user = { id: ME, aud: 'authenticated', role: 'authenticated', email: 'demo@local', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' }
  localStorage.setItem(
    AUTH,
    JSON.stringify({ access_token: token, refresh_token: 'demo', expires_in: 2592000, expires_at: exp, token_type: 'bearer', user }),
  )
}

// --- Données inventées ------------------------------------------------------

const day = (d: number, h = 12) => new Date(Date.now() - d * 86400000 - (12 - h) * 3600000).toISOString()

let n = 0
function file(over: Partial<Record<string, unknown>>): Record<string, unknown> {
  n++
  return {
    id: `f${n}`,
    owner_id: ME,
    folder_id: null,
    scope: 'personal',
    name: `IMG_20261${String(n).padStart(3, '0')}.jpg`,
    mime_type: 'image/jpeg',
    kind: 'photo',
    size_bytes: 2_400_000 + n * 91_000,
    r2_key: `demo/${n}`,
    thumb_key: `thumb/${n}`,
    width: 3000,
    height: 4000,
    duration_seconds: null,
    content_hash: `h${n}`,
    transferred_from: null,
    taken_at: day(0),
    created_at: day(0),
    deleted_at: null,
    ...over,
    // La date d'arrivée suit la date de prise de vue (jours variés en démo).
    ...(over.taken_at && !over.created_at ? { created_at: over.taken_at } : {}),
    // Un fichier sur trois « reçu de Vesna » (section Déjà reçus).
    ...(n % 3 === 0 && !over.scope ? { transferred_from: HER } : {}),
  }
}

const FILES: Record<string, unknown>[] = []
const plan: [number, number][] = [[0, 7], [1, 5], [3, 9], [8, 4], [21, 6]]
for (const [d, count] of plan) {
  for (let i = 0; i < count; i++) {
    const video = (i + d) % 5 === 2
    FILES.push(
      file({
        taken_at: day(d, 9 + i),
        kind: video ? 'video' : 'photo',
        mime_type: video ? 'video/mp4' : 'image/jpeg',
        ...(video ? { name: `VID_${d}${i}.mp4` } : {}),
        duration_seconds: video ? 14 + i * 7 : null,
      }),
    )
  }
}
for (let i = 0; i < 8; i++) FILES.push(file({ scope: 'shared', owner_id: i % 2 ? HER : ME, taken_at: day(i % 3, 10 + i) }))
const docs = ['Contrat bail 2026.pdf', 'Assurance voyage.pdf', 'Budget maison.xlsx', 'Liste courses.docx', 'Billets avion.pdf', 'Photos mariage.zip']
docs.forEach((name, i) =>
  FILES.push(file({ kind: 'other', mime_type: 'application/octet-stream', name, thumb_key: null, taken_at: day(i * 2), size_bytes: 180_000 * (i + 1) })),
)
const TRASHED = [file({ deleted_at: day(1), taken_at: day(40) }), file({ deleted_at: day(2), taken_at: day(41) })]

const FOLDERS = [
  { id: 'd1', owner_id: ME, parent_id: null, name: 'Vacances Thaïlande', scope: 'personal', created_at: day(30) },
  { id: 'd2', owner_id: ME, parent_id: null, name: 'Anniversaire Vesna', scope: 'personal', created_at: day(60) },
  { id: 'd3', owner_id: ME, parent_id: null, name: 'Captures', scope: 'personal', created_at: day(90) },
]

const PROFILES = [
  { id: ME, display_name: 'Diego', avatar_url: null, role: 'owner', lang: 'fr', created_at: day(200) },
  { id: HER, display_name: 'Vesna', avatar_url: null, role: 'member', lang: 'de', created_at: day(200) },
]

const INBOX = [0, 1, 2, 3].map((i) => {
  // Les deux premiers : contenu que j'ai déjà (démo des doublons).
  const f = file({ owner_id: HER, taken_at: day(0, 8 + i), ...(i < 2 ? { content_hash: FILES[i + 2].content_hash } : {}) })
  return {
    id: `t${i}`,
    file_id: f.id,
    from_user: HER,
    to_user: ME,
    note: 'Les photos de ce midi ☀️',
    status: 'pending',
    created_at: day(0, 13),
    resolved_at: null,
    batch_id: 'b1',
    file: f,
    sender: { display_name: 'Vesna' },
  }
})

// Deux tâches d'exemple (une réussie, une avec échec et image perdue).
export async function seedDemoTasks() {
  if (!demoActive) return
  const { listTasks, createTask } = await import('./tasks')
  if ((await listTasks()).length) return
  const ok = FILES.slice(0, 9).map((f, i) => ({
    qid: `dq${i}`,
    name: String(f.name),
    size: Number(f.size_bytes),
    kind: String(f.kind),
    status: (i === 4 ? 'dedup' : 'done') as 'done' | 'dedup',
    fileId: String(f.id),
  }))
  await createTask('upload', ok, 'personal')
  await createTask('upload', [
    ...FILES.slice(9, 13).map((f, i) => ({
      qid: `dr${i}`,
      name: String(f.name),
      size: Number(f.size_bytes),
      status: 'done' as const,
      fileId: String(f.id),
    })),
    { qid: 'dr8', name: 'IMG_perdue.jpg', size: 3_100_000, status: 'done' as const, fileId: 'disparu' },
    { qid: 'dr9', name: 'VID_trop_long.mp4', size: 410_000_000, status: 'error' as const, error: 'réseau' },
  ], 'send')
}

const SENT = FILES.slice(0, 11).map((f, i) => ({
  id: `s${i}`,
  file_id: f.id,
  from_user: ME,
  to_user: HER,
  note: i < 7 ? 'Souvenirs du week-end 💛' : null,
  status: i < 7 ? (i === 2 || i === 5 ? 'declined' : i === 6 ? 'pending' : 'accepted') : 'pending',
  created_at: day(i < 7 ? 1 : 3, 18),
  resolved_at: null,
  batch_id: i < 7 ? 'sb1' : 'sb2',
  file: i === 9 ? null : f,
  recipient: { display_name: 'Vesna' },
}))

// Faux cloud pour le test « Libérer de l'espace » sur émulateur :
// public/demo-cloud (hors Git) contient des copies exactes ou piégées des
// photos poussées dans la galerie de l'émulateur.
let emuLoaded: Promise<void> | null = null
function loadEmu() {
  if (!emuLoaded) {
    emuLoaded = fetch('/demo-cloud/manifest.json')
      .then((r) => (r.ok ? r.json() : []))
      .then((list: { name: string; size: number; hash: string }[]) => {
        for (const m of list) {
          FILES.push(
            file({
              name: m.name,
              size_bytes: m.size,
              content_hash: m.hash,
              r2_key: `emu/${m.name}`,
              thumb_key: `emu/${m.name}`,
              taken_at: day(30),
            }),
          )
        }
      })
      .catch(() => {})
  }
  return emuLoaded
}

// --- Interception -----------------------------------------------------------

const ok = (body: unknown, headers: Record<string, string> = {}, status = 200) =>
  new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })

function filterFiles(q: URLSearchParams): Record<string, unknown>[] {
  let rows = q.get('deleted_at')?.startsWith('not.') ? TRASHED : FILES
  for (const [k, v] of q) {
    if (['select', 'order', 'limit', 'deleted_at'].includes(k)) continue
    if (v.startsWith('eq.')) rows = rows.filter((r) => String(r[k]) === v.slice(3))
    else if (v === 'is.null') rows = rows.filter((r) => r[k] == null)
    else if (v === 'not.is.null') rows = rows.filter((r) => r[k] != null)
    else if (v.startsWith('in.(')) {
      const set = v.slice(4, -1).split(',').map((s) => s.replace(/"/g, ''))
      rows = rows.filter((r) => set.includes(String(r[k])))
    }
  }
  // Un seul fichier en lecture (.single())
  return rows
}

export async function demoFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
  const path = url.pathname
  const method = (init?.method ?? 'GET').toUpperCase()
  const q = url.searchParams
  await new Promise((r) => setTimeout(r, 120))

  if (path.startsWith('/auth/v1/user')) return ok({ id: ME, aud: 'authenticated', role: 'authenticated', email: 'demo@local' })
  if (path.startsWith('/auth/')) return ok({})

  if (path.startsWith('/functions/v1/sign-download')) {
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    const emu = (k: string) => `${window.location.origin}/demo-cloud/${k.slice(4)}`
    if (Array.isArray(body.keys) && body.keys.some((k: string) => k.startsWith('emu/'))) {
      return ok({
        urls: Object.fromEntries(
          body.keys.map((k: string) => [k, k.startsWith('emu/') ? emu(k) : `/demo/${Number(k.replace(/\D/g, '') || 0) % 24}.jpg`]),
        ),
      })
    }
    if (typeof body.key === 'string' && body.key.startsWith('emu/')) return ok({ url: emu(body.key) })
    // Photos d'exemple locales (public/demo, hors Git).
    const img = (k: string) => `/demo/${Number(k.replace(/\D/g, '') || 0) % 24}.jpg`
    if (Array.isArray(body.keys)) return ok({ urls: Object.fromEntries(body.keys.map((k: string) => [k, img(k)])) })
    return ok({ url: img(String(body.key ?? '1')) })
  }
  if (path.startsWith('/functions/')) return ok({ ok: true })

  const rest = path.replace('/rest/v1/', '')
  const isRpc = rest.startsWith('rpc/')
  if (!isRpc && method !== 'GET' && method !== 'HEAD') return ok(null, {}, 201)

  if (rest === 'profiles') return ok(PROFILES)
  if (rest === 'folders') {
    const parent = q.get('parent_id')
    const scope = q.get('scope')?.slice(3)
    return ok(FOLDERS.filter((f) => (!scope || f.scope === scope) && (parent ? parent === 'is.null' : true)))
  }
  if (rest === 'files') {
    await loadEmu()
    const rows = filterFiles(q)
    const single = new Headers(init?.headers).get('Accept')?.includes('vnd.pgrst.object')
    return ok(single ? (rows[0] ?? null) : rows)
  }
  if (rest === 'transfers') {
    if (method === 'HEAD') return ok(null, { 'Content-Range': `0-3/${INBOX.length}` })
    if (q.get('from_user')) return ok(SENT)
    return ok(INBOX)
  }
  if (rest === 'rpc/recipient_has') {
    // Vesna « a déjà » quelques-uns de mes fichiers (démo).
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    const theirs = new Set([FILES[2].content_hash, FILES[6].content_hash, FILES[8].content_hash])
    return ok((body.p_hashes ?? []).filter((h: string) => theirs.has(h)))
  }
  if (rest === 'rpc/get_storage_stats') {
    return ok({
      mine: { bytes: 48.2e9, count: 6210 },
      shared: { bytes: 12.7e9, count: 1840 },
      trash: { bytes: 0.9e9, count: 37 },
      physical_total: { bytes: 61.8e9, count: 8087 },
      per_user: [
        { id: ME, display_name: 'Diego', personal_bytes: 31.4e9, personal_count: 3920 },
        { id: HER, display_name: 'Vesna', personal_bytes: 16.8e9, personal_count: 2290 },
      ],
    })
  }
  return ok([])
}
