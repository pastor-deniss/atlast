begin;
-- ATLAST STAFF ROLES (2026-12-04). Product owner's decision: the Founder &
-- Owner plus a small team oversee all groups.
--
--   owner    profiles.is_system_admin (unchanged). Everything, and the only
--            one who adds/removes staff and assigns Stewards to groups.
--   steward  Looks after the groups assigned to them (one Steward per
--            group): reads everything in those groups, locks rules, opens
--            and decides rule-change votes, gives access codes there.
--   support  Reads every group and gives access codes in any group (PIN
--            resets when a group's own officers can't). Cannot change rules.
--
-- Nobody acts as AtLast in a group where they are the Group Admin or the
-- Treasurer. Staff changes are audit events and notify the person.
--
-- Reads: every RLS policy that let the AtLast admin read a group now uses
-- can_oversee_group(group_id) instead of is_system_admin().

create table if not exists atlast_staff (
  user_id     uuid primary key references profiles(id),
  role        text not null check (role in ('steward', 'support')),
  added_by    uuid not null references profiles(id),
  added_at    timestamptz not null default now()
);
alter table atlast_staff enable row level security;

create table if not exists atlast_steward_groups (
  group_id     uuid primary key references groups(id),   -- one Steward per group
  steward_id   uuid not null references atlast_staff(user_id) on delete cascade,
  assigned_by  uuid not null references profiles(id),
  assigned_at  timestamptz not null default now()
);
alter table atlast_steward_groups enable row level security;

-- ---------------------------------------------------------------- helpers

create or replace function atlast_role_of(p_user_id uuid) returns text
language sql stable security definer set search_path = public as $$
  select case
    when coalesce((select is_system_admin from profiles where id = p_user_id), false) then 'owner'
    else (select role from atlast_staff where user_id = p_user_id)
  end
$$;

create or replace function is_atlast_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select atlast_role_of(auth.uid()) is not null
$$;

