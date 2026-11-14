import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { useI18n } from '../lib/i18n'
import { useToast } from '../lib/toast'
import { signBatch } from '../lib/urls'
import { setViewerList } from '../lib/viewerStore'
import { fmtBytes } from '../lib/speed'
import PageHeader from '../components/PageHeader'
import { MailSwitch } from '../components/MailSwitch'
import FileChoiceSheet from '../components/FileChoiceSheet'
import { recipientHas } from '../lib/dupes'
import { Button, EmptyState, Spinner } from '../components/ui'
import type { FileRow, Transfer } from '../lib/types'

interface SentRow extends Transfer {
  batch_id: string | null
  file: FileRow | null
  recipient: { display_name: string } | null
}

interface SentBatch {
  key: string
  to: string
  toName: string
  note: string | null
  createdAt: string
  rows: SentRow[]
}

const PAGE = 300

/** Les envois partis vers l'autre personne, et ce qu'elle en a fait. */
async function listSent(limit: number): Promise<SentRow[]> {
  const { data: s } = await supabase.auth.getSession()
  const me = s.session?.user.id
  if (!me) return []
  const { data, error } = await supabase
    .from('transfers')
    .select(
      'id, file_id, from_user, to_user, note, status, created_at, resolved_at, batch_id, file:files(*), recipient:profiles!transfers_to_user_fkey(display_name)',
    )
    .eq('from_user', me)
    .order('created_at', { ascending: false })
    .limit(limit)
  if (error) throw error
  return (data ?? []) as unknown as SentRow[]
}

