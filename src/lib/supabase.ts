import { createClient } from '@supabase/supabase-js'
import { logger, errInfo, setShipper, type LogEntry } from './log'
import { demoActive, demoFetch, seedDemoSession } from './demo'

// Mode démo (local uniquement) : fausse session posée avant le client.
seedDemoSession()

const url = import.meta.env.VITE_SUPABASE_URL as string

/**
 * Une clé SECRÈTE ne doit jamais atteindre un navigateur: elle contourne la
 * RLS et donnerait à n'importe quel visiteur un accès total aux deux espaces
 * privés. C'est arrivé le 2026-07-26 via une variable d'hébergeur mal
 * renseignée, et rien dans le code ne s'y opposait. Ce garde-fou rend la
 * même erreur impossible: on refuse la clé plutôt que de la publier.
 */
function safeKey(candidate: string | undefined): string {
  if (!candidate) return ''
  if (candidate.startsWith('sb_secret_')) {
    console.error(
      "SÉCURITÉ: une clé secrète Supabase a été fournie au client. Elle est ignorée. Utilise la clé 'publishable'.",
    )
    return ''
  }
  // Clé legacy service_role (JWT dont la charge utile contient le rôle).
  try {
    const payload = JSON.parse(atob(candidate.split('.')[1] ?? ''))
    if (payload?.role === 'service_role') {
      console.error(
        'SÉCURITÉ: la clé service_role a été fournie au client. Elle est ignorée.',
      )
      return ''
    }
  } catch {
    /* pas un JWT: rien à vérifier de plus */
  }
  return candidate
}

// UNE SEULE variable est lue, et surtout pas VITE_SUPABASE_ANON_KEY.
// Vite remplace `import.meta.env.VITE_X` par la valeur littérale au build:
// la simple présence de cette expression dans le code suffisait à recopier
// la clé de l'hébergeur dans le bundle public, garde-fou ou pas. Ne plus la
// nommer est le seul moyen sûr.
const anonKey = safeKey(
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined,
)

if (!url || !anonKey) {
  console.error(
    'Config Supabase manquante ou refusée. Renseigne VITE_SUPABASE_URL et VITE_SUPABASE_PUBLISHABLE_KEY.',
  )
}

export const supabaseUrl = url
export const supabaseAnonKey = anonKey

/**
 * Le lien de réinitialisation revient avec les jetons dans le fragment.
 *
 * On le lit ICI, avant la création du client, et on ouvre la session
 * nous-mêmes (voir auth.tsx). `detectSessionInUrl` est désactivé exprès:
 * observé en production, il déclenchait bien son traitement (l'avertissement
 * gotrue sur l'ancienneté de l'URL apparaissait) mais n'émettait jamais la
 * requête de validation du jeton, ne stockait aucune session et laissait le
 * fragment en place, sans la moindre erreur. L'utilisateur voyait alors un
 * lien parfaitement valide traité comme expiré.
 *
 * setSession() est le chemin déjà utilisé par la connexion par mot de passe,
 * donc éprouvé, et le comportement devient déterministe.
 */
function readRecoveryFromHash() {
  if (typeof window === 'undefined') return null
  const hash = window.location.hash
  if (!hash.includes('type=recovery')) return null
  const p = new URLSearchParams(hash.slice(1))
  const access_token = p.get('access_token')
  const refresh_token = p.get('refresh_token')
  if (!access_token || !refresh_token) return null
  return { access_token, refresh_token }
}

export const recoveryTokens = readRecoveryFromHash()
export const isRecoveryLink = recoveryTokens !== null

