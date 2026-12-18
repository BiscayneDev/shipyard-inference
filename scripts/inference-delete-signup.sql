-- Apply only to the dedicated Inference Auth database, after inference-owner.sql.
-- Requires BOTH a verified owner JWT and the dedicated server-only secret.
-- Provision the SHA-256 digest of SHIPYARD_SITE_DELETE_SECRET separately.
-- Missing configuration denies every request.
begin;
create table if not exists inference_private.delete_guard (
  singleton boolean primary key default true check (singleton),
  digest bytea not null check (octet_length(digest)=32)
);
alter table inference_private.delete_guard enable row level security;
revoke all on inference_private.delete_guard from public, anon, authenticated;
create or replace function public.inference_delete_signup(p_target uuid,p_email text,p_guard text)
returns boolean language plpgsql security definer set search_path='' as $$
declare p_actor uuid := auth.uid();
begin
  if p_actor is null or p_target is null or p_target=p_actor or p_email is null then return false; end if;
  if public.inference_is_owner() is not true or p_guard is null or length(p_guard)<>64 or
    not exists (select 1 from inference_private.delete_guard where digest=sha256(convert_to(p_guard,'UTF8')))
    then return false; end if;
  perform 1 from inference_private.readers r join auth.users u on u.id=r.user_id
    where r.user_id=p_actor and r.can_manage and lower(r.email)=lower(u.email)
      and u.deleted_at is null and u.email_confirmed_at is not null and u.is_anonymous is false
      and (u.banned_until is null or u.banned_until<now()) for share of r,u;
  if not found then return false; end if;
  perform 1 from auth.users where id=p_target and email=p_email and deleted_at is null
    and is_anonymous is false for update;
  if not found or exists(select 1 from inference_private.readers where user_id=p_target) then return false; end if;
  delete from auth.users where id=p_target and email=p_email;
  return found;
end;
$$;
revoke all on function public.inference_delete_signup(uuid,text,text) from public,anon,authenticated;
grant execute on function public.inference_delete_signup(uuid,text,text) to authenticated;
notify pgrst,'reload schema';
commit;
