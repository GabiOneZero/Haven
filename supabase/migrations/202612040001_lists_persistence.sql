-- Lists persistence rules:
--   * one special shopping list per workspace (is_default + key = 'shopping');
--   * the special list cannot be renamed, archived or removed;
--   * lists are soft-deleted, items are hard-deleted;
--   * both workspace members can manage lists and items;
--   * list and item order is persisted atomically.

-- ---------------------------------------------------------------------------
-- 1. Clean up legacy data before enforcing the new rules.
-- ---------------------------------------------------------------------------

alter table public.lists
  add column if not exists key text,
  add column if not exists is_default boolean not null default false,
  add column if not exists sort_order integer not null default 0,
  add column if not exists deleted_at timestamptz;

alter table public.list_items
  add column if not exists deleted_at timestamptz;

-- Items used to be soft-deleted. They are now physical deletions.
delete from public.list_items
where deleted_at is not null;

-- Make sure only the shopping list can remain as the special list. The old
-- trigger blocks changing is_default, so it is temporarily disabled if it
-- already exists.
do $$
begin
  if exists (
    select 1
    from pg_trigger
    where tgname = 'lists_protect_default'
      and tgrelid = 'public.lists'::regclass
  ) then
    alter table public.lists disable trigger lists_protect_default;
  end if;

  update public.lists
  set is_default = false,
      key = null
  where is_default
    and key is distinct from 'shopping';

  if exists (
    select 1
    from pg_trigger
    where tgname = 'lists_protect_default'
      and tgrelid = 'public.lists'::regclass
  ) then
    alter table public.lists enable trigger lists_protect_default;
  end if;
end
$$;

-- ---------------------------------------------------------------------------
-- 2. Uniqueness and lookup indexes.
-- ---------------------------------------------------------------------------

create unique index if not exists lists_one_default_per_workspace
  on public.lists(workspace_id)
  where is_default;

create unique index if not exists lists_workspace_key_unique
  on public.lists(workspace_id, key)
  where key is not null
    and coalesce(deleted_at, 'infinity'::timestamptz) = 'infinity'::timestamptz;

create index if not exists lists_workspace_active_idx
  on public.lists(workspace_id, sort_order)
  where coalesce(deleted_at, 'infinity'::timestamptz) = 'infinity'::timestamptz;

create index if not exists list_items_list_active_idx
  on public.list_items(list_id, position)
  where coalesce(deleted_at, 'infinity'::timestamptz) = 'infinity'::timestamptz;

-- ---------------------------------------------------------------------------
-- 3. Timestamps.
-- ---------------------------------------------------------------------------

create or replace function public.set_lists_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists lists_updated_at on public.lists;
create trigger lists_updated_at
  before update on public.lists
  for each row execute function public.set_lists_updated_at();

drop trigger if exists list_items_updated_at on public.list_items;
create trigger list_items_updated_at
  before update on public.list_items
  for each row execute function public.set_lists_updated_at();

-- ---------------------------------------------------------------------------
-- 4. Special list protection.
-- ---------------------------------------------------------------------------

create or replace function public.prevent_special_list_insert()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if (coalesce(new.is_default, false) or new.key is not null)
     and current_user not in ('postgres', 'supabase_admin') then
    raise exception 'Special lists can only be created by the system';
  end if;

  if coalesce(new.is_default, false) and new.key is distinct from 'shopping' then
    raise exception 'The default list must be the shopping list';
  end if;

  return new;
end;
$$;

drop trigger if exists lists_prevent_special_insert on public.lists;
create trigger lists_prevent_special_insert
  before insert on public.lists
  for each row execute function public.prevent_special_list_insert();