-- Read access to a group for AtLast (owner, support, or its Steward).
create or replace function atlast_can_oversee(p_user_id uuid, p_group_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select case atlast_role_of(p_user_id)
    when 'owner' then true
    when 'support' then true
    when 'steward' then exists (select 1 from atlast_steward_groups where group_id = p_group_id and steward_id = p_user_id)
    else false
  end
$$;

create or replace function can_oversee_group(p_group_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select atlast_can_oversee(auth.uid(), p_group_id)
$$;

-- Rule actions for a group: owner, or its Steward; never its own officers.
create or replace function atlast_admin_check_for_group(p_user_id uuid, p_group_id uuid) returns void
language plpgsql stable security definer set search_path = public as $$
declare v_role text := atlast_role_of(p_user_id);
begin
  if not (v_role = 'owner'
          or (v_role = 'steward' and exists (select 1 from atlast_steward_groups
                                             where group_id = p_group_id and steward_id = p_user_id))) then
    raise exception 'Only the AtLast Steward of this group or the AtLast owner can do this.';
  end if;
  if exists (select 1 from memberships where group_id = p_group_id and user_id = p_user_id
             and role in ('group_admin', 'treasurer') and status = 'active') then
    raise exception 'You are an officer of this group, so you cannot also act as AtLast for it.';
  end if;
end $$;

-- AtLast notifications about a group go to the owner(s) and its Steward.
create or replace function notify_atlast_admins(p_group_id uuid, p_kind text, p_entity_id uuid, p_params jsonb)
returns void language sql security definer set search_path = public as $$
  insert into notifications (user_id, group_id, kind, entity_id, params)
  select p.id, p_group_id, p_kind, p_entity_id, p_params from profiles p where p.is_system_admin
  union
  select s.steward_id, p_group_id, p_kind, p_entity_id, p_params from atlast_steward_groups s where s.group_id = p_group_id
$$;

-- ---------------------------------------------------------- owner actions

create or replace function set_atlast_staff(p_owner_id uuid, p_user_id uuid, p_role text) returns void
language plpgsql security definer set search_path = public as $$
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
end $$;

create or replace function assign_group_steward(p_owner_id uuid, p_group_id uuid, p_steward_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_old uuid; v_group text;
begin
  if atlast_role_of(p_owner_id) is distinct from 'owner' then
    raise exception 'Only the AtLast owner can assign Stewards.';
  end if;
  select name into v_group from groups where id = p_group_id;
  if v_group is null then raise exception 'Group not found.'; end if;
  select steward_id into v_old from atlast_steward_groups where group_id = p_group_id;

  if p_steward_id is null then
    delete from atlast_steward_groups where group_id = p_group_id;
  else
    if atlast_role_of(p_steward_id) is distinct from 'steward' then
      raise exception 'Make this person a Steward first.';
    end if;
    if exists (select 1 from memberships where group_id = p_group_id and user_id = p_steward_id
               and role in ('group_admin', 'treasurer') and status = 'active') then
      raise exception 'This person is an officer of this group, so they cannot be its Steward.';
    end if;
    insert into atlast_steward_groups (group_id, steward_id, assigned_by) values (p_group_id, p_steward_id, p_owner_id)
    on conflict (group_id) do update set steward_id = excluded.steward_id, assigned_by = excluded.assigned_by, assigned_at = now();
  end if;

  insert into audit_events (group_id, actor_id, action, entity_type, entity_id, metadata)
  values (p_group_id, p_owner_id, 'atlast.steward_assigned', 'group', p_group_id,
          jsonb_build_object('from', v_old, 'to', p_steward_id));
  if p_steward_id is not null and p_steward_id is distinct from v_old then
    begin
      insert into notifications (user_id, group_id, kind, entity_id, params)
      values (p_steward_id, p_group_id, 'atlast.steward_assigned', p_group_id, jsonb_build_object('group', v_group));
    exception when others then raise warning 'assign_group_steward: notification failed: %', sqlerrm;
    end;
  end if;
end $$;

-- ---------------------------------------------------------- access codes
-- AtLast staff may give codes: owner and support in any group, a Steward in
-- their groups. The owner may also invite a person with no group (a new
-- staff member): group_id is null and redeeming files no application.

alter table access_codes alter column group_id drop not null;

create or replace function issue_access_code(
  p_group_id uuid, p_issuer_id uuid, p_user_id uuid, p_phone text,
  p_first_name text, p_last_name text, p_code_hash text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_kind text;
  v_phone text;
  v_existing uuid;
  v_target_status text;
  v_issuer_name text;
  v_target_name text;
  v_row access_codes;
begin
  if p_group_id is null then
    if atlast_role_of(p_issuer_id) is distinct from 'owner' or p_user_id is not null then
      raise exception 'Choose a group.';
    end if;
  else
    if not exists (select 1 from groups where id = p_group_id) then raise exception 'Group not found.'; end if;
    if not (
      exists (select 1 from memberships where group_id = p_group_id and user_id = p_issuer_id
              and role in ('group_admin', 'treasurer') and status = 'active')
      or atlast_can_oversee(p_issuer_id, p_group_id)
    ) then
      raise exception 'Only a Group Admin or the Treasurer can give out access codes.';
    end if;
  end if;
  if p_code_hash is null or length(p_code_hash) <> 64 then raise exception 'Invalid code.'; end if;

  if p_user_id is not null then
    v_kind := 'reset';
    if p_user_id = p_issuer_id then
      raise exception 'You cannot give yourself a code. Ask another Group Admin, the Treasurer or AtLast.';
    end if;
    select status into v_target_status from memberships where group_id = p_group_id and user_id = p_user_id;
    if v_target_status is null or v_target_status not in ('active', 'pending') then
      raise exception 'This person is not a member of the group.';
    end if;
    select phone, trim(first_name || ' ' || last_name) into v_phone, v_target_name from profiles where id = p_user_id;
  else
    v_kind := 'invite';
    v_phone := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
    if length(v_phone) < 9 or length(v_phone) > 15 then raise exception 'Enter a valid phone number.'; end if;
    if coalesce(trim(p_first_name), '') = '' or coalesce(trim(p_last_name), '') = '' then
      raise exception 'Enter their first and last name.';
    end if;
    select id into v_existing from profiles where phone = v_phone;
    if v_existing is not null then
      raise exception 'This number already has an AtLast account. Open their profile in Members to give a PIN reset code.';
    end if;
    v_target_name := trim(p_first_name) || ' ' || trim(p_last_name);
  end if;

  update access_codes set revoked_at = now()
  where phone = v_phone and used_at is null and revoked_at is null;

  insert into access_codes (group_id, kind, phone, user_id, first_name, last_name, code_hash, issued_by)
  values (p_group_id, v_kind, v_phone, p_user_id,
          case when v_kind = 'invite' then trim(p_first_name) end,
          case when v_kind = 'invite' then trim(p_last_name) end,
          p_code_hash, p_issuer_id)
  returning * into v_row;

  insert into audit_events (group_id, actor_id, action, entity_type, entity_id, metadata)
  values (p_group_id, p_issuer_id, 'access_code.issued', 'access_code', v_row.id,
          jsonb_build_object('kind', v_kind, 'user_id', p_user_id, 'name', v_target_name));

  if v_kind = 'reset' then
    select trim(first_name || ' ' || last_name) into v_issuer_name from profiles where id = p_issuer_id;
    begin
      insert into notifications (user_id, group_id, kind, entity_id, params)
      values (p_user_id, p_group_id, 'access.reset_issued', v_row.id, jsonb_build_object('by', v_issuer_name));
      insert into notifications (user_id, group_id, kind, entity_id, params)
      select m.user_id, p_group_id, 'access.reset_issued_officer', v_row.id,
             jsonb_build_object('by', v_issuer_name, 'member', v_target_name)
      from memberships m
      where m.group_id = p_group_id and m.status = 'active' and m.role in ('group_admin', 'treasurer')
        and m.user_id not in (p_issuer_id, p_user_id);
    exception when others then
      raise warning 'issue_access_code: notification failed: %', sqlerrm;
    end;
  end if;

  return jsonb_build_object('id', v_row.id, 'kind', v_kind, 'name', v_target_name, 'expires_at', v_row.expires_at);
end $$;

create or replace function consume_access_code(p_code_id uuid, p_user_id uuid) returns void
language plpgsql security definer set search_path = public, auth as $$
declare
  v_row access_codes;
begin
  update access_codes set used_at = now()
  where id = p_code_id and used_at is null and revoked_at is null
  returning * into v_row;
  if v_row.id is null then raise exception 'That code has already been used.'; end if;

  if v_row.kind = 'invite' then
    if v_row.group_id is not null then
      insert into memberships (user_id, group_id, role, status)
      values (p_user_id, v_row.group_id, 'member', 'pending')
      on conflict do nothing;
    end if;
  else
    delete from auth.sessions where user_id = p_user_id;
  end if;

  insert into audit_events (group_id, actor_id, action, entity_type, entity_id, metadata)
  values (v_row.group_id, p_user_id, 'access_code.used', 'access_code', v_row.id,
          jsonb_build_object('kind', v_row.kind));
end $$;

-- ---------------------------------------------------------- read policies


-- ---------------------------------------------------------- read policies
-- From the live policies: is_system_admin() -> can_oversee_group(<that row's group>).
alter policy announcements_select_members on announcements using ((can_oversee_group(group_id) OR ((status = ANY (ARRAY['active'::text, 'archived'::text])) AND is_active_member(group_id)) OR ((status = 'draft'::text) AND (is_group_admin(group_id) OR is_group_treasurer(group_id)))));
alter policy audit_events_select on audit_events using ((is_group_admin(group_id) OR can_oversee_group(group_id)));
alter policy group_balance_checks_select on group_balance_checks using ((is_group_admin(group_id) OR is_group_treasurer(group_id) OR can_oversee_group(group_id)));
alter policy group_rule_changes_select on group_rule_changes using ((is_active_member(group_id) OR can_oversee_group(group_id)));
alter policy group_spend_approvers_select on group_spend_approvers using ((EXISTS ( SELECT 1
   FROM group_spend_requests r
  WHERE ((r.id = group_spend_approvers.request_id) AND (is_active_member(r.group_id) OR can_oversee_group(r.group_id))))));
alter policy group_spend_requests_select on group_spend_requests using ((is_active_member(group_id) OR can_oversee_group(group_id)));
alter policy loan_clarification_requests_select on loan_clarification_requests using (((reviewer_id = auth.uid()) OR is_group_admin(( SELECT l.group_id
   FROM loans l
  WHERE (l.id = loan_clarification_requests.loan_id))) OR can_oversee_group((select l.group_id from loans l where l.id = loan_clarification_requests.loan_id))));
alter policy loan_reviewers_select on loan_reviewers using (((reviewer_id = auth.uid()) OR is_group_admin(( SELECT l.group_id
   FROM loans l
  WHERE (l.id = loan_reviewers.loan_id))) OR can_oversee_group((select l.group_id from loans l where l.id = loan_reviewers.loan_id))));
alter policy loans_select on loans using ((is_active_member(group_id) OR can_oversee_group(group_id)));
alter policy member_complaints_select on member_complaints using (((member_id = auth.uid()) OR is_group_admin(group_id) OR can_oversee_group(group_id)));
alter policy memberships_select on memberships using (((user_id = auth.uid()) OR is_group_admin(group_id) OR can_oversee_group(group_id) OR ((status = 'active'::text) AND is_active_member(group_id)) OR ((status = 'pending'::text) AND is_active_member(group_id) AND (EXISTS ( SELECT 1
   FROM motions mo
  WHERE (mo.subject_membership_id = memberships.id))))));
alter policy motions_select on motions using ((is_active_member(group_id) OR can_oversee_group(group_id)));
alter policy profiles_select_full on profiles using (((id = auth.uid()) OR is_group_admin_of(id) OR (is_system_admin() or (is_atlast_staff() and exists (select 1 from memberships m where m.user_id = profiles.id and can_oversee_group(m.group_id))))));
alter policy profit_shareout_lines_select on profit_shareout_lines using ((EXISTS ( SELECT 1
   FROM profit_shareouts s
  WHERE ((s.id = profit_shareout_lines.shareout_id) AND (is_active_member(s.group_id) OR can_oversee_group(s.group_id))))));
alter policy profit_shareouts_select on profit_shareouts using ((is_active_member(group_id) OR can_oversee_group(group_id)));
alter policy reconciliation_cases_select on reconciliation_cases using ((is_group_admin(group_id) OR is_group_treasurer(group_id) OR can_oversee_group(group_id)));
alter policy transactions_select on transactions using ((is_active_member(group_id) OR can_oversee_group(group_id)));

-- ---------------------------------------------------------- views
-- Same change in the views that checked is_system_admin() themselves.
create or replace view profiles_public with (security_invoker = false) as
SELECT id,
    first_name,
    last_name,
    photo_url
   FROM profiles
  WHERE ((id = auth.uid()) OR shares_active_group(id) OR (is_system_admin() or (is_atlast_staff() and exists (select 1 from memberships m where m.user_id = profiles.id and can_oversee_group(m.group_id)))) OR is_group_admin_reviewing(id) OR is_voting_on_applicant(id));
create or replace view motion_tallies with (security_invoker = false) as
SELECT v.motion_id,
    count(*) FILTER (WHERE (v.choice = 'approve'::text)) AS approve_count,
    count(*) FILTER (WHERE (v.choice = 'decline'::text)) AS decline_count
   FROM (votes v
     JOIN motions mo ON ((mo.id = v.motion_id)))
  WHERE (is_active_member(mo.group_id) OR can_oversee_group(mo.group_id))
  GROUP BY v.motion_id;
create or replace view loan_review_progress with (security_invoker = false) as
SELECT lr.loan_id,
    array_agg(lr.decision ORDER BY lr.assigned_at) AS reviewer_decisions
   FROM (loan_reviewers lr
     JOIN loans l ON ((l.id = lr.loan_id)))
  WHERE (is_active_member(l.group_id) OR can_oversee_group(l.group_id))
  GROUP BY lr.loan_id;
create or replace view loan_clarification_messages with (security_invoker = false) as
SELECT lcr.loan_id,
    lcr.message,
    lcr.created_at
   FROM (loan_clarification_requests lcr
     JOIN loans l ON ((l.id = lcr.loan_id)))
  WHERE (is_active_member(l.group_id) OR can_oversee_group(l.group_id));
create or replace view group_rule_change_tallies with (security_invoker = false) as
SELECT c.id AS change_id,
    (count(v.*) FILTER (WHERE (v.choice = 'approve'::text)))::integer AS approve_count,
    (count(v.*) FILTER (WHERE (v.choice = 'decline'::text)))::integer AS decline_count
   FROM (group_rule_changes c
     LEFT JOIN group_rule_change_votes v ON ((v.change_id = c.id)))
  WHERE (is_active_member(c.group_id) OR can_oversee_group(c.group_id))
  GROUP BY c.id;


-- The team list: the owner and staff can read it; nobody writes directly.
drop policy if exists atlast_staff_select on atlast_staff;
create policy atlast_staff_select on atlast_staff for select to authenticated using (is_atlast_staff());
drop policy if exists atlast_steward_groups_select on atlast_steward_groups;
create policy atlast_steward_groups_select on atlast_steward_groups for select to authenticated using (is_atlast_staff());
revoke insert, update, delete on atlast_staff, atlast_steward_groups from anon, authenticated;
grant select on atlast_staff, atlast_steward_groups to authenticated;

-- Security-definer functions: service_role only, except the two read
-- helpers the policies above need.
do $$
declare f text;
begin
  foreach f in array array[
    'set_atlast_staff(uuid, uuid, text)',
    'assign_group_steward(uuid, uuid, uuid)',
    'atlast_admin_check_for_group(uuid, uuid)',
    'notify_atlast_admins(uuid, text, uuid, jsonb)',
    'issue_access_code(uuid, uuid, uuid, text, text, text, text)',
    'consume_access_code(uuid, uuid)',
    'atlast_can_oversee(uuid, uuid)',
    'atlast_role_of(uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
  foreach f in array array['can_oversee_group(uuid)', 'is_atlast_staff()'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
end $$;
commit;
