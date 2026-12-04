-- Tasks, weekly recurrence templates, and occurrence history.

create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  created_by uuid not null,
  assigned_to uuid,
  title text not null,
  description text,
  priority text not null default 'medium',
  is_active boolean not null default true,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.task_recurrences (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  task_id uuid not null references public.tasks(id) on delete cascade,
  frequency text not null,
  interval int4 not null default 1,
  start_at timestamptz not null default now(),
  days_of_week int2[],
  day_of_month int2,
  ends_at timestamptz,
  next_occurrence timestamptz,
  timezone text not null default 'UTC',
  settings jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.task_occurrences (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  task_id uuid not null references public.tasks(id) on delete cascade,
  scheduled_at timestamptz not null,
  due_at timestamptz,
  status text not null default 'pending',
  completed_at timestamptz,
  completed_by uuid,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists tasks_workspace_active_idx on public.tasks(workspace_id) where is_active = true;
create index if not exists task_recurrences_task_idx on public.task_recurrences(task_id);
create index if not exists task_recurrences_workspace_idx on public.task_recurrences(workspace_id);
create index if not exists task_occurrences_workspace_status_idx on public.task_occurrences(workspace_id, status);
create index if not exists task_occurrences_task_idx on public.task_occurrences(task_id);
create index if not exists task_occurrences_workspace_scheduled_idx on public.task_occurrences(workspace_id, scheduled_at);

create or replace function public.set_tasks_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists tasks_updated_at on public.tasks;
create trigger tasks_updated_at
  before update on public.tasks
  for each row execute function public.set_tasks_updated_at();

drop trigger if exists task_occurrences_updated_at on public.task_occurrences;
create trigger task_occurrences_updated_at
  before update on public.task_occurrences
  for each row execute function public.set_tasks_updated_at();

alter table public.tasks enable row level security;
alter table public.task_recurrences enable row level security;
alter table public.task_occurrences enable row level security;

drop policy if exists tasks_select_workspace_members on public.tasks;
create policy tasks_select_workspace_members on public.tasks
  for select to authenticated using (public.is_workspace_member(workspace_id));
drop policy if exists tasks_insert_workspace_members on public.tasks;
create policy tasks_insert_workspace_members on public.tasks
  for insert to authenticated with check (
    public.is_workspace_member(workspace_id) and created_by = auth.uid()
  );
drop policy if exists tasks_update_workspace_members on public.tasks;
create policy tasks_update_workspace_members on public.tasks
  for update to authenticated using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));
drop policy if exists tasks_delete_workspace_members on public.tasks;
create policy tasks_delete_workspace_members on public.tasks
  for delete to authenticated using (public.is_workspace_member(workspace_id));

drop policy if exists task_recurrences_select_workspace_members on public.task_recurrences;
create policy task_recurrences_select_workspace_members on public.task_recurrences
  for select to authenticated using (public.is_workspace_member(workspace_id));
drop policy if exists task_recurrences_insert_workspace_members on public.task_recurrences;
create policy task_recurrences_insert_workspace_members on public.task_recurrences
  for insert to authenticated with check (public.is_workspace_member(workspace_id));
drop policy if exists task_recurrences_update_workspace_members on public.task_recurrences;
create policy task_recurrences_update_workspace_members on public.task_recurrences
  for update to authenticated using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));
drop policy if exists task_recurrences_delete_workspace_members on public.task_recurrences;
create policy task_recurrences_delete_workspace_members on public.task_recurrences
  for delete to authenticated using (public.is_workspace_member(workspace_id));

drop policy if exists task_occurrences_select_workspace_members on public.task_occurrences;
create policy task_occurrences_select_workspace_members on public.task_occurrences
  for select to authenticated using (public.is_workspace_member(workspace_id));
drop policy if exists task_occurrences_insert_workspace_members on public.task_occurrences;
create policy task_occurrences_insert_workspace_members on public.task_occurrences
  for insert to authenticated with check (public.is_workspace_member(workspace_id));
drop policy if exists task_occurrences_update_workspace_members on public.task_occurrences;
create policy task_occurrences_update_workspace_members on public.task_occurrences
  for update to authenticated using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));
drop policy if exists task_occurrences_delete_workspace_members on public.task_occurrences;
create policy task_occurrences_delete_workspace_members on public.task_occurrences
  for delete to authenticated using (public.is_workspace_member(workspace_id));

grant select, insert, update, delete on public.tasks to authenticated;
grant select, insert, update, delete on public.task_recurrences to authenticated;
grant select, insert, update, delete on public.task_occurrences to authenticated;

