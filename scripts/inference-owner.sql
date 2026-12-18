-- Inference Auth DB, after inference-directory.sql. No owner is granted by default.
begin;
alter table inference_private.readers add column if not exists can_manage boolean not null default false;
create or replace function public.inference_is_owner()
returns boolean language sql stable security definer set search_path='' as $$
  select exists (
    select 1 from inference_private.readers r join auth.users u on u.id=r.user_id
    where r.user_id=auth.uid() and r.can_manage
      and u.email_confirmed_at is not null and u.deleted_at is null
      and u.is_anonymous is false and (u.banned_until is null or u.banned_until<now())
      and lower(u.email)=lower(r.email) and lower(auth.jwt()->>'email')=lower(r.email)
  )
$$;
revoke all on function public.inference_is_owner() from public,anon,authenticated;
grant execute on function public.inference_is_owner() to authenticated;
notify pgrst,'reload schema';
commit;
