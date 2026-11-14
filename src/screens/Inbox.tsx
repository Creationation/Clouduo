import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  listInbox,
  groupInbox,
  acceptBatch,
  declineBatch,
  acceptTransfer,
  declineTransfer,
  type InboxBatch,
  type InboxTransfer,
} from '../lib/transfers'
import { signBatch } from '../lib/urls'
import { setViewerList } from '../lib/viewerStore'
import { supabase } from '../lib/supabase'
import { useI18n } from '../lib/i18n'
import { useToast } from '../lib/toast'
import { Button, EmptyState, Spinner, formatBytes } from '../components/ui'
import type { FileRow } from '../lib/types'
import PageHeader from '../components/PageHeader'
import { MailSwitch } from '../components/MailSwitch'
import FileChoiceSheet from '../components/FileChoiceSheet'
import ReceivedSection from '../components/ReceivedSection'
import { myCopies } from '../lib/dupes'
import { useLocate, fileRow } from '../lib/locate'

// Combien d'aperçus la bande repliée montre avant de proposer de déplier.
const PREVIEW = 6

function Thumb({
  file,
  url,
  onOpen,
  small,
  dup,
}: {
  file: FileRow
  url?: string
  onOpen: () => void
  small?: boolean
  dup?: boolean
}) {
  return (
    <button
      onClick={onOpen}
      data-small={small ? '1' : undefined}
      className="tile relative block aspect-square w-full overflow-hidden bg-[var(--color-surface-2)]"
      aria-label={file.name}
    >
      {url ? (
        <img src={url} className="h-full w-full object-cover" alt="" loading="lazy" />
      ) : (
        <span className="flex h-full w-full items-center justify-center text-xl">
          {file.kind === 'video' ? '🎬' : file.kind === 'photo' ? '🖼️' : '📄'}
        </span>
      )}
      {file.kind === 'video' && (
        <span className="absolute inset-0 flex items-center justify-center">
          <span className="rounded-full bg-black/45 px-2 py-1 text-xs leading-none text-white">
            ▶
          </span>
        </span>
      )}
      {dup && <span className="dup-tag">🔁</span>}
    </button>
  )
}

