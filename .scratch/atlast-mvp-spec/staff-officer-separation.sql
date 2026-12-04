-- AtLast team and group officers are kept apart (2026-12-04).
-- Someone who runs a group (Group Admin or Treasurer) cannot be on the AtLast
-- team (Steward or Support), and a team member cannot become a group officer:
-- the people who check on groups must not also run one.
-- Checked where roles are given: set_atlast_staff, set_member_role,
-- set_first_group_admin.

begin;

create or replace function is_group_officer(p_user_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from memberships where user_id = p_user_id
                 and role in ('group_admin', 'treasurer') and status = 'active')
$$;
revoke all on function is_group_officer(uuid) from public, anon, authenticated;
grant execute on function is_group_officer(uuid) to service_role;

CREATE OR REPLACE FUNCTION public.set_atlast_staff(p_owner_id uuid, p_user_id uuid, p_role text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_old text;
begin
  if atlast_role_of(p_owner_id) is distinct from 'owner' then
    raise exception 'Only the AtLast owner can manage the team.';
  end if;
  if not exists (select 1 from profiles where id = p_user_id) then raise exception 'Person not found.'; end if;
  if p_user_id = p_owner_id or coalesce((select is_system_admin from profiles where id = p_user_id), false) then
    raise exception 'The owner already has full access.';
  end if;
  select role into v_old from atlast_staff where user_id = p_user_id;

  if p_role is null then
    if v_old is null then raise exception 'This person is not on the AtLast team.'; end if;
    delete from atlast_steward_groups where steward_id = p_user_id;
    delete from atlast_staff where user_id = p_user_id;
  elsif p_role in ('steward', 'support') then
    if is_group_officer(p_user_id) then
      raise exception 'This person is a Group Admin or Treasurer. Someone who runs a group cannot also be on the AtLast team.';
    end if;
    insert into atlast_staff (user_id, role, added_by) values (p_user_id, p_role, p_owner_id)
    on conflict (user_id) do update set role = excluded.role;
    if p_role = 'support' then delete from atlast_steward_groups where steward_id = p_user_id; end if;
  else
    raise exception 'Unknown role.';
  end if;

  insert into audit_events (group_id, actor_id, action, entity_type, entity_id, metadata)
  values (null, p_owner_id, 'atlast.staff_changed', 'atlast_staff', p_user_id,
          jsonb_build_object('from', v_old, 'to', p_role));
  begin
    insert into notifications (user_id, kind, entity_id, params)
    values (p_user_id, 'atlast.staff_role', p_user_id, jsonb_build_object('role', p_role));
  exception when others then raise warning 'set_atlast_staff: notification failed: %', sqlerrm;
  end;
end $function$;

CREATE OR REPLACE FUNCTION public.set_member_role(p_group_id uuid, p_admin_id uuid, p_member_id uuid, p_role text)
 RETURNS memberships
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_row memberships;
  v_group groups;
begin
  if not exists (select 1 from memberships where group_id = p_group_id and user_id = p_admin_id
                 and role = 'group_admin' and status = 'active') then
    raise exception 'Only a Group Admin can appoint the Treasurer.';
  end if;
  if p_role not in ('treasurer', 'member') then raise exception 'Unknown role.'; end if;
  select * into v_row from memberships where group_id = p_group_id and user_id = p_member_id and status = 'active' for update;
  if v_row is null then raise exception 'That person is not an active member of this group.'; end if;
  if v_row.role = 'group_admin' then raise exception 'A Group Admin cannot also be the Treasurer.'; end if;
  if v_row.role = p_role then return v_row; end if;
  if p_role = 'treasurer' and exists (select 1 from atlast_staff where user_id = p_member_id) then
    raise exception 'This person is on the AtLast team, so they cannot be a Treasurer.';
  end if;

  if p_role = 'treasurer' then
    -- One Treasurer at a time: the previous one goes back to member.
    update memberships set role = 'member' where group_id = p_group_id and role = 'treasurer' and status = 'active';
  end if;
  update memberships set role = p_role where id = v_row.id returning * into v_row;

  insert into audit_events (group_id, actor_id, action, entity_type, entity_id, metadata)
  values (p_group_id, p_admin_id, 'membership.role_changed', 'membership', v_row.id,
          jsonb_build_object('member', p_member_id, 'role', p_role));
  select * into v_group from groups where id = p_group_id;
  begin
    perform notify_user(p_member_id, p_group_id, 'membership.role_changed', v_row.id,
      jsonb_build_object('role', p_role, 'group', v_group.name));
  exception when others then raise warning 'notification (role %) failed: %', v_row.id, sqlerrm; end;
  return v_row;
end;
$function$;

CREATE OR REPLACE FUNCTION public.set_first_group_admin(p_owner_id uuid, p_group_id uuid, p_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if atlast_role_of(p_owner_id) is distinct from 'owner' then
    raise exception 'Only the AtLast owner can do this.';
  end if;
  if not group_needs_first_admin(p_group_id) then raise exception 'This group already has a Group Admin.'; end if;
  if p_user_id = p_owner_id then raise exception 'The AtLast owner cannot also be a Group Admin.'; end if;
  if exists (select 1 from memberships where user_id = p_user_id and group_id <> p_group_id and status in ('active', 'pending')) then
    raise exception 'This person is already in another group. For now a person can be in one group only.';
  end if;
  if exists (select 1 from atlast_staff where user_id = p_user_id) then
    raise exception 'This person is on the AtLast team, so they cannot be a Group Admin.';
  end if;

  insert into memberships (user_id, group_id, role, status, decided_at)
  values (p_user_id, p_group_id, 'group_admin', 'active', now())
  on conflict (user_id, group_id) do update set role = 'group_admin', status = 'active', decided_at = now();

  insert into audit_events (group_id, actor_id, action, entity_type, entity_id, metadata)
  values (p_group_id, p_owner_id, 'group.first_admin_set', 'group', p_group_id, jsonb_build_object('user_id', p_user_id));
  begin
    insert into notifications (user_id, group_id, kind, entity_id, params)
    values (p_user_id, p_group_id, 'membership.role_changed', p_group_id,
            jsonb_build_object('role', 'group_admin', 'group', (select name from groups where id = p_group_id)));
  exception when others then raise warning 'set_first_group_admin: notification failed: %', sqlerrm;
  end;
end $function$;

commit;