create or replace function public.prevent_default_list_mutation()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if coalesce(old.is_default, false) then
      raise exception 'The default shopping list is protected';
    end if;
    raise exception 'Lists must be soft-deleted, not deleted';
  end if;

  if new.workspace_id is distinct from old.workspace_id then
    raise exception 'A list cannot change workspace';
  end if;

  if old.deleted_at is not null and new.deleted_at is null
     and current_user not in ('postgres', 'supabase_admin') then
    raise exception 'A deleted list cannot be restored';
  end if;

  if new.deleted_at is distinct from old.deleted_at
     and current_user not in ('postgres', 'supabase_admin') then
    raise exception 'Lists must be deleted through delete_list';
  end if;

  if old.key is null and new.key is not null
     and current_user not in ('postgres', 'supabase_admin') then
    raise exception 'A special key can only be assigned by the system';
  end if;

  if not coalesce(old.is_default, false) and coalesce(new.is_default, false)
     and current_user not in ('postgres', 'supabase_admin') then
    raise exception 'A list cannot be promoted to default';
  end if;

  if coalesce(old.is_default, false) then
    if new.is_default is distinct from old.is_default then
      raise exception 'The default shopping list is protected';
    end if;
    if new.key is distinct from old.key then
      raise exception 'The default shopping list is protected';
    end if;
    if new.name is distinct from old.name then
      raise exception 'The default shopping list is protected';
    end if;
    if new.type is distinct from old.type then
      raise exception 'The default shopping list is protected';
    end if;
    if coalesce(new.deleted_at, 'infinity'::timestamptz) != 'infinity'::timestamptz then
      raise exception 'The default shopping list is protected';
    end if;
    if coalesce(new.is_archived, false) then
      raise exception 'The default shopping list is protected';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists lists_protect_default on public.lists;
create trigger lists_protect_default
  before update or delete on public.lists
  for each row execute function public.prevent_default_list_mutation();

-- ---------------------------------------------------------------------------
-- 5. Ensure every workspace has its empty shopping list.
-- ---------------------------------------------------------------------------

create or replace function public.ensure_workspace_lists(p_workspace_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shopping_id uuid;
begin
  if not public.is_workspace_member(p_workspace_id) then
    raise exception 'Not a workspace member';
  end if;

  -- Look for the shopping row first, including a soft-deleted one, so the
  -- function never creates a second shopping list for the same workspace.
  select id
    into v_shopping_id
  from public.lists
  where workspace_id = p_workspace_id
    and key = 'shopping'
  order by (deleted_at is null) desc, created_at asc
  limit 1;

  if v_shopping_id is null then
    insert into public.lists (
      workspace_id, key, name, type, is_default, sort_order,
      created_by, created_at, updated_at
    )
    values (
      p_workspace_id, 'shopping', 'Compra', 'shopping', true, 0,
      auth.uid(), now(), now()
    )
    on conflict do nothing;

    return;
  end if;

  -- Repair a shopping row left in an inconsistent state by older versions.
  update public.lists
  set is_default = true,
      deleted_at = null,
      is_archived = false
  where id = v_shopping_id
    and (
      is_default = false
      or deleted_at is not null
      or coalesce(is_archived, false) = true
    );
end;
$$;

revoke all on function public.ensure_workspace_lists(uuid) from anon, authenticated;
grant execute on function public.ensure_workspace_lists(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Row level security.
-- ---------------------------------------------------------------------------

alter table public.lists enable row level security;
alter table public.list_items enable row level security;

-- Replace every previous policy so legacy permissive rules cannot survive.
do $$
declare
  policy_row record;
begin
  for policy_row in
    select tablename, policyname
    from pg_policies
    where schemaname = 'public'
      and tablename in ('lists', 'list_items')
  loop
    execute format('drop policy if exists %I on public.%I', policy_row.policyname, policy_row.tablename);
  end loop;
end
$$;

create policy lists_select_workspace_members
  on public.lists
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

create policy lists_insert_workspace_members
  on public.lists
  for insert
  to authenticated
  with check (
    public.is_workspace_member(workspace_id)
    and coalesce(is_default, false) = false
    and key is null
    and deleted_at is null
    and coalesce(is_archived, false) = false
    and created_by = auth.uid()
  );

create policy lists_update_workspace_members
  on public.lists
  for update
  to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));

create policy list_items_select_workspace_members
  on public.list_items
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

create policy list_items_insert_workspace_members
  on public.list_items
  for insert
  to authenticated
  with check (
    public.is_workspace_member(workspace_id)
    and created_by = auth.uid()
    and exists (
      select 1
      from public.lists l
      where l.id = list_id
        and l.workspace_id = workspace_id
        and l.deleted_at is null
    )
  );

