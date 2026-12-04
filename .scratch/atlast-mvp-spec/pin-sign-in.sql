-- PIN SIGN-IN WITHOUT SMS (2026-12-04). Product owner's decision: members
-- sign in with phone number + 6-digit PIN. No SMS, no outside service.
--
-- Who you are is vouched for in person instead of by an SMS code:
--   * A Group Admin or the Treasurer issues a one-time ACCESS CODE
--     (8 characters, valid 48 hours) and hands it over face to face.
--   * invite: a new person (name + phone). Redeeming it creates the account
--     and files a PENDING application to that group -- admission still goes
--     through the usual membership vote; the code only proves identity.
--   * reset:  an existing member of the group who forgot their PIN (or has
--     never had one). Redeeming it sets a new PIN and signs out every other
--     session of that account.
--   * Nobody can issue a code for themselves (two-person rule). The Atlast
--     admin (profiles.is_system_admin) may issue for any group.
--   * Issuing a reset notifies the member and the group's other officers, and
--     every issue is an audit event -- so a reset nobody asked for is seen.
--
-- The PIN is never stored, and is not the Supabase password either: the
-- Edge Function `pin-auth` derives the password as HMAC(PIN_PEPPER,
-- user_id:pin). Without the server-side pepper nobody can guess PINs
-- directly against Supabase Auth; all guessing goes through `pin-auth`,
-- which locks a number for 15 minutes after 5 wrong PINs.
--
-- Codes are stored as SHA-256 hex only. 5 wrong codes for a number revoke
-- its open code.
--
-- Tables are service-role only (RLS on, no policies); functions are
-- executable by service_role only.

create table if not exists access_codes (
  id               uuid primary key default gen_random_uuid(),
  group_id         uuid not null references groups(id),
  kind             text not null check (kind in ('invite', 'reset')),
  phone            text not null,          -- digits only, as auth.users.phone
  user_id          uuid references profiles(id),   -- reset: whose PIN
  first_name       text,                   -- invite: the new person's name
  last_name        text,
  code_hash        text not null,
  issued_by        uuid not null references profiles(id),
  created_at       timestamptz not null default now(),
  expires_at       timestamptz not null default now() + interval '48 hours',
  used_at          timestamptz,
  revoked_at       timestamptz,
  failed_attempts  integer not null default 0,
  check ((kind = 'reset' and user_id is not null) or (kind = 'invite' and first_name is not null and last_name is not null))
);
create index if not exists access_codes_phone_open_idx on access_codes (phone) where used_at is null and revoked_at is null;
alter table access_codes enable row level security;

create table if not exists pin_sign_in_attempts (
  phone         text primary key,
  failed_count  integer not null default 0,
  locked_until  timestamptz,
  updated_at    timestamptz not null default now()
);
alter table pin_sign_in_attempts enable row level security;

revoke all on access_codes, pin_sign_in_attempts from anon, authenticated;

-- Issue a code. Either p_user_id (reset) or p_phone + names (invite).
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
  if not exists (select 1 from groups where id = p_group_id) then
    raise exception 'Group not found.';
  end if;
  if not (
    exists (select 1 from memberships where group_id = p_group_id and user_id = p_issuer_id
            and role in ('group_admin', 'treasurer') and status = 'active')
    or exists (select 1 from profiles where id = p_issuer_id and is_system_admin)
  ) then
    raise exception 'Only a Group Admin or the Treasurer can give out access codes.';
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

  -- One open code per number: older ones stop working.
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

-- Check a code for a number. Returns the open code (as json) or raises.
-- A wrong code counts against the number's open code; 5 wrong revoke it.
create or replace function check_access_code(p_phone text, p_code_hash text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_phone text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  v_row access_codes;
begin
  select * into v_row from access_codes
  where phone = v_phone and used_at is null and revoked_at is null
  order by created_at desc limit 1 for update;

  if v_row.id is null or v_row.expires_at < now() then
    raise exception 'That code is not valid or has expired. Ask your Group Admin or Treasurer for a new one.';
  end if;
  if v_row.code_hash <> p_code_hash then
    update access_codes
    set failed_attempts = failed_attempts + 1,
        revoked_at = case when failed_attempts + 1 >= 5 then now() end
    where id = v_row.id;
    return jsonb_build_object('ok', false);
  end if;
  return jsonb_build_object('ok', true, 'id', v_row.id, 'kind', v_row.kind, 'group_id', v_row.group_id,
    'user_id', v_row.user_id, 'phone', v_row.phone, 'first_name', v_row.first_name, 'last_name', v_row.last_name,
    'issued_by', v_row.issued_by);
end $$;

-- Mark a code used. For an invite, also file the pending application.
-- For a reset, sign the account out everywhere else.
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
    insert into memberships (user_id, group_id, role, status)
    values (p_user_id, v_row.group_id, 'member', 'pending')
    on conflict do nothing;
  else
    delete from auth.sessions where user_id = p_user_id;
  end if;

  insert into audit_events (group_id, actor_id, action, entity_type, entity_id, metadata)
  values (v_row.group_id, p_user_id, 'access_code.used', 'access_code', v_row.id,
          jsonb_build_object('kind', v_row.kind));
end $$;

-- Sign-in lockout: 5 wrong PINs lock the number for 15 minutes.
create or replace function pin_sign_in_locked_until(p_phone text) returns timestamptz
language sql security definer set search_path = public as $$
  select locked_until from pin_sign_in_attempts
  where phone = regexp_replace(coalesce(p_phone, ''), '\D', '', 'g') and locked_until > now();
$$;

create or replace function record_pin_sign_in(p_phone text, p_ok boolean) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_phone text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
begin
  if p_ok then
    delete from pin_sign_in_attempts where phone = v_phone;
    return;
  end if;
  insert into pin_sign_in_attempts (phone, failed_count, updated_at) values (v_phone, 1, now())
  on conflict (phone) do update
    set failed_count = case when pin_sign_in_attempts.locked_until is not null
                             and pin_sign_in_attempts.locked_until <= now() then 1
                            else pin_sign_in_attempts.failed_count + 1 end,
        locked_until = null,
        updated_at = now();
  update pin_sign_in_attempts
  set locked_until = now() + interval '15 minutes', failed_count = 0
  where phone = v_phone and failed_count >= 5;
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'issue_access_code(uuid, uuid, uuid, text, text, text, text)',
    'check_access_code(text, text)',
    'consume_access_code(uuid, uuid)',
    'pin_sign_in_locked_until(text)',
    'record_pin_sign_in(text, boolean)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
