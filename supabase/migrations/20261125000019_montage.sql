-- BubuMontage : l'etat publie par le PC et les ordres envoyes par le telephone.
-- Reserve au compte machine ; Diego et Vesna ne voient rien de ces tables.
begin;
create table if not exists montage_etat (
  owner uuid primary key default auth.uid() references profiles(id) on delete cascade,
  data jsonb not null, maj timestamptz not null default now()
);
create table if not exists montage_commandes (
  id bigint generated always as identity primary key,
  owner uuid not null default auth.uid() references profiles(id) on delete cascade,
  chemin text not null check (length(chemin) < 120),
  params jsonb not null default '{}' check (length(params::text) < 8000),
  statut text not null default 'nouveau' check (statut in ('nouveau','fait','erreur')),
  reponse text, cree_le timestamptz not null default now(), fait_le timestamptz
);
create index if not exists montage_commandes_file on montage_commandes (owner, id) where statut = 'nouveau';
alter table montage_etat enable row level security;
alter table montage_commandes enable row level security;
drop policy if exists "montage etat" on montage_etat;
create policy "montage etat" on montage_etat for all to authenticated
  using (owner = auth.uid() and (select is_machine())) with check (owner = auth.uid() and (select is_machine()));
drop policy if exists "montage commandes" on montage_commandes;
create policy "montage commandes" on montage_commandes for all to authenticated
  using (owner = auth.uid() and (select is_machine())) with check (owner = auth.uid() and (select is_machine()));
revoke all on montage_etat, montage_commandes from anon;
grant select, insert, update on montage_etat, montage_commandes to authenticated;
commit;
