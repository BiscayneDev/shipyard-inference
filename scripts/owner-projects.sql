-- Gateway database. Existing ledger (shipyard_spend_windows) remains authoritative.
begin;
create table if not exists public.inference_project_settings (
  project_id text primary key check(length(project_id)>0),
  name text check (length(btrim(name)) between 1 and 64),
  daily_cap_usd numeric(13,6) check(daily_cap_usd between 0 and 1000000),
  updated_by uuid not null,
  updated_at timestamptz not null default now()
);
alter table public.inference_project_settings enable row level security;
revoke all on public.inference_project_settings from public, anon, authenticated;
grant select,insert,update on public.inference_project_settings to service_role;

-- One keyed read per admission, including a zero row when the project is new.
-- The console reads a page of only the projects with settings or spend today.
create or replace function public.inference_project_limits(p_day date,p_project text default null,p_offset integer default 0)
returns table(project_id text,name text,daily_cap_usd numeric,spent_usd numeric)
language sql stable security invoker set search_path='' as $$
  with ids as (
    select p_project as id where p_project is not null
    union all
    (select s.project_id from public.inference_project_settings s where p_project is null
     union select w.project_id from public.shipyard_spend_windows w where p_project is null and w.window_start=p_day)
  )
  select i.id,s.name,s.daily_cap_usd,coalesce(w.spent_usd,0)
  from ids i
  left join public.inference_project_settings s on s.project_id=i.id
  left join public.shipyard_spend_windows w on w.project_id=i.id and w.window_start=p_day
  order by i.id limit 250 offset greatest(p_offset,0);
$$;

-- Patch only submitted fields so renaming a project cannot reset its limit.
create or replace function public.inference_project_update(p_project text,p_patch jsonb,p_actor uuid)
returns void language sql volatile security invoker set search_path='' as $$
  insert into public.inference_project_settings as s(project_id,name,daily_cap_usd,updated_by)
  values(p_project,p_patch->>'name',(p_patch->>'dailyCapUsd')::numeric,p_actor)
  on conflict(project_id) do update set
    name=case when p_patch ? 'name' then excluded.name else s.name end,
    daily_cap_usd=case when p_patch ? 'dailyCapUsd' then excluded.daily_cap_usd else s.daily_cap_usd end,
    updated_by=excluded.updated_by,updated_at=now();
$$;
revoke all on function public.inference_project_limits(date,text,integer) from public,anon,authenticated;
revoke all on function public.inference_project_update(text,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.inference_project_limits(date,text,integer) to service_role;
grant execute on function public.inference_project_update(text,jsonb,uuid) to service_role;
notify pgrst,'reload schema';
commit;
