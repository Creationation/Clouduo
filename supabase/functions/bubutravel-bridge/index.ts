// Edge Function: bubutravel-bridge
// Pont BuBuTravel -> BubuCloud. Les photos de BuBuTravel (tickets de caisse, ...) sont
// rangees dans R2 EXACTEMENT comme un fichier BubuCloud : original + miniature webp,
// ligne `files` (empreinte SHA-256, dimensions, date), dans le dossier commun "BuBuTravel".
// La corbeille, la purge, les doublons et le comptage de references R2 de BubuCloud
// s'appliquent donc a ces fichiers sans rien changer ailleurs.
//
// Authentification : jeton de session BuBuTravel (verifie aupres de BuBuTravel),
// puis compte BubuCloud de meme e-mail. Aucun compte machine, aucun e-mail inconnu.
// Le fichier passe par cette fonction (photos de quelques Mo) : la CORS R2 reste
// limitee a l'app BubuCloud, rien n'est ouvert cote Cloudflare.
//
//   POST multipart  action=upload  file, thumb?, name?, width?, height?, taken_at?
//        -> { file_id, key, thumb_key, name, width, height, dedup }
//   POST json       { action: 'sign', keys: string[] }  -> { urls: { [key]: url } }
//   POST json       { action: 'remove', key }            -> { ok }  (corbeille BubuCloud, 30 j)
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand } from 'npm:@aws-sdk/client-s3@^3'
import { getSignedUrl } from 'npm:@aws-sdk/s3-request-presigner@^3'
import { r2Client, bucket, safeName } from '../_shared/r2.ts'
import { serviceClient } from '../_shared/auth.ts'
import { json, preflight } from '../_shared/cors.ts'

const FOLDER = 'BuBuTravel'
const MAX_BYTES = 25 * 1024 * 1024
const MAX_THUMB = 2 * 1024 * 1024
const EXPIRES = 12 * 3600 // les miniatures restent affichables toute une journee sans re-signer

type CloudUser = { id: string }

