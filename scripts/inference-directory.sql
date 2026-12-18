-- Apply to the Inference Auth database only. Grant a verified UUID separately.
begin;
create schema if not exists inference_private;
revoke all on schema inference_private from public, anon, authenticated;
create table if not exists inference_private.readers (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text not null
);
alter table inference_private.readers enable row level security;
revoke all on inference_private.readers from public, anon, authenticated;

create or replace function public.inference_directory(probe boolean default true, page_start integer default 0)
returns table (id uuid, email text, joined timestamptz, last_login timestamptz, verified boolean)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not exists (
    select 1 from inference_private.readers r join auth.users u on u.id = r.user_id
    where u.id = auth.uid() and u.email_confirmed_at is not null
      and u.deleted_at is null and u.is_anonymous is false
      and (u.banned_until is null or u.banned_until < now())
      and lower(u.email) = lower(r.email) and lower(auth.jwt()->>'email') = lower(r.email)
  ) then
    raise insufficient_privilege using message = 'Administrator access required';
  end if;
  return query select u.id, u.email::text, u.created_at, u.last_sign_in_at, u.email_confirmed_at is not null
    from auth.users u where u.deleted_at is null and u.is_anonymous is false
    and (not probe or u.id = auth.uid())
    order by u.created_at, u.id limit 250 offset greatest(0,page_start);
end;
$$;
revoke all on function public.inference_directory(boolean,integer) from public, anon, authenticated;
grant execute on function public.inference_directory(boolean,integer) to authenticated;
notify pgrst, 'reload schema';
commit;
