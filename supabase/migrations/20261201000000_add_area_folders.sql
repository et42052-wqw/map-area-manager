create table public.area_folders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null default auth.uid(),
  name text not null check (char_length(btrim(name)) between 1 and 80)
);

alter table public.areas
  add column folder_id uuid references public.area_folders(id) on delete set null;

create index areas_folder_id_idx on public.areas(folder_id);
create index area_folders_user_id_idx on public.area_folders(user_id);

alter table public.area_folders enable row level security;

revoke all on public.area_folders from anon, authenticated;
grant select, delete on public.area_folders to authenticated;
grant insert (name), update (name) on public.area_folders to authenticated;

create policy "Authenticated users can read area folders"
  on public.area_folders for select to authenticated
  using (true);

create policy "Admins and editors can create area folders"
  on public.area_folders for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.user_roles
      where user_id = (select auth.uid()) and role in ('admin', 'editor')
    )
  );

create policy "Admins and folder owners can rename area folders"
  on public.area_folders for update to authenticated
  using (
    exists (
      select 1 from public.user_roles r
      where r.user_id = (select auth.uid())
        and (r.role = 'admin' or (r.role = 'editor' and area_folders.user_id = r.user_id))
    )
  )
  with check (
    exists (
      select 1 from public.user_roles r
      where r.user_id = (select auth.uid())
        and (r.role = 'admin' or (r.role = 'editor' and area_folders.user_id = r.user_id))
    )
  );

create policy "Admins and folder owners can delete area folders"
  on public.area_folders for delete to authenticated
  using (
    exists (
      select 1 from public.user_roles r
      where r.user_id = (select auth.uid())
        and (r.role = 'admin' or (r.role = 'editor' and area_folders.user_id = r.user_id))
    )
  );

create function public.move_areas_to_folder(area_ids uuid[], target_folder_id uuid)
returns setof uuid
language sql
security invoker
set search_path = ''
as $$
  update public.areas
  set folder_id = target_folder_id
  where id = any(area_ids)
  returning id;
$$;

revoke execute on function public.move_areas_to_folder(uuid[], uuid) from public, anon;
grant execute on function public.move_areas_to_folder(uuid[], uuid) to authenticated;
