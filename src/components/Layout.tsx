import { useEffect, useState, useSyncExternalStore } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { useI18n, type TKey } from '../lib/i18n'
import { IconGallery, IconShared, IconPlus, IconInbox, IconMenu } from './icons'
import Logo from './Logo'
import { EmojiTile, type Tint } from './PageHeader'
import { TransferPill } from './TransferPanel'
import CleanupPrompter from './CleanupPrompter'
import UpdateBanner from './UpdateBanner'
import { onLog, unseenErrorCount } from '../lib/log'
import InstallPrompt from './InstallPrompt'
import { pendingShared, onShared } from '../lib/shareTarget'

function useInboxCount(pathname: string) {
  const { session } = useAuth()
  const [count, setCount] = useState(0)

  useEffect(() => {
    if (!session) return
    let alive = true
    const load = async () => {
      const { count } = await supabase
        .from('transfers')
        .select('id', { count: 'exact', head: true })
        .eq('to_user', session.user.id)
        .eq('status', 'pending')
      if (alive) setCount(count ?? 0)
    }
    load()

    // Temps réel: badge mis à jour dès qu'un transfert arrive.
    const ch = supabase
      .channel('inbox')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'transfers' },
        load,
      )
      .subscribe()

    // Filet de sécurité: le temps réel dépend de la publication Postgres et
    // d'un WebSocket qui peut tomber. Un badge faux au point de rester
    // affiché après acceptation est pire que pas de badge du tout, donc on
    // recompte aussi au retour sur l'onglet.
    const onVisible = () => {
      if (!document.hidden) load()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)

    return () => {
      alive = false
      supabase.removeChannel(ch)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
    }
    // pathname: recompter à chaque changement d'écran, notamment en quittant
    // « Reçus » après avoir accepté.
  }, [session, pathname])

  return count
}

type Tab = { to: string; key: TKey; Icon: typeof IconGallery; center?: boolean }

const tabs: Tab[] = [
  { to: '/', key: 'nav.gallery', Icon: IconGallery },
  { to: '/shared', key: 'nav.shared', Icon: IconShared },
  { to: '/upload', key: 'nav.upload', Icon: IconPlus, center: true },
  { to: '/inbox', key: 'nav.inbox', Icon: IconInbox },
]

// Tout ce qui n'est pas dans la barre : une liste groupée avec un emoji par
// entrée, ouverte par le bouton « Plus » (téléphone) ou affichée dans la
// barre latérale (ordinateur).
type Place = { to: string; key: TKey; emoji: string; tint: Tint }
const library: Place[] = [
  { to: '/', key: 'nav.gallery', emoji: '🖼️', tint: 'blue' },
  { to: '/docs', key: 'nav.docs', emoji: '📄', tint: 'peach' },
  { to: '/shared', key: 'nav.shared', emoji: '🤝', tint: 'pink' },
  { to: '/inbox', key: 'nav.inbox', emoji: '📥', tint: 'mint' },
  { to: '/sent', key: 'nav.sent', emoji: '💌', tint: 'pink' },
  { to: '/upload', key: 'nav.upload', emoji: '⬆️', tint: 'violet' },
]
const tools: Place[] = [
  { to: '/free', key: 'free.title', emoji: '🧹', tint: 'mint' },
  { to: '/tasks', key: 'tasks.title', emoji: '🗂️', tint: 'peach' },
  { to: '/exports', key: 'exports.title', emoji: '📲', tint: 'blue' },
  { to: '/backup', key: 'backup.title', emoji: '🛟', tint: 'mint' },
  { to: '/duplicates', key: 'dup.title', emoji: '👯', tint: 'violet' },
  { to: '/dates', key: 'dates.title', emoji: '📅', tint: 'yellow' },
  { to: '/trash', key: 'trash.title', emoji: '🗑️', tint: 'gray' },
]
const system: Place[] = [
  { to: '/logs', key: 'logs.title', emoji: '🩺', tint: 'red' },
  { to: '/settings', key: 'nav.settings', emoji: '⚙️', tint: 'gray' },
]

