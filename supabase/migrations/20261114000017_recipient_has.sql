-- ============================================================
-- recipient_has : « l'autre a-t-il déjà ce fichier ? »
--
-- Avant d'envoyer, l'expéditeur demande quelles empreintes (content_hash)
-- le destinataire possède déjà, dans son espace perso ou dans le Commun.
-- Seules les empreintes reviennent : jamais un nom, un id ou une miniature
-- des fichiers de l'autre. La RLS de `files` reste intacte.
--
-- Sert à ne pas envoyer en double, et à prévenir les deux personnes.
-- ============================================================

create or replace function recipient_has(p_to uuid, p_hashes text[])
returns setof text
language sql
stable
security definer
set search_path = public
as $$
  select distinct f.content_hash
    from files f
   where auth.uid() is not null
     and cardinality(p_hashes) <= 500
     and f.content_hash = any (p_hashes)
     and f.deleted_at is null
     and (f.owner_id = p_to or f.scope = 'shared')
$$;

revoke all on function recipient_has(uuid, text[]) from public;
revoke all on function recipient_has(uuid, text[]) from anon;
grant execute on function recipient_has(uuid, text[]) to authenticated;
