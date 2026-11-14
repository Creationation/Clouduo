import { useEffect, useState } from 'react'
import { checkUpdate, installUpdate, type RemoteVersion } from '../lib/appUpdate'
import { useI18n } from '../lib/i18n'
import { useToast } from '../lib/toast'
import { EmojiTile } from './PageHeader'
import { Button } from './ui'

const SNOOZE = 'bubucloud:update-snooze'

/**
 * Bandeau « Nouvelle version de BubuCloud » : vérifié au démarrage et au
 * retour au premier plan. Un toucher sur Installer suffit ; « Plus tard »
 * le cache 12 h.
 */
export default function UpdateBanner() {
  const { t } = useI18n()
  const { show: toast } = useToast()
  const [remote, setRemote] = useState<RemoteVersion | null>(null)
  const [progress, setProgress] = useState<number | null>(null)
  const [needPerm, setNeedPerm] = useState(false)

  useEffect(() => {
    const check = async () => {
      try {
        const until = Number(localStorage.getItem(SNOOZE) || 0)
        if (Date.now() < until) return
      } catch {
        /* rien */
      }
      const r = await checkUpdate()
      setRemote(r?.remote ?? null)
    }
    void check()
    const onVisible = () => !document.hidden && void check()
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [])

  if (!remote) return null

  const install = async () => {
    try {
      setProgress(0)
      const r = await installUpdate(remote, (loaded, total) => setProgress(total > 0 ? loaded / total : 0))
      setNeedPerm(r === 'need-permission')
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      setProgress(null)
    }
  }

  return (
    <div className="update-banner">
      <div className="flex items-center gap-3">
        <EmojiTile emoji="✨" tint="violet" size="lg" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold">
            {t('update.title')} {remote.versionName}
          </p>
          <p className="text-xs font-medium text-[var(--color-muted)]">
            {needPerm ? t('update.allow') : remote.notes ?? ''}
          </p>
        </div>
      </div>
      {progress !== null ? (
        <div className="mt-3">
          <p className="text-xs font-semibold">
            {t('update.downloading')} {Math.floor(progress * 100)}%
          </p>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[var(--seg-bg)]">
            <div className="h-full rounded-full transition-all" style={{ width: `${progress * 100}%`, background: 'var(--grad-primary)' }} />
          </div>
        </div>
      ) : (
        <div className="mt-3 flex gap-2">
          <Button onClick={() => void install()} className="flex-1 py-2.5">
            ⬇️ {t('update.install')}
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              try {
                localStorage.setItem(SNOOZE, String(Date.now() + 12 * 3600 * 1000))
              } catch {
                /* rien */
              }
              setRemote(null)
            }}
          >
            {t('update.later')}
          </Button>
        </div>
      )}
    </div>
  )
}
