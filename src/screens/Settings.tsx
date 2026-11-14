import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { useI18n, type Lang } from '../lib/i18n'
import { Button, Spinner, formatBytes } from '../components/ui'
import PasswordInput from '../components/PasswordInput'
import { useTheme } from '../lib/theme'
import PageHeader, { EmojiTile, type Tint } from '../components/PageHeader'
import { FlagFR, FlagAT } from '../components/Flags'

interface Bucket {
  bytes: number
  count: number
}
interface Stats {
  mine: Bucket
  shared: Bucket
  trash: Bucket
  physical_total: Bucket
  per_user?: {
    id: string
    display_name: string
    personal_bytes: number
    personal_count: number
  }[]
}

function StatRow({
  label,
  b,
  emoji,
  tint,
}: {
  label: string
  b: Bucket
  emoji: string
  tint: Tint
}) {
  return (
    <div className="list-row">
      <EmojiTile emoji={emoji} tint={tint} />
      <span className="flex-1">{label}</span>
      <span className="text-sm font-semibold text-[var(--color-muted)]">
        {formatBytes(b.bytes)} · {b.count}
      </span>
    </div>
  )
}

export default function Settings() {
  const nav = useNavigate()
  const { profile, signOut } = useAuth()
  const { t, lang, setLang } = useI18n()
  const { theme, setTheme } = useTheme()
  const [stats, setStats] = useState<Stats | null>(null)
  const [statsFailed, setStatsFailed] = useState(false)

  useEffect(() => {
    // Les statistiques sont secondaires: leur échec ne doit pas empêcher
    // d'accéder à la langue, au thème ou au mot de passe.
    ;(async () => {
      try {
        const { data, error } = await supabase.rpc('get_storage_stats')
        if (error) throw error
        setStats(data as Stats)
      } catch {
        setStatsFailed(true)
      }
    })()
  }, [])

  const total = stats ? Math.max(1, stats.mine.bytes + stats.shared.bytes + stats.trash.bytes) : 1
  const pct = (n: number) => `${Math.max(2, (n / total) * 100)}%`

  return (
    <div className="safe-top mx-auto max-w-2xl px-4">
      <PageHeader emoji="⚙️" tint="gray" title={t('settings.title')} />

      {/* Carte de profil */}
      {profile && (
        <div className="list-group mb-2 flex items-center gap-4 p-4">
          <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full text-2xl font-extrabold text-white shadow-lg" style={{ background: 'var(--grad-primary)' }}>
            {profile.display_name.slice(0, 1).toUpperCase()}
          </span>
          <div className="min-w-0">
            <p className="truncate text-lg font-extrabold tracking-tight">{profile.display_name}</p>
            <p className="text-sm font-medium text-[var(--color-muted)]">
              {profile.role === 'owner' ? '👑 owner' : '💙 BubuCloud'}
            </p>
          </div>
        </div>
      )}

      {/* Stockage */}
      <p className="section-label">{t('settings.storage')}</p>
      <div className="list-group">
        {statsFailed ? (
          <p className="py-5 text-center text-sm text-[var(--color-muted)]">{t('common.loadFailed')}</p>
        ) : !stats ? (
          <div className="py-6 text-center text-[var(--color-muted)]">
            <Spinner />
          </div>
        ) : (
          <>
            <div className="px-4 pb-2 pt-4">
              <p className="text-2xl font-extrabold tracking-tight">{formatBytes(stats.physical_total.bytes)}</p>
              <p className="text-xs font-medium text-[var(--color-muted)]">
                {stats.physical_total.count} {t('common.files')}
              </p>
              {/* Barre de répartition, comme l'écran Stockage d'iOS */}
              <div className="mt-3 flex h-2.5 overflow-hidden rounded-full bg-[var(--seg-bg)]">
                <span style={{ width: pct(stats.mine.bytes), background: '#4b7bff' }} />
                <span style={{ width: pct(stats.shared.bytes), background: '#ff7eb6' }} />
                <span style={{ width: pct(stats.trash.bytes), background: '#b4b8c8' }} />
              </div>
            </div>
            <StatRow emoji="🖼️" tint="blue" label={t('settings.mine')} b={stats.mine} />
            <StatRow emoji="🤝" tint="pink" label={t('settings.shared')} b={stats.shared} />
            <StatRow emoji="🗑️" tint="gray" label={t('settings.trash')} b={stats.trash} />
            {stats.per_user?.map((u) => (
              <StatRow
                key={u.id}
                emoji="👤"
                tint="violet"
                label={u.display_name}
                b={{ bytes: u.personal_bytes, count: u.personal_count }}
              />
            ))}
          </>
        )}
      </div>

      {/* Préférences */}
      <p className="section-label">{t('settings.prefs')}</p>
      <div className="list-group">
        <div className="list-row flex-wrap">
          <EmojiTile emoji="🌍" tint="blue" />
          <span className="flex-1">{t('settings.lang')}</span>
          <div className="seg">
            {([
              { code: 'fr' as Lang, label: 'Français', Flag: FlagFR },
              { code: 'de' as Lang, label: 'Deutsch', Flag: FlagAT },
            ]).map(({ code, label, Flag }) => (
              <button
                key={code}
                onClick={() => setLang(code)}
                className={`flex items-center gap-1.5 ${lang === code ? 'seg-on' : ''}`}
              >
                <Flag size={16} className="rounded-[2px] shadow-[0_0_0_1px_rgba(0,0,0,0.12)]" />
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="list-row flex-wrap">
          <EmojiTile emoji={theme === 'dark' ? '🌙' : '☀️'} tint={theme === 'dark' ? 'violet' : 'yellow'} />
          <span className="flex-1">{t('settings.theme')}</span>
          <div className="seg">
            {([
              { key: 'light' as const, label: `☀️ ${t('theme.light')}` },
              { key: 'dark' as const, label: `🌙 ${t('theme.dark')}` },
            ]).map(({ key, label }) => (
              <button key={key} onClick={() => setTheme(key)} className={theme === key ? 'seg-on' : ''}>
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Raccourcis */}
      <p className="section-label">{t('nav.tools')}</p>
      <div className="list-group">
        {([
          { to: '/trash', emoji: '🗑️', tint: 'gray', label: t('settings.trashLink') },
          { to: '/exports', emoji: '📲', tint: 'blue', label: t('exports.title') },
          { to: '/duplicates', emoji: '👯', tint: 'violet', label: t('dup.title') },
          { to: '/logs', emoji: '🩺', tint: 'red', label: t('logs.title') },
        ] as const).map((r) => (
          <button key={r.to} onClick={() => nav(r.to)} className="list-row">
            <EmojiTile emoji={r.emoji} tint={r.tint} />
            <span className="flex-1">{r.label}</span>
            <span className="list-chevron">›</span>
          </button>
        ))}
      </div>

      {/* Sécurité */}
      <p className="section-label">{t('pwd.title')}</p>
      <ChangePassword />

      <div className="list-group mb-10 mt-6">
        <button onClick={signOut} className="list-row justify-center font-semibold text-[var(--color-danger)]">
          👋 {t('settings.logout')}
        </button>
      </div>
      <p className="pb-6 text-center text-xs font-medium text-[var(--color-muted)]">
        BubuCloud {__APP_VERSION__} · {__BUILD_TIME__}
      </p>
    </div>
  )
}

const MIN = 8

// Changement de mot de passe: la session en cours suffit à autoriser la
// modification côté Supabase, on demande donc juste une confirmation.
function ChangePassword() {
  const { t } = useI18n()
  const { updatePassword } = useAuth()
  const [open, setOpen] = useState(false)
  const [pwd, setPwd] = useState('')
  const [confirm, setConfirm] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setDone(false)
    if (pwd.length < MIN) return setError(t('pwd.tooShort'))
    if (pwd !== confirm) return setError(t('pwd.mismatch'))
    setLoading(true)
    setError(null)
    const { error } = await updatePassword(pwd)
    setLoading(false)
    if (error) return setError(error)
    setPwd('')
    setConfirm('')
    setDone(true)
    setOpen(false)
  }

  return (
    <section className="list-group">
      {done && (
        <p className="m-3 mb-0 rounded-xl bg-[var(--color-success)]/10 px-3 py-2 text-sm font-semibold text-[var(--color-success)]">
          ✓ {t('pwd.changed')}
        </p>
      )}

      {open ? (
        <form onSubmit={submit} className="space-y-3 p-4">
          <PasswordInput
            value={pwd}
            onChange={setPwd}
            placeholder={t('pwd.new')}
            autoComplete="new-password"
          />
          <PasswordInput
            value={confirm}
            onChange={setConfirm}
            placeholder={t('pwd.confirm')}
            autoComplete="new-password"
          />
          <p className="text-xs text-[var(--color-muted)]">{t('pwd.rule')}</p>
          {error && <p className="text-sm text-[var(--color-danger)]">{error}</p>}
          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setOpen(false)
                setError(null)
              }}
            >
              {t('action.cancel')}
            </Button>
            <Button type="submit" disabled={loading}>
              {loading ? <Spinner /> : t('pwd.save')}
            </Button>
          </div>
        </form>
      ) : (
        <button onClick={() => setOpen(true)} className="list-row">
          <EmojiTile emoji="🔑" tint="yellow" />
          <span className="flex-1">{t('pwd.change')}</span>
          <span className="list-chevron">›</span>
        </button>
      )}
    </section>
  )
}