export default function Inbox() {
  const { t } = useI18n()
  const nav = useNavigate()
  const { show: toast } = useToast()
  const [batches, setBatches] = useState<InboxBatch[]>([])
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [accepted, setAccepted] = useState(0)
  const [loadError, setLoadError] = useState<string | null>(null)
  const locate = useLocate()
  // Fichier touché en attente : voir, accepter, refuser.
  const [choice, setChoice] = useState<{ tr: InboxTransfer; batch: InboxBatch } | null>(null)
  // « Déjà reçus » se recharge après chaque acceptation.
  const [recvKey, setRecvKey] = useState(0)
  // Fichiers proposés que j'ai déjà (même contenu, chez moi ou dans le Commun).
  const [copies, setCopies] = useState<Map<string, FileRow>>(new Map())
  const copyOf = (f?: FileRow | null) => (f?.content_hash ? copies.get(f.content_hash) : undefined)
  const loadReceived = () => setRecvKey((k) => k + 1)

  // Après acceptation : un raccourci pour aller voir où c'est rangé.
  const offerLocate = (id?: string) =>
    toast(`✓ ${t('inbox.accepted')}`, 'success', 6000, {
      label: `📍 ${t('choice.locateShort')}`,
      run: async () => {
        const row = id
          ? await fileRow(id)
          : (await loadLatestReceived())
        if (row) locate(row)
      },
    })

  const loadLatestReceived = async (): Promise<FileRow | null> => {
    const { data: s } = await supabase.auth.getSession()
    const me = s.session?.user.id
    if (!me) return null
    const { data } = await supabase
      .from('files')
      .select('*')
      .eq('owner_id', me)
      .not('transferred_from', 'is', null)
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .limit(1)
    return ((data ?? [])[0] as FileRow | undefined) ?? null
  }

  const load = async () => {
    setLoadError(null)
    try {
      const rows = await listInbox()
      setBatches(groupInbox(rows))
      myCopies(rows.map((r) => r.file?.content_hash)).then(setCopies).catch(() => {})
      const keys = rows.map((r) => r.file?.thumb_key).filter(Boolean) as string[]
      if (keys.length)
        signBatch(keys)
          .then((m) => setThumbs((p) => ({ ...p, ...m })))
          .catch(() => {})
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
    const ch = supabase
      .channel('inbox-screen')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'transfers' },
        load,
      )
      .subscribe()
    return () => {
      supabase.removeChannel(ch)
    }
  }, [])

  // Ouvre la visionneuse sur le fichier cliqué, avec tout l'envoi comme
  // contexte: on fait défiler l'envoi au doigt sans revenir en arrière. Une
  // vidéo démarre d'elle-même, la visionneuse s'en charge.
  const openAt = (batch: InboxBatch, file: FileRow) => {
    setViewerList(batch.files)
    nav(`/view/inbox/${file.id}`)
  }

  const run = async (key: string, job: () => Promise<void>) => {
    setBusy(key)
    try {
      await job()
      await load()
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      setBusy(null)
    }
  }

  const onAcceptBatch = (b: InboxBatch) =>
    run(b.key, async () => {
      // folderId null: l'envoi arrive dans MON espace perso, pas dans le
      // Commun. Le Commun ne sert qu'aux fichiers déposés pour nous deux.
      const n = await acceptBatch(
        b.transfers.map((x) => x.id),
        null,
      )
      setAccepted((v) => v + n)
      void loadReceived()
      offerLocate()
    })

  const onDeclineBatch = (b: InboxBatch) =>
    run(b.key, async () => {
      await declineBatch(b.transfers.map((x) => x.id))
    })

  const onAcceptOne = (tr: InboxTransfer) =>
    run(tr.id, async () => {
      const newId = await acceptTransfer(tr.id, null)
      setAccepted((v) => v + 1)
      void loadReceived()
      offerLocate(newId)
    })

  const onDeclineOne = (tr: InboxTransfer) =>
    run(tr.id, async () => {
      await declineTransfer(tr.id)
    })

  const urlOf = (f: FileRow) => (f.thumb_key ? thumbs[f.thumb_key] : undefined)

  return (
    <div className="safe-top mx-auto max-w-2xl px-4">
      <PageHeader emoji="📥" tint="mint" title={t('inbox.title')} />
      <MailSwitch />

      {accepted > 0 && (
        <p className="page-in mb-4 rounded-xl border border-[var(--color-success)]/40 bg-[var(--color-success)]/10 px-4 py-2.5 text-sm text-[var(--color-success)]">
          ✓ {accepted} · {t('inbox.accepted')}
        </p>
      )}

      {loading ? (
        <div className="flex justify-center py-16 text-[var(--color-muted)]">
          <Spinner />
        </div>
      ) : loadError ? (
        <div className="glass glass-menu mx-auto mt-6 max-w-sm rounded-2xl p-4 text-center">
          <p className="mb-1 text-sm font-semibold">{t('common.loadFailed')}</p>
          <p className="mb-3 break-words text-xs text-[var(--color-muted)]">
            {loadError}
          </p>
          <Button onClick={load} className="w-full">
            {t('upload.retry')}
          </Button>
        </div>
      ) : batches.length === 0 ? (
        <EmptyState emoji="📭">{t('inbox.empty')}</EmptyState>
      ) : (
        <ul className="space-y-3">
          {batches.map((b) => {
            const count = b.transfers.length
            const expanded = !!open[b.key]
            const working = busy === b.key
            const strip = b.files.slice(0, PREVIEW)
            const rest = count - strip.length
            return (
              <li key={b.key} className="glass rounded-[24px] p-4">
                {/* En-tête: qui, combien, quel poids */}
                <div className="mb-3 flex items-center gap-3">
                  <span className="avatar">{(b.senderName || '?').slice(0, 1).toUpperCase()}</span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[0.95rem] font-bold">
                      {b.senderName || t('inbox.from')}
                    </p>
                    <p className="truncate text-sm font-medium text-[var(--color-muted)]">
                      📦 {count} {count > 1 ? t('inbox.files') : t('inbox.file')} · {formatBytes(b.totalBytes)}
                    </p>
                  </div>
                </div>
                {b.note && <p className="bubble mb-3">{b.note}</p>}
                {(() => {
                  const dups = b.transfers.filter((x) => copyOf(x.file))
                  if (!dups.length) return null
                  return (
                    <div className="dup-banner mb-3">
                      <span className="text-lg">🔁</span>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-bold">
                          {dups.length} {t('dupes.youHave')}
                        </p>
                        <p className="text-xs font-medium text-[var(--color-muted)]">{t('dupes.noDouble')}</p>
                      </div>
                      <button
                        onClick={() => run(b.key, async () => void (await declineBatch(dups.map((x) => x.id))))}
                        disabled={busy === b.key}
                        className="pill text-xs"
                      >
                        {t('dupes.dismiss')}
                      </button>
                    </div>
                  )
                })()}

                {/* Aperçus. Replié: une bande. Déplié: la grille complète. */}
                {expanded ? (
                  <ul className="mb-3 grid grid-cols-4 gap-2 sm:grid-cols-6">
                    {b.transfers.map((tr) => (
                      <li key={tr.id}>
                        {tr.file ? (
                          <>
                            <Thumb
                              file={tr.file}
                              dup={!!copyOf(tr.file)}
                              url={urlOf(tr.file)}
                              onOpen={() => setChoice({ tr, batch: b })}
                            />
                            <p className="mt-1 truncate text-[10px] text-[var(--color-muted)]">
                              {tr.file.name}
                            </p>
                            <div className="mt-0.5 flex gap-1">
                              <button
                                onClick={() => onAcceptOne(tr)}
                                disabled={busy === tr.id}
                                className="flex-1 rounded bg-[var(--color-surface-2)] py-0.5 text-[10px]"
                              >
                                ✓
                              </button>
                              <button
                                onClick={() => onDeclineOne(tr)}
                                disabled={busy === tr.id}
                                className="flex-1 rounded bg-[var(--color-surface-2)] py-0.5 text-[10px] text-[var(--color-muted)]"
                              >
                                ✕
                              </button>
                            </div>
                          </>
                        ) : (
                          <div className="flex aspect-square w-full items-center justify-center rounded-lg bg-[var(--color-surface-2)] p-1 text-center text-[10px] text-[var(--color-muted)]">
                            {t('inbox.gone')}
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="mb-4 grid grid-cols-4 gap-1.5">
                    {strip.map((f) => (
                      <Thumb
                        key={f.id}
                        file={f}
                        dup={!!copyOf(f)}
                        url={urlOf(f)}
                        small
                        onOpen={() => {
                          const tr = b.transfers.find((x) => x.file?.id === f.id)
                          if (tr) setChoice({ tr, batch: b })
                        }}
                      />
                    ))}
                    {rest > 0 && (
                      <button
                        onClick={() => setOpen((p) => ({ ...p, [b.key]: true }))}
                        className="aspect-square w-full rounded-xl bg-[var(--seg-bg)] text-base font-bold"
                      >
                        +{rest}
                      </button>
                    )}
                  </div>
                )}

                {/* Actions: tout l'envoi d'un coup, sans geste répété */}
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    onClick={() => onAcceptBatch(b)}
                    disabled={working}
                    className="flex-1 py-2.5 text-sm"
                  >
                    {working ? t('inbox.working') : `✓ ${t('inbox.acceptAll')}`}
                  </Button>
                  <button
                    onClick={() => onDeclineBatch(b)}
                    disabled={working}
                    className="pill"
                  >
                    {t('inbox.declineAll')}
                  </button>
                  {count > 1 && (
                    <button
                      onClick={() =>
                        setOpen((p) => ({ ...p, [b.key]: !expanded }))
                      }
                      className="pill"
                    >
                      {expanded ? t('inbox.hide') : t('inbox.seeAll')}
                    </button>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}

      {/* Déjà reçus : par jour, sélection une par une ou par jour */}
      <ReceivedSection refreshKey={recvKey} />

      {/* Fichier en attente */}
      <FileChoiceSheet
        file={choice?.tr.file ?? null}
        onClose={() => setChoice(null)}
        canLocate={false}
        onView={choice?.tr.file ? () => openAt(choice.batch, choice.tr.file as FileRow) : undefined}
        extra={
          choice
            ? [
                ...(copyOf(choice.tr.file)
                  ? [
                      {
                        emoji: '📍',
                        tint: 'violet' as const,
                        label: t('dupes.findMine'),
                        run: () => {
                          const mine = copyOf(choice.tr.file)
                          if (mine) window.setTimeout(() => locate(mine), 180)
                        },
                      },
                    ]
                  : []),
                { emoji: '✅', tint: 'mint', label: t('inbox.acceptOne'), run: () => void onAcceptOne(choice.tr) },
                { emoji: '✕', tint: 'red', label: t('inbox.declineOne'), danger: true, run: () => void onDeclineOne(choice.tr) },
              ]
            : []
        }
        hint={
          copyOf(choice?.tr.file)
            ? `🔁 ${t('dupes.youHaveIt')}`
            : `📍 ${t('inbox.locateAfter')}`
        }
      />

    </div>
  )
}
