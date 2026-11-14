import { NavLink } from 'react-router-dom'
import { useI18n } from '../lib/i18n'

export function MailSwitch() {
  const { t } = useI18n()
  return (
    <div className="seg mb-4 flex w-full">
      <NavLink to="/inbox" end className={({ isActive }) => `flex-1 text-center ${isActive ? 'seg-on' : ''}`}>
        📥 {t('nav.inbox')}
      </NavLink>
      <NavLink to="/sent" end className={({ isActive }) => `flex-1 text-center ${isActive ? 'seg-on' : ''}`}>
        💌 {t('nav.sent')}
      </NavLink>
    </div>
  )
}