create policy list_items_update_workspace_members
  on public.list_items
  for update
  to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (
    public.is_workspace_member(workspace_id)
    and exists (
      select 1
      from public.lists l
      where l.id = list_id
        and l.workspace_id = workspace_id
        and l.deleted_at is null
    )
  );

create policy list_items_delete_workspace_members
  on public.list_items
  for delete
  to authenticated
  using (public.is_workspace_member(workspace_id));

revoke all on public.lists from anon;
revoke all on public.list_items from anon;
revoke delete on public.lists from authenticated;
grant select, insert, update on public.lists to authenticated;
grant select, insert, update, delete on public.list_items to authenticated;

-- ---------------------------------------------------------------------------
-- 7. Atomic operations used by the client and the offline queue.
-- ---------------------------------------------------------------------------

create or replace function public.delete_list(p_list_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_workspace_id uuid;
  v_is_default boolean;
begin
  select workspace_id, is_default
    into v_workspace_id, v_is_default
  from public.lists
  where id = p_list_id;

  if v_workspace_id is null then
    return;
  end if;

  if not public.is_workspace_member(v_workspace_id) then
    raise exception 'Not a workspace member';
  end if;

  if v_is_default then
    raise exception 'The default shopping list is protected';
  end if;

  update public.lists
  set deleted_at = coalesce(deleted_at, now()),
      is_archived = true
  where id = p_list_id;

  delete from public.list_items
  where list_id = p_list_id;
end;
$$;

revoke all on function public.delete_list(uuid) from anon, authenticated;
grant execute on function public.delete_list(uuid) to authenticated;

create or replace function public.reorder_lists(p_workspace_id uuid, p_list_ids uuid[])
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_index integer := 0;
begin
  if not public.is_workspace_member(p_workspace_id) then
    raise exception 'Not a workspace member';
  end if;

  if p_list_ids is null or coalesce(array_length(p_list_ids, 1), 0) = 0 then
    return;
  end if;

  -- Missing or already deleted lists are skipped so an offline queue can still
  -- finish after a concurrent deletion on the other device. ORDINALITY keeps
  -- the order of the client payload; DISTINCT would not.
  for v_id in
    select value
    from unnest(p_list_ids) with ordinality as ids(value, ordinal)
    order by ordinal
  loop
    update public.lists
    set sort_order = v_index
    where id = v_id
      and workspace_id = p_workspace_id
      and deleted_at is null;

    if found then
      v_index := v_index + 1;
    end if;
  end loop;
end;
$$;

revoke all on function public.reorder_lists(uuid, uuid[]) from anon, authenticated;
grant execute on function public.reorder_lists(uuid, uuid[]) to authenticated;

create or replace function public.reorder_list_items(p_list_id uuid, p_item_ids uuid[])
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_workspace_id uuid;
  v_id uuid;
  v_index integer := 0;
begin
  select workspace_id
    into v_workspace_id
  from public.lists
  where id = p_list_id
    and deleted_at is null;

  if v_workspace_id is null then
    return;
  end if;

  if not public.is_workspace_member(v_workspace_id) then
    raise exception 'Not a workspace member';
  end if;

  if p_item_ids is null or coalesce(array_length(p_item_ids, 1), 0) = 0 then
    return;
  end if;

  -- Missing items are skipped; a concurrent hard delete should not block the
  -- rest of an offline reorder. ORDINALITY preserves the client payload order.
  for v_id in
    select value
    from unnest(p_item_ids) with ordinality as ids(value, ordinal)
    order by ordinal
  loop
    update public.list_items
    set position = v_index
    where id = v_id
      and list_id = p_list_id;

    if found then
      v_index := v_index + 1;
    end if;
  end loop;
end;
$$;

revoke all on function public.reorder_list_items(uuid, uuid[]) from anon, authenticated;
grant execute on function public.reorder_list_items(uuid, uuid[]) to authenticated;

-- ---------------------------------------------------------------------------
-- 8. Realtime.
-- ---------------------------------------------------------------------------

do $$
begin
  begin
    alter publication supabase_realtime add table public.lists;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.list_items;
  exception when duplicate_object then null;
  end;
end
$$;
