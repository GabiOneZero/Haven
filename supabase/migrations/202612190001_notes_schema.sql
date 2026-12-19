-- Notes shared between the members of a workspace.
--
-- The table may already exist in the environment (it is shared by the
-- validate_workspace_user_references trigger). This migration is additive
-- and idempotent: it never drops, rewrites or seeds existing data.

create table if not exists public.notes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  created_by uuid not null,
  title text,
  content text,
  visibility text,
  is_pinned boolean not null default false,
  is_archived boolean not null default false,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists notes_workspace_created_at_idx on public.notes(workspace_id, created_at desc);
create index if not exists notes_workspace_created_by_idx on public.notes(workspace_id, created_by);

create or replace function public.set_notes_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists notes_updated_at on public.notes;
create trigger notes_updated_at
  before update on public.notes
  for each row execute function public.set_notes_updated_at();

alter table public.notes enable row level security;

drop policy if exists notes_select_workspace_members on public.notes;
create policy notes_select_workspace_members on public.notes
  for select to authenticated using (public.is_workspace_member(workspace_id));
drop policy if exists notes_insert_workspace_members on public.notes;
create policy notes_insert_workspace_members on public.notes
  for insert to authenticated with check (
    public.is_workspace_member(workspace_id) and created_by = auth.uid()
  );
drop policy if exists notes_update_workspace_members on public.notes;
create policy notes_update_workspace_members on public.notes
  for update to authenticated using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));
drop policy if exists notes_delete_workspace_members on public.notes;
create policy notes_delete_workspace_members on public.notes
  for delete to authenticated using (public.is_workspace_member(workspace_id));

grant select, insert, update, delete on public.notes to authenticated;

do $$
begin
  begin alter publication supabase_realtime add table public.notes;
  exception when duplicate_object then null; end;
end
$$;
