-- NEW GROUPS FROM THE CONSOLE + STAFF PIN RESETS (2026-12-04).
--
-- * The AtLast owner creates a group in the app and names its first Group
--   Admin. Someone with an account becomes Group Admin at once (active, no
--   vote: the bootstrap exception in CONTEXT.md). Someone new gets an invite
--   code (access_codes.grants_role = 'group_admin') that makes them the
--   Group Admin when they redeem it.
-- * V1 handles one group per person: the first Admin may not already be an
--   active or pending member of another group.
-- * The owner can give AtLast staff (who belong to no group) a PIN reset code.

begin;

alter table access_codes add column if not exists grants_role text check (grants_role in ('group_admin'));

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
    -- Group-less codes: the owner inviting new staff, or resetting a staff
    -- member's PIN (staff belong to no group, so no group officer can).
    if atlast_role_of(p_issuer_id) is distinct from 'owner' then
      raise exception 'Choose a group.';
    end if;
    if p_user_id is not null and not exists (select 1 from atlast_staff where user_id = p_user_id) then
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
    if p_group_id is not null then
      select status into v_target_status from memberships where group_id = p_group_id and user_id = p_user_id;
      if v_target_status is null or v_target_status not in ('active', 'pending') then
        raise exception 'This person is not a member of the group.';
      end if;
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
    if v_row.group_id is not null and v_row.grants_role = 'group_admin' then
      -- A new group's first Group Admin: straight in, no vote (bootstrap).
      insert into memberships (user_id, group_id, role, status, decided_at)
      values (p_user_id, v_row.group_id, 'group_admin', 'active', now())
      on conflict (user_id, group_id) do update set role = 'group_admin', status = 'active', decided_at = now();
    elsif v_row.group_id is not null then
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


create or replace function create_group(
  p_owner_id uuid, p_name text, p_description text, p_country text, p_currency text,
  p_frequency text, p_contribution_amount numeric, p_share_value numeric
) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if atlast_role_of(p_owner_id) is distinct from 'owner' then
    raise exception 'Only the AtLast owner can create groups.';
  end if;
  if length(coalesce(trim(p_name), '')) < 3 then raise exception 'Give the group a name.'; end if;
  if exists (select 1 from groups where lower(name) = lower(trim(p_name))) then
    raise exception 'A group with this name already exists.';
  end if;
  if p_country not in ('TZ', 'KE', 'UG', 'RW') then raise exception 'Choose a country.'; end if;
  if p_frequency not in ('weekly', 'monthly') then raise exception 'Choose how often members contribute.'; end if;
  if coalesce(p_contribution_amount, 0) <= 0 then raise exception 'Enter the contribution amount.'; end if;
  if coalesce(p_share_value, 0) <= 0 then raise exception 'Enter the share value.'; end if;

  insert into groups (name, description, country, currency, created_by, contribution_frequency, contribution_amount, share_value)
  values (trim(p_name), nullif(trim(coalesce(p_description, '')), ''), p_country, p_currency, p_owner_id,
          p_frequency, p_contribution_amount, p_share_value)
  returning id into v_id;

  insert into audit_events (group_id, actor_id, action, entity_type, entity_id, metadata)
  values (v_id, p_owner_id, 'group.created', 'group', v_id, jsonb_build_object('name', trim(p_name)));
  return v_id;
end $$;

-- Does the group still need its first Group Admin? (Then the owner may name one.)
create or replace function group_needs_first_admin(p_group_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select not exists (select 1 from memberships where group_id = p_group_id and role = 'group_admin' and status = 'active')
$$;

create or replace function set_first_group_admin(p_owner_id uuid, p_group_id uuid, p_user_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if atlast_role_of(p_owner_id) is distinct from 'owner' then
    raise exception 'Only the AtLast owner can do this.';
  end if;
  if not group_needs_first_admin(p_group_id) then raise exception 'This group already has a Group Admin.'; end if;
  if p_user_id = p_owner_id then raise exception 'The AtLast owner cannot also be a Group Admin.'; end if;
  if exists (select 1 from memberships where user_id = p_user_id and group_id <> p_group_id and status in ('active', 'pending')) then
    raise exception 'This person is already in another group. For now a person can be in one group only.';
  end if;
  if exists (select 1 from atlast_steward_groups where group_id = p_group_id and steward_id = p_user_id) then
    raise exception 'This person is the AtLast Steward of this group, so they cannot be its Group Admin.';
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
end $$;

-- A new person as first Group Admin: an invite code that grants the role.
create or replace function issue_group_admin_invite(
  p_owner_id uuid, p_group_id uuid, p_phone text, p_first_name text, p_last_name text, p_code_hash text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_result jsonb;
begin
  if atlast_role_of(p_owner_id) is distinct from 'owner' then
    raise exception 'Only the AtLast owner can do this.';
  end if;
  if not group_needs_first_admin(p_group_id) then raise exception 'This group already has a Group Admin.'; end if;
  v_result := issue_access_code(p_group_id, p_owner_id, null, p_phone, p_first_name, p_last_name, p_code_hash);
  update access_codes set grants_role = 'group_admin' where id = (v_result->>'id')::uuid;
  return v_result || jsonb_build_object('grants_role', 'group_admin');
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'issue_access_code(uuid, uuid, uuid, text, text, text, text)',
    'consume_access_code(uuid, uuid)',
    'create_group(uuid, text, text, text, text, text, numeric, numeric)',
    'set_first_group_admin(uuid, uuid, uuid)',
    'issue_group_admin_invite(uuid, uuid, text, text, text, text)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
  execute 'revoke all on function group_needs_first_admin(uuid) from public, anon';
  execute 'grant execute on function group_needs_first_admin(uuid) to authenticated, service_role';
end $$;

commit;