do $$
begin
  alter table public.task_occurrences
    drop constraint if exists task_occurrences_status_check;
  alter table public.task_occurrences
    add constraint task_occurrences_status_check
    check (status in ('pending', 'completed', 'cancelled'));

  alter table public.task_recurrences
    drop constraint if exists task_recurrences_frequency_check;
  alter table public.task_recurrences
    add constraint task_recurrences_frequency_check
    check (frequency in ('weekly'));

  alter table public.task_recurrences
    drop constraint if exists task_recurrences_interval_check;
  alter table public.task_recurrences
    add constraint task_recurrences_interval_check
    check (interval >= 1);
exception
  when check_violation then
    raise exception 'Existing task recurrence data conflicts with the supported task constraints';
end;
$$;

create or replace function public.create_task_atomic(
  p_workspace_id uuid,
  p_title text,
  p_assigned_to uuid,
  p_weekly boolean,
  p_timezone text,
  p_day_of_week int2
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_task_id uuid;
  v_now timestamptz := now();
  v_assigned_to uuid;
begin
  if not public.is_workspace_member(p_workspace_id) then raise exception 'Not a workspace member'; end if;
  if btrim(coalesce(p_title, '')) = '' then raise exception 'Task title is required'; end if;
  v_assigned_to := p_assigned_to;
  if v_assigned_to is not null and not exists (
    select 1 from public.workspace_members
    where workspace_id = p_workspace_id and user_id = v_assigned_to
  ) then raise exception 'Assigned user is not a workspace member'; end if;

  insert into public.tasks (workspace_id, created_by, assigned_to, title, is_active)
  values (p_workspace_id, auth.uid(), v_assigned_to, btrim(p_title), true)
  returning id into v_task_id;

  if p_weekly then
    insert into public.task_recurrences (
      workspace_id, task_id, frequency, interval, start_at,
      days_of_week, next_occurrence, timezone
    ) values (
      p_workspace_id, v_task_id, 'weekly', 1, v_now,
      array[p_day_of_week], v_now, coalesce(nullif(p_timezone, ''), 'UTC')
    );
  end if;

  insert into public.task_occurrences (
    workspace_id, task_id, scheduled_at, due_at, status
  ) values (
    p_workspace_id, v_task_id, v_now, v_now, 'pending'
  );
  return v_task_id;
end;
$$;

grant execute on function public.create_task_atomic(uuid, text, uuid, boolean, text, int2) to authenticated;

create or replace function public.complete_task_occurrence(p_occurrence_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_occurrence record;
  v_recurrence record;
  v_next_date timestamptz;
begin
  select * into v_occurrence
  from public.task_occurrences
  where id = p_occurrence_id
  for update;
  if v_occurrence.id is null then return; end if;
  if not public.is_workspace_member(v_occurrence.workspace_id) then raise exception 'Not a workspace member'; end if;
  if v_occurrence.status = 'completed' then return; end if;

  update public.task_occurrences
  set status = 'completed', completed_at = now(), completed_by = auth.uid(), updated_at = now()
  where id = p_occurrence_id;

  select * into v_recurrence
  from public.task_recurrences
  where task_id = v_occurrence.task_id
    and workspace_id = v_occurrence.workspace_id
  limit 1
  for update;

  if v_recurrence.id is not null then
    v_next_date := coalesce(v_recurrence.next_occurrence, v_occurrence.scheduled_at) + '7 days'::interval;
    if v_recurrence.ends_at is not null and v_next_date > v_recurrence.ends_at then
      update public.task_recurrences set next_occurrence = null where id = v_recurrence.id;
      return;
    end if;
    update public.task_recurrences set next_occurrence = v_next_date where id = v_recurrence.id;
    if not exists (
      select 1 from public.task_occurrences
      where task_id = v_occurrence.task_id
        and workspace_id = v_occurrence.workspace_id
        and status = 'pending'
        and scheduled_at = v_next_date
    ) then
      insert into public.task_occurrences (workspace_id, task_id, scheduled_at, due_at, status)
      values (v_occurrence.workspace_id, v_occurrence.task_id, v_next_date, v_next_date, 'pending');
    end if;
  end if;
end;
$$;

grant execute on function public.complete_task_occurrence(uuid) to authenticated;

create or replace function public.clear_completed_task_occurrences(p_workspace_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_workspace_member(p_workspace_id) then raise exception 'Not a workspace member'; end if;
  delete from public.task_occurrences
  where workspace_id = p_workspace_id and status = 'completed';
end;
$$;

grant execute on function public.clear_completed_task_occurrences(uuid) to authenticated;

do $$
begin
  begin alter publication supabase_realtime add table public.tasks;
  exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.task_recurrences;
  exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.task_occurrences;
  exception when duplicate_object then null; end;
end
$$;
