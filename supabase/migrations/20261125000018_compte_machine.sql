-- Compte « machine » (BubuMontage) : range ses propres videos, et rien d'autre.
-- Les regles d'origine ouvrent le Commun a TOUT compte connecte : on ajoute des
-- regles RESTRICTIVES, sans toucher a celles de Diego et Vesna. Rejouable.
begin;
alter table profiles drop constraint if exists profiles_role_check;
alter table profiles add constraint profiles_role_check check (role in ('owner','member','machine'));

create or replace function is_machine(p uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = p and role = 'machine')
$$;
revoke all on function is_machine(uuid) from public, anon;
grant execute on function is_machine(uuid) to authenticated;

drop policy if exists "machine: ses fichiers" on files;
create policy "machine: ses fichiers" on files as restrictive for all to authenticated
  using ((select not is_machine()) or (owner_id = auth.uid() and scope = 'personal'))
  with check ((select not is_machine()) or (owner_id = auth.uid() and scope = 'personal'
    and r2_key like 'originals/' || auth.uid()::text || '/%' and thumb_key is null));
drop policy if exists "machine: ses dossiers" on folders;
create policy "machine: ses dossiers" on folders as restrictive for all to authenticated
  using ((select not is_machine()) or (owner_id = auth.uid() and scope = 'personal'))
  with check ((select not is_machine()) or (owner_id = auth.uid() and scope = 'personal'));
-- La machine ne voit que sa fiche, et n'apparait pas dans « Envoyer a »
drop policy if exists "machine: profils" on profiles;
create policy "machine: profils" on profiles as restrictive for select to authenticated
  using (id = auth.uid() or ((select not is_machine()) and role <> 'machine'));
drop policy if exists "machine: profil fige" on profiles;
create policy "machine: profil fige" on profiles as restrictive for update to authenticated
  using ((select not is_machine())) with check (role <> 'machine');
drop policy if exists "machine: pas de transfert" on transfers;
create policy "machine: pas de transfert" on transfers as restrictive for all to authenticated
  using ((select not is_machine())) with check ((select not is_machine()) and not is_machine(to_user));

-- Deux fonctions contournent la RLS par construction
create or replace function copy_file(p_file_id uuid, p_target_scope text, p_folder_id uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare src files%rowtype; new_id uuid;
begin
  if auth.uid() is null then raise exception 'non authentifié'; end if;
  if is_machine() then raise exception 'accès refusé'; end if;
  if p_target_scope not in ('personal','shared') then raise exception 'scope invalide'; end if;
  select * into src from files where id = p_file_id and deleted_at is null;
  if not found then raise exception 'fichier introuvable'; end if;
  if not (src.scope = 'shared' or src.owner_id = auth.uid()) then raise exception 'accès refusé'; end if;
  insert into files (owner_id, folder_id, scope, name, mime_type, kind, size_bytes, r2_key, thumb_key, width, height, duration_seconds, content_hash, taken_at)
  values (auth.uid(), p_folder_id, p_target_scope, src.name, src.mime_type, src.kind, src.size_bytes, src.r2_key, src.thumb_key, src.width, src.height, src.duration_seconds, src.content_hash, src.taken_at)
  returning id into new_id;
  return new_id;
end; $$;
create or replace function recipient_has(p_to uuid, p_hashes text[]) returns setof text
language sql stable security definer set search_path = public as $$
  select distinct f.content_hash from files f
   where auth.uid() is not null and not is_machine() and cardinality(p_hashes) <= 500
     and f.content_hash = any (p_hashes) and f.deleted_at is null
     and (f.owner_id = p_to or f.scope = 'shared')
$$;
commit;