export default function Layout() {
  const { t } = useI18n()
  const loc = useLocation()
  const inbox = useInboxCount(loc.pathname)
  // Erreurs notées depuis la dernière visite du Journal : une pastille,
  // jamais un bandeau.
  const logErrors = useSyncExternalStore(onLog, unseenErrorCount)
  const [menu, setMenu] = useState(false)
  const hideBar = loc.pathname.startsWith('/view/')

  useEffect(() => setMenu(false), [loc.pathname])

  // Partage Android : amener l'utilisateur sur l'écran d'ajout, où les
  // fichiers reçus l'attendent.
  const nav = useNavigate()
  useEffect(() => {
    let done = false
    pendingShared().then((f) => {
      if (f.length && !done) nav('/upload')
    })
    const off = onShared((f) => {
      if (f.length) nav('/upload')
    })
    return () => {
      done = true
      off()
    }
  }, [nav])

  const count = (to: string) =>
    to === '/inbox' ? inbox : to === '/logs' ? logErrors : 0

  const sideGroup = (items: Place[]) => (
    <div className="flex flex-col gap-0.5">
      {items.map(({ to, key, emoji, tint }) => (
        <NavLink
          key={to}
          to={to}
          end
          className={({ isActive }) => `side-link ${isActive ? 'active' : ''}`}
        >
          <EmojiTile emoji={emoji} tint={tint} />
          <span className="flex-1 truncate">{t(key)}</span>
          {count(to) > 0 && <span className="badge">{count(to)}</span>}
        </NavLink>
      ))}
    </div>
  )

  const menuGroup = (items: Place[]) => (
    <div className="list-group">
      {items.map(({ to, key, emoji, tint }) => (
        <NavLink key={to} to={to} end className="list-row">
          <EmojiTile emoji={emoji} tint={tint} />
          <span className="flex-1">{t(key)}</span>
          {count(to) > 0 && <span className="badge">{count(to)}</span>}
          <span className="list-chevron">›</span>
        </NavLink>
      ))}
    </div>
  )

  return (
    <div className="flex h-full">
      {/* Ordinateur : barre latérale en verre, détachée du bord. */}
      {!hideBar && (
        <aside className="glass-bar sidebar safe-top hidden w-60 shrink-0 flex-col overflow-y-auto p-3 md:flex">
          <div className="flex items-center gap-2.5 px-1.5 pb-4 pt-1.5">
            <Logo size={34} className="rounded-[10px] shadow-md" />
            <span className="brand">{t('app.name')}</span>
          </div>
          {sideGroup(library)}
          <p className="section-label">{t('nav.tools')}</p>
          {sideGroup(tools)}
          <div className="mt-auto pt-4">{sideGroup(system)}</div>
        </aside>
      )}

      <div className="relative flex min-w-0 flex-1 flex-col">
        <main className="flex-1 overflow-y-auto overflow-x-hidden">
          {/* La clé de route relance l'animation d'entrée à chaque écran. */}
          <div key={loc.pathname} className="page-in pb-28 md:pb-8">
            {!hideBar && (
              <div className="mx-auto max-w-2xl px-4 pt-3">
                <UpdateBanner />
              </div>
            )}
            <Outlet />
          </div>
        </main>

        {!hideBar && <TransferPill />}
        <CleanupPrompter />

        {!hideBar && (
          <div className="px-2 md:hidden">
            <InstallPrompt />
          </div>
        )}

        {!hideBar && (
          <div className="md:hidden">
            {/* Fond: toucher ailleurs referme. */}
            <div
              onClick={() => setMenu(false)}
              className={`fixed inset-0 z-30 bg-[var(--scrim)] backdrop-blur-[2px] transition-opacity duration-200 ${
                menu ? 'opacity-100' : 'pointer-events-none opacity-0'
              }`}
            />

            {/* Panneau « Plus », au-dessus de la barre. pointer-events-none
                sur l'enveloppe : sinon elle avalait les clics du bas de page. */}
            <div className="pointer-events-none fixed inset-x-0 bottom-[calc(5.4rem+env(safe-area-inset-bottom))] z-40 px-3">
              <div
                className={`mx-auto max-w-md origin-bottom transition-all duration-200 ease-out ${
                  menu
                    ? 'pointer-events-auto translate-y-0 scale-100 opacity-100'
                    : 'pointer-events-none translate-y-3 scale-[0.97] opacity-0'
                }`}
              >
                <div className="max-h-[62vh] space-y-3 overflow-y-auto rounded-[26px] p-0.5">
                  {menuGroup([{ to: '/sent', key: 'nav.sent', emoji: '💌', tint: 'pink' }])}
                  {menuGroup(tools)}
                  {menuGroup([{ to: '/docs', key: 'nav.docs', emoji: '📄', tint: 'peach' }, ...system])}
                </div>
              </div>
            </div>

            <nav className="fixed inset-x-0 bottom-0 z-40">
              <div className="tabbar mx-auto flex max-w-md items-stretch">
                {tabs.map(({ to, key, Icon, center }) =>
                  center ? (
                    <NavLink key={to} to={to} end className="tab" aria-label={t(key)}>
                      <span className="tab-plus">
                        <Icon size={24} />
                      </span>
                    </NavLink>
                  ) : (
                    <NavLink
                      key={to}
                      to={to}
                      end
                      className={({ isActive }) => `tab ${isActive && !menu ? 'active' : ''}`}
                    >
                      <span className="relative">
                        <Icon size={23} />
                        {count(to) > 0 && (
                          <span className="badge absolute -right-2.5 -top-1.5">{count(to)}</span>
                        )}
                      </span>
                      <span>{t(key)}</span>
                    </NavLink>
                  ),
                )}
                <button
                  onClick={() => setMenu((v) => !v)}
                  aria-expanded={menu}
                  className={`tab ${menu ? 'active' : ''}`}
                >
                  <span className="relative">
                    <IconMenu size={23} />
                    {logErrors > 0 && <span className="badge-dot absolute -right-1 -top-0.5" />}
                  </span>
                  <span>{t('nav.more')}</span>
                </button>
              </div>
            </nav>
          </div>
        )}
      </div>
    </div>
  )
}
