-- Kotoba : préparation de la base Supabase (à exécuter une seule fois dans « SQL Editor » → « New query » → Run).
-- Une ligne par utilisateur, contenant le document synchronisé (cartes, mots, réglages, bibliothèque, découvertes).

create table if not exists public.kotoba_sync (
  user_id uuid primary key references auth.users (id) on delete cascade,
  doc jsonb not null,
  rev bigint not null default 1,
  updated_at timestamptz not null default now()
);

-- Chaque compte ne voit et ne modifie que sa propre ligne
alter table public.kotoba_sync enable row level security;

drop policy if exists "kotoba_sync_select_own" on public.kotoba_sync;
drop policy if exists "kotoba_sync_insert_own" on public.kotoba_sync;
drop policy if exists "kotoba_sync_update_own" on public.kotoba_sync;
drop policy if exists "kotoba_sync_delete_own" on public.kotoba_sync;
create policy "kotoba_sync_select_own" on public.kotoba_sync for select to authenticated using ((select auth.uid()) = user_id);
create policy "kotoba_sync_insert_own" on public.kotoba_sync for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "kotoba_sync_update_own" on public.kotoba_sync for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "kotoba_sync_delete_own" on public.kotoba_sync for delete to authenticated using ((select auth.uid()) = user_id);

revoke all on public.kotoba_sync from anon;
grant select, insert, update, delete on public.kotoba_sync to authenticated;

-- « Supprimer mon compte » : efface le compte et, par cascade, ses données
create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;
  delete from auth.users where id = auth.uid();
end;
$$;

revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;
