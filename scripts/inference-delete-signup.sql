-- Apply only to the dedicated Inference Auth database, after inference-owner.sql.
-- The server alone can invoke this. No browser roles receive deletion privileges.
begin;
create or replace function public.inference_delete_signup(p_actor uuid,p_target uuid,p_email text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if p_actor is null or p_target is null or p_target=p_actor or p_email is null then return false; end if;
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
revoke all on function public.inference_delete_signup(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.inference_delete_signup(uuid,uuid,text) to service_role;
notify pgrst,'reload schema';
commit;
