-- ============================================================
-- client_logs: 48 h de conservation, uniquement les problèmes
--
-- Choix de Diego (14/11/2026) : ne garder que les erreurs (petites et
-- graves), et rien au-delà de 48 h. L'app n'envoie déjà plus que warn/error ;
-- la base refuse en plus toute autre ligne, et une purge horaire efface ce
-- qui a dépassé 48 h.
-- ============================================================

delete from client_logs where level not in ('warn', 'error');
delete from client_logs where created_at < now() - interval '48 hours';

alter table client_logs drop constraint if exists client_logs_level_check;
alter table client_logs
  add constraint client_logs_level_check check (level in ('warn', 'error'));

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'purge-client-logs';
    perform cron.schedule(
      'purge-client-logs',
      '7 * * * *',
      $q$delete from public.client_logs where created_at < now() - interval '48 hours'$q$
    );
  end if;
end $$;
