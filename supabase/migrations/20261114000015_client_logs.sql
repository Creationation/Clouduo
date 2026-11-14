-- ============================================================
-- client_logs: journal des appareils
--
-- Chaque appareil envoie ses avertissements, ses erreurs et le bilan de ses
-- envois. Sert à diagnostiquer un envoi lent ou bloqué sur le téléphone de
-- l'autre sans l'avoir en main. Chacun écrit et lit les siennes ; l'owner
-- (Diego) lit tout, pour pouvoir aider.
-- Purge automatique au-delà de 30 jours.
-- ============================================================

create table if not exists client_logs (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  device text not null,
  ts timestamptz not null,
  level text not null check (level in ('debug', 'info', 'warn', 'error')),
  cat text not null,
  msg text not null,
  data jsonb,
  created_at timestamptz not null default now()
);

create index if not exists client_logs_user_ts on client_logs (user_id, ts desc);

alter table client_logs enable row level security;

drop policy if exists "insert own logs" on client_logs;
create policy "insert own logs" on client_logs
  for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists "read own logs or owner" on client_logs;
create policy "read own logs or owner" on client_logs
  for select to authenticated
  using (
    user_id = auth.uid()
    or exists (select 1 from profiles p where p.id = auth.uid() and p.role = 'owner')
  );

drop policy if exists "delete own logs" on client_logs;
create policy "delete own logs" on client_logs
  for delete to authenticated
  using (user_id = auth.uid());

-- Purge quotidienne (pg_cron est déjà activé pour purge-trash).
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'purge-client-logs';
    perform cron.schedule(
      'purge-client-logs',
      '17 3 * * *',
      $q$delete from public.client_logs where created_at < now() - interval '30 days'$q$
    );
  end if;
end $$;