function group(rows: SentRow[]): SentBatch[] {
  const map = new Map<string, SentBatch>()
  for (const r of rows) {
    const key = r.batch_id ? `b:${r.batch_id}` : `d:${r.to_user}:${r.created_at.slice(0, 10)}`
    let g = map.get(key)
    if (!g) {
      g = {
        key,
        to: r.to_user,
        toName: r.recipient?.display_name ?? '',
        note: r.note,
        createdAt: r.created_at,
        rows: [],
      }
      map.set(key, g)
    }
    g.rows.push(r)
    if (!g.note && r.note) g.note = r.note
  }
  return [...map.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

const badge: Record<string, string> = { pending: '⏳', accepted: '✓', declined: '✕' }

export default function Sent() {
  const { t, lang } = useI18n()
  const { other } = useAuth()
  const { show: toast } = useToast()
  const nav = useNavigate()
  const [rows, setRows] = useState<SentRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [choice, setChoice] = useState<{ row: SentRow; batch: SentBatch } | null>(null)
  // Empreintes que l'autre possède déjà (pour ce qui n'est pas « accepté »).
  const [theyHave, setTheyHave] = useState<Set<string>>(new Set())
  const locale = lang === 'de' ? 'de-AT' : 'fr-FR'

  const load = useCallback(async () => {
    setError(null)
    try {
      const r = await listSent(PAGE)
      setRows(r)
      const to = r[0]?.to_user
      if (to) {
        const open = r.filter((x) => x.status !== 'accepted').map((x) => x.file?.content_hash)
        recipientHas(to, open).then(setTheyHave).catch(() => {})
      }
      const keys = r.map((x) => x.file?.thumb_key).filter(Boolean) as string[]
      if (keys.length) setThumbs(await signBatch(keys).catch(() => ({})))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setRows([])
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  // Renvoyer ce qui a été refusé (ou tout le lot) : nouvelle proposition,
  // regroupée dans un nouvel envoi. Un fichier déjà en attente n'est jamais
  // proposé deux fois (garde en base).
  const resend = async (b: SentBatch, only: 'declined' | 'all') => {
    const wanted = b.rows.filter((r) => r.file && (only === 'all' ? r.status !== 'pending' : r.status === 'declined'))
    // Jamais renvoyer ce que l'autre a déjà.
    const has = await recipientHas(b.to, wanted.map((r) => r.file?.content_hash))
    const targets = wanted.filter((r) => !r.file?.content_hash || !has.has(r.file.content_hash))
    const skipped = wanted.length - targets.length
    if (skipped) toast(`🔁 ${skipped} ${t('dupes.alreadyThere')} ${b.toName}`, 'info', 6000)
    if (!targets.length) return
    setBusy(b.key)
    try {
      const batch = crypto.randomUUID()
      let n = 0
      for (const r of targets) {
        const { error } = await supabase.from('transfers').insert({
          file_id: r.file_id,
          from_user: r.from_user,
          to_user: r.to_user,
          note: b.note,
          batch_id: batch,
        })
        if (!error || error.code === '23505') n++
        else throw error
      }
      toast(`💌 ${n} ${t('sent.resent')}`, 'success')
      await load()
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      setBusy(null)
    }
  }

  const resendOne = async (r: SentRow, b: SentBatch) => {
    if (r.file?.content_hash) {
      const has = await recipientHas(r.to_user, [r.file.content_hash])
      if (has.has(r.file.content_hash)) {
        toast(`🔁 ${t('dupes.alreadyThere')} ${b.toName}`, 'info', 6000)
        return
      }
    }
    const { error } = await supabase.from('transfers').insert({
      file_id: r.file_id,
      from_user: r.from_user,
      to_user: r.to_user,
      note: b.note,
      batch_id: crypto.randomUUID(),
    })
    if (error && error.code !== '23505') toast(error.message, 'error')
    else {
      toast(`💌 1 ${t('sent.resent')}`, 'success')
      await load()
    }
  }

  const batches = rows ? group(rows) : []

  return (
    <div className="safe-top mx-auto max-w-2xl px-4">
      <PageHeader
        title={t('sent.title')}
        sub={other ? `${t('sent.sub')} ${other.display_name}` : undefined}
        right={
          <button onClick={() => void load()} className="icon-btn" aria-label="refresh">
            🔄
          </button>
        }
      />
      <MailSwitch />

      {rows === null ? (
        <div className="flex justify-center py-16 text-[var(--color-muted)]">
          <Spinner />
        </div>
      ) : error ? (
        <div className="glass mx-auto mt-6 max-w-sm rounded-2xl p-4 text-center">
          <p className="mb-1 text-sm font-semibold">{t('common.loadFailed')}</p>
          <p className="mb-3 break-words text-xs text-[var(--color-muted)]">{error}</p>
          <Button onClick={() => void load()} className="w-full">
            {t('upload.retry')}
          </Button>
        </div>
      ) : batches.length === 0 ? (
        <EmptyState emoji="💌">{t('sent.empty')}</EmptyState>
      ) : (
        <ul className="space-y-3">
          {batches.map((b) => {
            const files = b.rows.filter((r) => r.file).map((r) => r.file as FileRow)
            const pending = b.rows.filter((r) => r.status === 'pending').length
            const accepted = b.rows.filter((r) => r.status === 'accepted').length
            const declined = b.rows.filter((r) => r.status === 'declined').length
            const gone = b.rows.filter((r) => !r.file).length
            const bytes = files.reduce((a, f) => a + f.size_bytes, 0)
            const expanded = !!open[b.key]
            const shown = expanded ? b.rows : b.rows.slice(0, 8)
            const d = new Date(b.createdAt)
            return (
              <li key={b.key} className="glass rounded-[24px] p-4">
                <div className="mb-3 flex items-center gap-3">
                  <span className="avatar">{(b.toName || '?').slice(0, 1).toUpperCase()}</span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[0.95rem] font-bold">
                      {t('sent.to')} {b.toName}
                    </p>
                    <p className="truncate text-xs font-medium text-[var(--color-muted)]">
                      {d.toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short' })} ·{' '}
                      {d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })} · 📦{' '}
                      {b.rows.length} {t('common.files')} · {fmtBytes(bytes)}
                    </p>
                  </div>
                </div>
                {b.note && <p className="bubble mb-3">{b.note}</p>}

                {/* État de l'envoi */}
                <div className="mb-3 flex flex-wrap gap-1.5">
                  {accepted > 0 && <span className="status-chip ok">✓ {accepted} {t('sent.accepted')}</span>}
                  {pending > 0 && <span className="status-chip wait">⏳ {pending} {t('sent.pending')}</span>}
                  {declined > 0 && <span className="status-chip bad">✕ {declined} {t('sent.declined')}</span>}
                  {gone > 0 && <span className="status-chip">🗑️ {gone} {t('sent.gone')}</span>}
                  {(() => {
                    const d = b.rows.filter((r) => r.status !== 'accepted' && r.file?.content_hash && theyHave.has(r.file.content_hash)).length
                    return d > 0 ? (
                      <span className="status-chip warn">🔁 {d} {t('dupes.alreadyThere')} {b.toName}</span>
                    ) : null
                  })()}
                </div>

                <div className="grid grid-cols-4 gap-1.5">
                  {shown.map((r) => (
                    <button
                      key={r.id}
                      onClick={() => setChoice({ row: r, batch: b })}
                      className="tile relative block aspect-square w-full overflow-hidden bg-[var(--seg-bg)]"
                      title={r.file?.name}
                    >
                      {r.file?.thumb_key && thumbs[r.file.thumb_key] ? (
                        <img src={thumbs[r.file.thumb_key]} alt="" loading="lazy" className="h-full w-full object-cover" />
                      ) : (
                        <span className="flex h-full w-full items-center justify-center text-xl">
                          {!r.file ? '🗑️' : r.file.kind === 'video' ? '🎬' : r.file.kind === 'other' ? '📄' : '🖼️'}
                        </span>
                      )}
                      <span className={`tile-status ${r.status}`}>{badge[r.status]}</span>
                      {r.status !== 'accepted' && r.file?.content_hash && theyHave.has(r.file.content_hash) && (
                        <span className="dup-tag">🔁</span>
                      )}
                    </button>
                  ))}
                </div>
                {b.rows.length > 8 && (
                  <button
                    onClick={() => setOpen((p) => ({ ...p, [b.key]: !expanded }))}
                    className="mt-2 text-sm font-semibold text-[var(--color-accent)]"
                  >
                    {expanded ? t('inbox.hide') : `${t('inbox.seeAll')} (${b.rows.length})`}
                  </button>
                )}

                <div className="mt-3 flex flex-wrap gap-2">
                  {declined > 0 && (
                    <Button onClick={() => void resend(b, 'declined')} disabled={busy === b.key} className="flex-1 py-2 text-sm">
                      💌 {t('sent.resendDeclined')} ({declined})
                    </Button>
                  )}
                  {accepted + declined > 0 && (
                    <button onClick={() => void resend(b, 'all')} disabled={busy === b.key} className="pill">
                      🔁 {t('sent.resendAll')}
                    </button>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}

      <FileChoiceSheet
        file={choice?.row.file ?? null}
        name={choice && !choice.row.file ? t('sent.gone') : undefined}
        onClose={() => setChoice(null)}
        onView={
          choice?.row.file
            ? () => {
                const files = choice.batch.rows.filter((x) => x.file).map((x) => x.file as FileRow)
                setViewerList(files)
                nav(`/view/${choice.row.file!.scope}/${choice.row.file!.id}`)
              }
            : undefined
        }
        extra={
          choice?.row.file && choice.row.status !== 'pending'
            ? [
                {
                  emoji: '💌',
                  tint: 'pink',
                  label: t('sent.resendOne'),
                  run: () => void resendOne(choice.row, choice.batch),
                },
              ]
            : []
        }
        hint={
          choice && choice.row.status !== 'accepted' && choice.row.file?.content_hash && theyHave.has(choice.row.file.content_hash)
            ? `🔁 ${choice.batch.toName} ${t('dupes.theyHaveIt')}`
            : choice
            ? choice.row.status === 'accepted'
              ? `✓ ${t('sent.isAccepted')}`
              : choice.row.status === 'declined'
                ? `✕ ${t('sent.isDeclined')}`
                : `⏳ ${t('sent.isPending')}`
            : undefined
        }
      />
    </div>
  )
}
