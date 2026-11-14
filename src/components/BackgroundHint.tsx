import { useEffect, useState } from 'react'
import { backgroundStatus, openBatterySettings } from '../lib/background'
import { useI18n } from '../lib/i18n'
import { EmojiTile } from './PageHeader'

/**
 * Sur Android, propose une fois d'exclure BubuCloud de l'économie de
 * batterie. Sans ça, certains téléphones (Samsung, Xiaomi...) coupent quand
 * même l'app en arrière-plan, service ou pas. Invisible sur ordinateur, sur
 * une APK ancienne, et dès que c'est autorisé.
 */
export default function BackgroundHint() {
  const { t } = useI18n()
  const [need, setNeed] = useState(false)

  useEffect(() => {
    const check = () =>
      backgroundStatus().then((s) => setNeed(!!s && !s.unrestricted))
    check()
    const onVisible = () => !document.hidden && check()
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [])

  if (!need) return null
  return (
    <div className="glass mb-5 flex items-center gap-3 rounded-[22px] p-3.5">
      <EmojiTile emoji="🔋" tint="mint" size="lg" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-bold">{t('transfer.bgTitle')}</p>
        <p className="text-xs font-medium text-[var(--color-muted)]">{t('transfer.bgText')}</p>
      </div>
      <button onClick={() => void openBatterySettings()} className="pill pill-on">
        {t('transfer.bgButton')}
      </button>
    </div>
  )
}
