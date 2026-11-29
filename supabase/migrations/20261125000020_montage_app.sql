-- BubuMontage : la derniere version de l'app, lue par le telephone (compte machine seulement)
begin;
create table if not exists montage_app (
  owner uuid primary key default auth.uid() references profiles(id) on delete cascade,
  page_v int not null default 0, page text, apk_v int not null default 0, apk text, apk_sha text,
  maj timestamptz not null default now(), check (length(page) < 600000), check (length(apk) < 8000000)
);
alter table montage_app enable row level security;
drop policy if exists "montage app" on montage_app;
create policy "montage app" on montage_app for all to authenticated
  using (owner = auth.uid() and (select is_machine())) with check (owner = auth.uid() and (select is_machine()));
revoke all on montage_app from anon;
grant select, insert, update on montage_app to authenticated;
commit;