/** Jeton BuBuTravel -> compte BubuCloud de meme e-mail (ni machine, ni inconnu) */
async function cloudUserFrom(req: Request): Promise<CloudUser | null> {
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  if (!token) return null
  const btUrl = Deno.env.get('BT_SUPABASE_URL')
  const btKey = Deno.env.get('BT_ANON_KEY')
  if (!btUrl || !btKey) throw new Error('pont non configure (BT_SUPABASE_URL / BT_ANON_KEY)')
  const r = await fetch(`${btUrl.replace(/\/$/, '')}/auth/v1/user`, { headers: { apikey: btKey, Authorization: `Bearer ${token}` } })
  if (!r.ok) return null
  const bt = await r.json() as { email?: string; email_confirmed_at?: string | null }
  const email = (bt.email ?? '').trim().toLowerCase()
  if (!email || !bt.email_confirmed_at) return null

  const svc = serviceClient()
  const { data, error } = await svc.auth.admin.listUsers({ page: 1, perPage: 200 })
  if (error) throw error
  const u = data.users.find((x) => (x.email ?? '').toLowerCase() === email)
  if (!u) return null
  const { data: prof } = await svc.from('profiles').select('role').eq('id', u.id).maybeSingle()
  if (!prof || prof.role === 'machine') return null
  return { id: u.id }
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Dossier commun "BuBuTravel" (visible de Diego et Vesna dans BubuCloud), cree a la premiere photo */
async function folderId(owner: string): Promise<string> {
  const svc = serviceClient()
  const { data } = await svc.from('folders').select('id').eq('scope', 'shared').eq('name', FOLDER).is('parent_id', null).order('created_at').limit(1)
  if (data && data.length) return data[0].id
  const { data: made, error } = await svc.from('folders').insert({ owner_id: owner, name: FOLDER, scope: 'shared', parent_id: null }).select('id').single()
  if (error) throw error
  return made.id
}

/** Cles que ce compte a le droit de voir : fichiers non supprimes, a lui ou communs */
async function visibleKeys(user: CloudUser, keys: string[]): Promise<Set<string>> {
  const clean = keys.filter((k) => typeof k === 'string' && /^(originals|thumbs)\/[\w\-/.]+$/.test(k)).slice(0, 300)
  const ok = new Set<string>()
  if (!clean.length) return ok
  const list = clean.map((k) => `"${k}"`).join(',')
  const { data, error } = await serviceClient().from('files').select('r2_key, thumb_key, owner_id, scope')
    .is('deleted_at', null).or(`r2_key.in.(${list}),thumb_key.in.(${list})`)
  if (error) throw error
  for (const f of data ?? []) {
    if (f.scope !== 'shared' && f.owner_id !== user.id) continue
    if (f.r2_key) ok.add(f.r2_key)
    if (f.thumb_key) ok.add(f.thumb_key)
  }
  return ok
}

async function upload(user: CloudUser, form: FormData) {
  const file = form.get('file')
  if (!(file instanceof File)) return json({ error: 'fichier manquant' }, 400)
  if (file.size === 0 || file.size > MAX_BYTES) return json({ error: 'taille refusee' }, 413)
  const thumb = form.get('thumb')
  const bytes = new Uint8Array(await file.arrayBuffer())
  const hash = await sha256Hex(bytes)
  const name = String(form.get('name') || file.name || 'photo.jpg').slice(0, 200)
  const mime = file.type || 'application/octet-stream'
  const width = Number(form.get('width')) || null
  const height = Number(form.get('height')) || null
  const takenRaw = String(form.get('taken_at') || '')
  const taken_at = takenRaw && !isNaN(Date.parse(takenRaw)) ? new Date(takenRaw).toISOString() : new Date().toISOString()
  const svc = serviceClient()

  // meme regle de doublon que BubuCloud : meme contenu deja la (a soi ou commun) = on reutilise
  const { data: dup } = await svc.from('files').select('id, r2_key, thumb_key, name, mime_type, kind, size_bytes, width, height, duration_seconds, taken_at, owner_id, scope')
    .eq('content_hash', hash).is('deleted_at', null).limit(20)
  const shared = (dup ?? []).find((f) => f.scope === 'shared')
  if (shared) return json({ file_id: shared.id, key: shared.r2_key, thumb_key: shared.thumb_key, name: shared.name, width: shared.width, height: shared.height, dedup: true })
  const personal = (dup ?? []).find((f) => f.owner_id === user.id)
  if (personal) {
    // deja sauvegardee dans MON espace perso (sauvegarde du telephone) : comme copy_file de BubuCloud,
    // nouvelle ligne dans le Commun qui pointe sur le MEME objet R2 (cout nul) -> visible des deux dans le voyage
    const { data: copy, error } = await svc.from('files').insert({
      owner_id: user.id, folder_id: await folderId(user.id), scope: 'shared', name: personal.name, mime_type: personal.mime_type,
      kind: personal.kind, size_bytes: personal.size_bytes, r2_key: personal.r2_key, thumb_key: personal.thumb_key,
      width: personal.width, height: personal.height, duration_seconds: personal.duration_seconds, content_hash: hash, taken_at: personal.taken_at,
    }).select('id').single()
    if (error) throw error
    return json({ file_id: copy.id, key: personal.r2_key, thumb_key: personal.thumb_key, name: personal.name, width: personal.width, height: personal.height, dedup: true })
  }

  const s3 = r2Client(); const B = bucket()
  const uuid = crypto.randomUUID()
  const r2_key = `originals/${user.id}/${uuid}/${safeName(name)}`
  let thumb_key: string | null = null
  await s3.send(new PutObjectCommand({ Bucket: B, Key: r2_key, Body: bytes, ContentType: mime }))
  try {
    if (thumb instanceof File && thumb.size > 0 && thumb.size <= MAX_THUMB) {
      thumb_key = `thumbs/${user.id}/${uuid}.webp`
      await s3.send(new PutObjectCommand({ Bucket: B, Key: thumb_key, Body: new Uint8Array(await thumb.arrayBuffer()), ContentType: 'image/webp' }))
    }
    const { data: row, error } = await svc.from('files').insert({
      owner_id: user.id, folder_id: await folderId(user.id), scope: 'shared', name, mime_type: mime,
      kind: mime.startsWith('image/') ? 'photo' : mime.startsWith('video/') ? 'video' : 'other',
      size_bytes: bytes.byteLength, r2_key, thumb_key, width, height, content_hash: hash, taken_at,
    }).select('id').single()
    if (error) throw error
    return json({ file_id: row.id, key: r2_key, thumb_key, name, width, height, dedup: false })
  } catch (e) {
    // jamais d'objet orphelin dans R2 : sans ligne files, BubuCloud ne le verrait ni ne le purgerait
    await s3.send(new DeleteObjectCommand({ Bucket: B, Key: r2_key })).catch(() => undefined)
    if (thumb_key) await s3.send(new DeleteObjectCommand({ Bucket: B, Key: thumb_key })).catch(() => undefined)
    throw e
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return preflight()
  try {
    const user = await cloudUserFrom(req)
    if (!user) return json({ error: 'non autorise' }, 401)

    if ((req.headers.get('content-type') ?? '').startsWith('multipart/form-data')) {
      const form = await req.formData()
      if (form.get('action') !== 'upload') return json({ error: 'action inconnue' }, 400)
      return await upload(user, form)
    }

    const body = await req.json()
    if (body.action === 'sign') {
      const keys: string[] = Array.isArray(body.keys) ? body.keys : []
      const ok = await visibleKeys(user, keys)
      const s3 = r2Client(); const B = bucket()
      const urls: Record<string, string> = {}
      await Promise.all([...ok].filter((k) => keys.includes(k)).map(async (k) => {
        urls[k] = await getSignedUrl(s3, new GetObjectCommand({ Bucket: B, Key: k }), { expiresIn: EXPIRES })
      }))
      return json({ urls })
    }
    if (body.action === 'remove') {
      // corbeille BubuCloud (purge apres 30 jours par purge-trash), jamais d'effacement direct dans R2
      const key = String(body.key ?? '')
      const ok = await visibleKeys(user, [key])
      if (!ok.has(key)) return json({ error: 'acces refuse' }, 403)
      const { error } = await serviceClient().from('files').update({ deleted_at: new Date().toISOString() })
        .eq('r2_key', key).is('deleted_at', null).eq('folder_id', await folderId(user.id))
      if (error) throw error
      return json({ ok: true })
    }
    return json({ error: 'action inconnue' }, 400)
  } catch (e) {
    console.error('bubutravel-bridge', e)
    return json({ error: String(e) }, 500)
  }
})
