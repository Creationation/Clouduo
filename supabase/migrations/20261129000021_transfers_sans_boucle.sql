-- 29/11 : depuis le 25/11, tout envoi a l'autre personne echouait en 500
-- « infinite recursion detected in policy for relation transfers ».
-- Chaine : creer un transfert verifie files -> la regle « read files awaiting me »
-- relit transfers -> la regle restrictive « machine: pas de transfert » contenait
-- une sous-requete (select not is_machine()), et Postgres refuse de revisiter une
-- table dont la regle contient une sous-requete. Meme regle, appel direct a la
-- fonction (security definer, sans sous-requete) : meme protection, plus de boucle.
begin;
drop policy if exists "machine: pas de transfert" on transfers;
create policy "machine: pas de transfert" on transfers as restrictive for all to authenticated
  using (not is_machine()) with check (not is_machine() and not is_machine(to_user));
commit;