/** Appel d'une Edge Function SANS session (connexion, mot de passe oublié). */
export async function invokePublic<T>(
  name: string,
  body: unknown,
): Promise<{ ok: boolean; status: number; data: T | null }> {
  const res = await loggedFetch(`${url}/functions/v1/${name}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: anonKey,
      Authorization: `Bearer ${anonKey}`,
    },
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => null)
  return { ok: res.ok, status: res.status, data: data as T | null }
}

/**
 * fetch journalisé et borné dans le temps.
 *
 * Chaque requête vers Supabase (base, auth, fonctions) est notée avec sa
 * durée et son statut. Surtout, aucune ne peut plus attendre indéfiniment :
 * une connexion mobile qui « pend » sans jamais répondre ni échouer gardait
 * la file d'envoi bloquée pour toujours, puisque tout passe un par un.
 * Au-delà du délai, la requête échoue avec un message réseau clair, et la
 * file la retente comme n'importe quelle coupure.
 */
const TIMEOUT_MS = 45_000
const SLOW_MS = 4_000

function describe(input: RequestInfo | URL): { path: string; quiet: boolean } {
  try {
    const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    const path = u.pathname.replace(/^\/(rest|auth|functions)\/v1/, '$1')
    // Le journal qui s'envoie lui-même ne se journalise pas.
    return { path, quiet: path.includes('client_logs') }
  } catch {
    return { path: '?', quiet: false }
  }
}

const loggedFetch: typeof fetch = async (input, init) => {
  const { path, quiet } = describe(input)
  const method = init?.method ?? 'GET'
  const ctrl = new AbortController()
  const outer = init?.signal
  if (outer) {
    if (outer.aborted) ctrl.abort(outer.reason)
    else outer.addEventListener('abort', () => ctrl.abort(outer.reason), { once: true })
  }
  let timedOut = false
  const timer = window.setTimeout(() => {
    timedOut = true
    ctrl.abort()
  }, TIMEOUT_MS)
  const t0 = performance.now()
  try {
    const res = demoActive
      ? await demoFetch(input, init)
      : await fetch(input, { ...init, signal: ctrl.signal })
    const ms = Math.round(performance.now() - t0)
    if (!quiet) {
      if (res.status >= 400) {
        let detail = ''
        try {
          detail = (await res.clone().text()).slice(0, 300)
        } catch {
          /* rien */
        }
        logger.warn('net', `${method} ${path} -> ${res.status}`, { ms, detail })
      } else if (ms > SLOW_MS) {
        logger.warn('net', `${method} ${path} lent`, { ms, status: res.status })
      } else {
        logger.debug('net', `${method} ${path} ${res.status}`, { ms })
      }
    }
    return res
  } catch (e) {
    const ms = Math.round(performance.now() - t0)
    if (timedOut) {
      if (!quiet) logger.error('net', `${method} ${path} sans réponse`, { ms })
      throw new Error(`timeout réseau: aucune réponse en ${TIMEOUT_MS / 1000} s (${path})`)
    }
    if (!quiet && !outer?.aborted) {
      logger.error('net', `${method} ${path} échec réseau`, { ms, err: errInfo(e) })
    }
    throw e
  } finally {
    clearTimeout(timer)
  }
}

// Valeurs de repli pour éviter un crash au chargement si .env.local est vide:
// l'app s'affiche (écran de connexion) et la connexion échouera proprement.
export const supabase = createClient(url || 'http://localhost:54321', anonKey || 'anon', {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    // Volontairement désactivé: on traite le fragment nous-mêmes, cf. plus haut.
    detectSessionInUrl: false,
  },
  global: { fetch: loggedFetch },
})

// Envoi du journal au cloud (table client_logs, RLS: chacun écrit les siennes).
setShipper(async (rows: LogEntry[], device: string) => {
  const { data } = await supabase.auth.getSession()
  const uid = data.session?.user.id
  if (!uid) throw new Error('non connecté')
  const { error } = await supabase.from('client_logs').insert(
    rows.map((r) => ({
      user_id: uid,
      device,
      ts: new Date(r.ts).toISOString(),
      level: r.level,
      cat: r.cat,
      msg: r.msg,
      data: r.data ?? null,
    })),
  )
  if (error) throw error
})

/** Invoque une Edge Function en passant le JWT de session automatiquement. */
export async function invokeFunction<T>(
  name: string,
  body: unknown,
): Promise<T> {
  const { data, error } = await supabase.functions.invoke<T>(name, {
    body: body as Record<string, unknown>,
  })
  if (error) {
    const ctx = (error as { context?: unknown }).context
    // Coupure réseau avant même d'atteindre la fonction. Le message d'origine
    // (« Failed to send a request to the Edge Function ») n'était pas reconnu
    // comme un problème réseau : l'envoi tombait en erreur définitive au lieu
    // d'être retenté tout seul.
    if (error.name === 'FunctionsFetchError' || error.name === 'FunctionsRelayError') {
      const why = ctx instanceof Error ? ctx.message : ''
      throw new Error(`erreur réseau (${name}) ${why}`.trim())
    }
    // « Edge Function returned a non-2xx status code » ne dit rien : on va
    // chercher le vrai message renvoyé par la fonction, et son statut HTTP.
    if (ctx instanceof Response) {
      let detail = ''
      try {
        const b = await ctx.clone().json()
        detail = b?.error ?? JSON.stringify(b)
      } catch {
        detail = await ctx.text().catch(() => '')
      }
      throw new Error(`HTTP ${ctx.status} ${name}: ${detail || error.message}`)
    }
    throw error
  }
  return data as T
}
