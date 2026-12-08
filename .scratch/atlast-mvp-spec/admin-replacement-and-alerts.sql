-- GROUP ADMIN REPLACEMENT BY MEMBER VOTE + STEWARD ALERTS, 2026-12-08.
--
-- Replacement (decisions by the user, 2026-12-08):
--   * Started by AtLast (the group's Steward or the owner): the vote opens at once.
--   * Or started by a member as a petition: once a third of active members
--     (rounded up) have signed within 14 days, the vote opens by itself.
--   * The vote runs 7 days. The candidate becomes Group Admin as soon as MORE
--     THAN HALF of all active members (counted when the vote opens) vote yes.
--     It fails as soon as enough have voted no that half can no longer be
--     reached, or when time runs out.
--   * The old Group Admin becomes an ordinary member.
--   * Secret ballot (each person sees only their own vote and signature;
--     everyone sees totals). Every step is audited; members are notified.
--   * AtLast can cancel at any stage (with a note); whoever started a petition
--     can withdraw it before the vote opens.
--
-- Steward alerts: an hourly job (pg_cron) works out each group's warning
-- signs, the same ones the AtLast Console shows, and notifies the group's
-- Steward and the owner the first time each one appears. Plus "Group Admin
-- inactive": no sign-in or recorded action for 30 days. Escalated complaints
-- already notify them (complaints-escalation.sql), so they are not repeated.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table if not exists group_admin_replacements (
  id                  uuid primary key default gen_random_uuid(),
  group_id            uuid not null references groups(id),
  candidate_id        uuid not null references profiles(id),
  previous_admin_id   uuid references profiles(id),
  reason              text not null,
  started_by          uuid not null references profiles(id),
  started_via         text not null check (started_via in ('atlast', 'members')),
  status              text not null default 'petition'
                        check (status in ('petition', 'voting', 'approved', 'rejected', 'cancelled', 'expired')),
  signatures_needed   integer,
  petition_closes_at  timestamptz,
  approvals_needed    integer,
  vote_opened_at      timestamptz,
  vote_closes_at      timestamptz,
  created_at          timestamptz not null default now(),
  decided_at          timestamptz,
  decided_by          uuid references profiles(id),
  decision_note       text
);
create unique index if not exists group_admin_replacements_one_open
  on group_admin_replacements (group_id) where status in ('petition', 'voting');

create table if not exists group_admin_replacement_signatures (
  replacement_id uuid not null references group_admin_replacements(id) on delete cascade,
  member_id      uuid not null references profiles(id),
  signed_at      timestamptz not null default now(),
  primary key (replacement_id, member_id)
);

create table if not exists group_admin_replacement_votes (
  replacement_id uuid not null references group_admin_replacements(id) on delete cascade,
  member_id      uuid not null references profiles(id),
  choice         text not null check (choice in ('approve', 'decline')),
  voted_at       timestamptz not null default now(),
  primary key (replacement_id, member_id)
);

alter table group_admin_replacements enable row level security;
alter table group_admin_replacement_signatures enable row level security;
alter table group_admin_replacement_votes enable row level security;

drop policy if exists group_admin_replacements_select on group_admin_replacements;
create policy group_admin_replacements_select on group_admin_replacements for select to authenticated
  using (is_active_member(group_id) or can_oversee_group(group_id));
drop policy if exists group_admin_replacement_signatures_select on group_admin_replacement_signatures;
create policy group_admin_replacement_signatures_select on group_admin_replacement_signatures for select to authenticated
  using (member_id = auth.uid());
drop policy if exists group_admin_replacement_votes_select on group_admin_replacement_votes;
create policy group_admin_replacement_votes_select on group_admin_replacement_votes for select to authenticated
  using (member_id = auth.uid());
revoke all on group_admin_replacements, group_admin_replacement_signatures, group_admin_replacement_votes from anon;
grant select on group_admin_replacements, group_admin_replacement_signatures, group_admin_replacement_votes to authenticated;

-- Totals only, never names.
create or replace view group_admin_replacement_tallies with (security_invoker = false) as
  select r.id as replacement_id,
         (select count(*) from group_admin_replacement_signatures s where s.replacement_id = r.id)::int as signature_count,
         (select count(*) from group_admin_replacement_votes v where v.replacement_id = r.id and v.choice = 'approve')::int as approve_count,
         (select count(*) from group_admin_replacement_votes v where v.replacement_id = r.id and v.choice = 'decline')::int as decline_count
  from group_admin_replacements r
  where is_active_member(r.group_id) or can_oversee_group(r.group_id);
revoke all on group_admin_replacement_tallies from anon;
grant select on group_admin_replacement_tallies to authenticated;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create or replace function group_active_member_count(p_group_id uuid) returns integer
language sql stable security definer set search_path = public as $$
  select count(*)::int from memberships where group_id = p_group_id and status = 'active'
$$;

-- Petitions and votes past their time close as 'expired'. Run before every
-- action and by the hourly job.
create or replace function close_expired_admin_replacements(p_group_id uuid default null) returns void
language plpgsql security definer set search_path = public as $$
declare r group_admin_replacements;
begin
  for r in
    update group_admin_replacements
    set status = 'expired', decided_at = now()
    where (p_group_id is null or group_id = p_group_id)
      and ((status = 'petition' and petition_closes_at < now())
        or (status = 'voting' and vote_closes_at < now()))
    returning *
  loop
    insert into audit_events (group_id, actor_id, action, entity_type, entity_id, metadata)
    values (r.group_id, null, 'admin_replacement.expired', 'group_admin_replacement', r.id,
            jsonb_build_object('stage', case when r.vote_opened_at is null then 'petition' else 'vote' end));
    begin
      perform notify_group_members(r.group_id, 'admin_replacement.expired', r.id,
        jsonb_build_object('name', notif_person_name(r.candidate_id), 'group', (select name from groups where id = r.group_id)));
    exception when others then raise warning 'notification (replacement %) failed: %', r.id, sqlerrm; end;
  end loop;
end $$;

create or replace function admin_replacement_candidate_check(p_group_id uuid, p_candidate_id uuid) returns void
language plpgsql stable security definer set search_path = public as $$
declare v_role text;
begin
  select role into v_role from memberships
  where group_id = p_group_id and user_id = p_candidate_id and status = 'active';
  if v_role is null then raise exception 'The new Group Admin must be an active member of this group.'; end if;
  if v_role = 'group_admin' then raise exception 'This person is already the Group Admin.'; end if;
  if atlast_role_of(p_candidate_id) is not null then
    raise exception 'This person is on the AtLast team, so they cannot be a Group Admin.';
  end if;
end $$;

-- Opens the 7-day vote on a petition or an AtLast request. Needs more than
-- half of the active members, counted now.
create or replace function open_admin_replacement_vote(p_id uuid) returns group_admin_replacements
language plpgsql security definer set search_path = public as $$
declare v_row group_admin_replacements;
begin
  update group_admin_replacements
  set status = 'voting',
      approvals_needed = group_active_member_count(group_id) / 2 + 1,
      vote_opened_at = now(),
      vote_closes_at = now() + interval '7 days'
  where id = p_id returning * into v_row;

  insert into audit_events (group_id, actor_id, action, entity_type, entity_id, metadata)
  values (v_row.group_id, null, 'admin_replacement.vote_opened', 'group_admin_replacement', v_row.id,
          jsonb_build_object('approvals_needed', v_row.approvals_needed, 'closes_at', v_row.vote_closes_at));
  begin
    perform notify_group_members(v_row.group_id, 'admin_replacement.vote_opened', v_row.id,
      jsonb_build_object('name', notif_person_name(v_row.candidate_id), 'needed', v_row.approvals_needed,
                         'group', (select name from groups where id = v_row.group_id)));
  exception when others then raise warning 'notification (replacement %) failed: %', v_row.id, sqlerrm; end;
  return v_row;
end $$;

-- ---------------------------------------------------------------------------
-- 1. Start: AtLast (vote opens now) or a member (petition)
-- ---------------------------------------------------------------------------
create or replace function start_admin_replacement(
  p_group_id uuid, p_actor_id uuid, p_candidate_id uuid, p_reason text, p_via text
) returns group_admin_replacements
language plpgsql security definer set search_path = public as $$
declare
  v_row group_admin_replacements;
  v_admin uuid;
begin
  if p_via not in ('atlast', 'members') then raise exception 'Unknown way to start.'; end if;
  perform close_expired_admin_replacements(p_group_id);

  if p_via = 'atlast' then
    perform atlast_admin_check_for_group(p_actor_id, p_group_id);
  else
    if not exists (select 1 from memberships where group_id = p_group_id and user_id = p_actor_id and status = 'active') then
      raise exception 'Only active members can start a petition.';
    end if;
    if exists (select 1 from memberships where group_id = p_group_id and user_id = p_actor_id
               and role = 'group_admin' and status = 'active') then
      raise exception 'The Group Admin cannot start a petition to replace themselves.';
    end if;
  end if;
  perform admin_replacement_candidate_check(p_group_id, p_candidate_id);
  if char_length(btrim(coalesce(p_reason, ''))) < 10 then
    raise exception 'Explain the reason (at least 10 characters).';
  end if;
  if exists (select 1 from group_admin_replacements where group_id = p_group_id and status in ('petition', 'voting')) then
    raise exception 'A Group Admin change is already in progress for this group.';
  end if;

  select user_id into v_admin from memberships
  where group_id = p_group_id and role = 'group_admin' and status = 'active' limit 1;

  insert into group_admin_replacements (group_id, candidate_id, previous_admin_id, reason, started_by, started_via,
                                        status, signatures_needed, petition_closes_at)
  values (p_group_id, p_candidate_id, v_admin, btrim(p_reason), p_actor_id, p_via,
          'petition',
          case when p_via = 'members' then greatest(1, ceil(group_active_member_count(p_group_id) / 3.0)::int) end,
          case when p_via = 'members' then now() + interval '14 days' end)
  returning * into v_row;

  insert into audit_events (group_id, actor_id, action, entity_type, entity_id, reason, metadata)
  values (p_group_id, p_actor_id, 'admin_replacement.started', 'group_admin_replacement', v_row.id, v_row.reason,
          jsonb_build_object('via', p_via, 'candidate', p_candidate_id, 'previous_admin', v_admin));

  if p_via = 'atlast' then
    return open_admin_replacement_vote(v_row.id);
  end if;

  -- The member who starts the petition signs it.
  insert into group_admin_replacement_signatures (replacement_id, member_id) values (v_row.id, p_actor_id);
  if v_row.signatures_needed <= 1 then
    return open_admin_replacement_vote(v_row.id);
  end if;
  begin
    perform notify_group_members(p_group_id, 'admin_replacement.petition', v_row.id,
      jsonb_build_object('name', notif_person_name(p_candidate_id), 'needed', v_row.signatures_needed,
                         'group', (select name from groups where id = p_group_id)), p_actor_id);
  exception when others then raise warning 'notification (replacement %) failed: %', v_row.id, sqlerrm; end;
  return v_row;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Members sign the petition
-- ---------------------------------------------------------------------------
create or replace function sign_admin_replacement(p_id uuid, p_member_id uuid) returns group_admin_replacements
language plpgsql security definer set search_path = public as $$
declare
  v_row group_admin_replacements;
  v_count integer;
begin
  select * into v_row from group_admin_replacements where id = p_id for update;
  if v_row is null then raise exception 'Request not found.'; end if;
  perform close_expired_admin_replacements(v_row.group_id);
  select * into v_row from group_admin_replacements where id = p_id;
  if v_row.status <> 'petition' then raise exception 'This petition is no longer open for signatures.'; end if;
  if not exists (select 1 from memberships where group_id = v_row.group_id and user_id = p_member_id and status = 'active') then
    raise exception 'Only active members can sign.';
  end if;
  if exists (select 1 from group_admin_replacement_signatures where replacement_id = p_id and member_id = p_member_id) then
    raise exception 'You have already signed.';
  end if;

  insert into group_admin_replacement_signatures (replacement_id, member_id) values (p_id, p_member_id);
  insert into audit_events (group_id, actor_id, action, entity_type, entity_id)
  values (v_row.group_id, p_member_id, 'admin_replacement.signed', 'group_admin_replacement', p_id);

  select count(*) into v_count from group_admin_replacement_signatures where replacement_id = p_id;
  if v_count >= v_row.signatures_needed then
    return open_admin_replacement_vote(p_id);
  end if;
  return v_row;
end $$;

-- ---------------------------------------------------------------------------
-- 3. Members vote; the result applies itself
-- ---------------------------------------------------------------------------
create or replace function apply_admin_replacement(p_id uuid) returns group_admin_replacements
language plpgsql security definer set search_path = public as $$
declare
  v_row group_admin_replacements;
  v_group groups;
begin
  select * into v_row from group_admin_replacements where id = p_id for update;
  select * into v_group from groups where id = v_row.group_id;

  -- Every current Group Admin steps down to member; the candidate steps up.
  update memberships set role = 'member'
  where group_id = v_row.group_id and role = 'group_admin' and status = 'active' and user_id <> v_row.candidate_id;
  update memberships set role = 'group_admin'
  where group_id = v_row.group_id and user_id = v_row.candidate_id and status = 'active';
  if not found then
    raise exception 'The candidate is no longer an active member, so they cannot become Group Admin.';
  end if;

  update group_admin_replacements set status = 'approved', decided_at = now()
  where id = p_id returning * into v_row;

  insert into audit_events (group_id, actor_id, action, entity_type, entity_id, metadata)
  values (v_row.group_id, null, 'admin_replacement.approved', 'group_admin_replacement', v_row.id,
          jsonb_build_object('new_admin', v_row.candidate_id, 'previous_admin', v_row.previous_admin_id,
                             'yes_votes', (select count(*) from group_admin_replacement_votes where replacement_id = p_id and choice = 'approve')));
  begin
    perform notify_group_members(v_row.group_id, 'admin_replacement.approved', v_row.id,
      jsonb_build_object('name', notif_person_name(v_row.candidate_id), 'group', v_group.name));
  exception when others then raise warning 'notification (replacement %) failed: %', v_row.id, sqlerrm; end;
  return v_row;
end $$;

create or replace function cast_admin_replacement_vote(p_id uuid, p_member_id uuid, p_choice text)
returns group_admin_replacements
language plpgsql security definer set search_path = public as $$
declare
  v_row group_admin_replacements;
  v_yes integer;
  v_no integer;
  v_active integer;
begin
  select * into v_row from group_admin_replacements where id = p_id for update;
  if v_row is null then raise exception 'Request not found.'; end if;
  perform close_expired_admin_replacements(v_row.group_id);
  select * into v_row from group_admin_replacements where id = p_id;
  if v_row.status <> 'voting' then raise exception 'This vote is not open.'; end if;
  if p_choice not in ('approve', 'decline') then raise exception 'Invalid vote.'; end if;
  if not exists (select 1 from memberships where group_id = v_row.group_id and user_id = p_member_id and status = 'active') then
    raise exception 'Only active members can vote.';
  end if;
  if exists (select 1 from group_admin_replacement_votes where replacement_id = p_id and member_id = p_member_id) then
    raise exception 'You have already voted.';
  end if;

  insert into group_admin_replacement_votes (replacement_id, member_id, choice) values (p_id, p_member_id, p_choice);
  -- Secret ballot: the log records that a vote was cast, not which way.
  insert into audit_events (group_id, actor_id, action, entity_type, entity_id)
  values (v_row.group_id, p_member_id, 'admin_replacement.voted', 'group_admin_replacement', p_id);

  select count(*) filter (where choice = 'approve'), count(*) filter (where choice = 'decline')
    into v_yes, v_no from group_admin_replacement_votes where replacement_id = p_id;
  v_active := group_active_member_count(v_row.group_id);

  if v_yes >= v_row.approvals_needed then
    return apply_admin_replacement(p_id);
  end if;
  -- Even if everyone left voted yes, it could not pass: close it now.
  if v_yes + greatest(0, v_active - v_yes - v_no) < v_row.approvals_needed then
    update group_admin_replacements set status = 'rejected', decided_at = now()
    where id = p_id returning * into v_row;
    insert into audit_events (group_id, actor_id, action, entity_type, entity_id, metadata)
    values (v_row.group_id, null, 'admin_replacement.rejected', 'group_admin_replacement', p_id,
            jsonb_build_object('yes_votes', v_yes, 'no_votes', v_no));
    begin
      perform notify_group_members(v_row.group_id, 'admin_replacement.rejected', p_id,
        jsonb_build_object('name', notif_person_name(v_row.candidate_id), 'group', (select name from groups where id = v_row.group_id)));
    exception when others then raise warning 'notification (replacement %) failed: %', p_id, sqlerrm; end;
  end if;
  return v_row;
end $$;

-- ---------------------------------------------------------------------------
-- 4. Cancel: AtLast any time (with a note); the starter while it is a petition
-- ---------------------------------------------------------------------------
create or replace function cancel_admin_replacement(p_id uuid, p_actor_id uuid, p_note text)
returns group_admin_replacements
language plpgsql security definer set search_path = public as $$
declare
  v_row group_admin_replacements;
  v_atlast boolean := false;
begin
  select * into v_row from group_admin_replacements where id = p_id for update;
  if v_row is null then raise exception 'Request not found.'; end if;
  if v_row.status not in ('petition', 'voting') then raise exception 'This request is already closed.'; end if;
  begin
    perform atlast_admin_check_for_group(p_actor_id, v_row.group_id);
    v_atlast := true;
  exception when others then v_atlast := false;
  end;
  if not v_atlast then
    if v_row.started_by <> p_actor_id or v_row.status <> 'petition' then
      raise exception 'Only AtLast can stop this now.';
    end if;
  elsif char_length(btrim(coalesce(p_note, ''))) < 3 then
    raise exception 'Say why you are stopping it.';
  end if;

  update group_admin_replacements
  set status = 'cancelled', decided_at = now(), decided_by = p_actor_id, decision_note = nullif(btrim(coalesce(p_note, '')), '')
  where id = p_id returning * into v_row;
  insert into audit_events (group_id, actor_id, action, entity_type, entity_id, reason)
  values (v_row.group_id, p_actor_id, 'admin_replacement.cancelled', 'group_admin_replacement', p_id, v_row.decision_note);
  begin
    perform notify_group_members(v_row.group_id, 'admin_replacement.cancelled', p_id,
      jsonb_build_object('name', notif_person_name(v_row.candidate_id), 'reason', v_row.decision_note,
                         'group', (select name from groups where id = v_row.group_id)), p_actor_id);
  exception when others then raise warning 'notification (replacement %) failed: %', p_id, sqlerrm; end;
  return v_row;
end $$;

-- ---------------------------------------------------------------------------
-- Steward alerts
-- ---------------------------------------------------------------------------
create table if not exists group_alert_state (
  group_id  uuid not null references groups(id) on delete cascade,
  flag      text not null,
  raised_at timestamptz not null default now(),
  primary key (group_id, flag)
);
alter table group_alert_state enable row level security;   -- no policies: server only
revoke all on group_alert_state from anon, authenticated;

-- The warning signs of one group right now (same thresholds as the Console,
-- src/lib/ecosystem.ts), minus escalated complaints, plus an inactive admin.
create or replace function group_alert_flags(p_group_id uuid)
returns table (flag text, params jsonb)
language plpgsql stable security definer set search_path = public, auth as $$
declare
  v_group groups;
  v_active integer := group_active_member_count(p_group_id);
  v_check record;
  v_n integer;
  v_admin uuid;
  v_last timestamptz;
begin
  select * into v_group from groups where id = p_group_id;
  if v_group is null or v_active = 0 then return; end if;

  select difference, created_at into v_check from group_balance_checks
  where group_id = p_group_id order by created_at desc limit 1;
  if v_check is not null and v_check.difference <> 0 then
    flag := 'cash_mismatch'; params := jsonb_build_object('amount', abs(v_check.difference), 'currency', v_group.currency); return next;
  end if;
  if (v_check is null and v_group.created_at < now() - interval '45 days')
     or (v_check is not null and v_check.created_at < now() - interval '45 days') then
    flag := 'no_cash_count'; params := jsonb_build_object('days', 45); return next;
  end if;

  select count(*) into v_n from loans where group_id = p_group_id and status = 'defaulted';
  if v_n > 0 then flag := 'defaulted'; params := jsonb_build_object('count', v_n); return next; end if;

  select count(*) into v_n from loan_dues where group_id = p_group_id and is_overdue;
  if v_n > 0 then flag := 'overdue'; params := jsonb_build_object('count', v_n); return next; end if;

  select count(*) into v_n from reconciliation_cases where group_id = p_group_id and status = 'investigate';
  if v_n > 0 then flag := 'investigate'; params := jsonb_build_object('count', v_n); return next; end if;

  select count(*) into v_n from member_complaints
  where group_id = p_group_id and status in ('open', 'in_review') and created_at < now() - interval '7 days';
  if v_n > 0 then flag := 'complaints_waiting'; params := jsonb_build_object('count', v_n, 'days', 7); return next; end if;

  select count(*) into v_n from memberships m
  where m.group_id = p_group_id and m.status = 'pending' and m.applied_at < now() - interval '14 days'
    and not exists (select 1 from motions mo where mo.subject_membership_id = m.id and mo.status = 'open');
  if v_n > 0 then flag := 'applications_waiting'; params := jsonb_build_object('count', v_n, 'days', 14); return next; end if;

  select count(*) into v_n from audit_events
  where group_id = p_group_id and action = 'access_code.issued' and metadata->>'kind' = 'reset'
    and created_at > now() - interval '30 days';
  if v_n >= 3 then flag := 'pin_resets'; params := jsonb_build_object('count', v_n, 'days', 30); return next; end if;

  select count(*) into v_n from audit_events
  where group_id = p_group_id and action = 'transaction.reversed' and created_at > now() - interval '30 days';
  if v_n >= 2 then flag := 'reversals'; params := jsonb_build_object('count', v_n, 'days', 30); return next; end if;

  -- Group Admin inactive: no sign-in, session refresh or recorded action for 30 days.
  select user_id into v_admin from memberships
  where group_id = p_group_id and role = 'group_admin' and status = 'active' limit 1;
  if v_admin is not null then
    select greatest(
      (select last_sign_in_at from auth.users where id = v_admin),
      (select max(updated_at) from auth.sessions where user_id = v_admin),
      (select max(created_at) from audit_events where actor_id = v_admin),
      (select decided_at from memberships where group_id = p_group_id and user_id = v_admin),
      (select max(decided_at) from group_admin_replacements
       where group_id = p_group_id and candidate_id = v_admin and status = 'approved')
    ) into v_last;
    if v_last is null or v_last < now() - interval '30 days' then
      flag := 'admin_inactive';
      params := jsonb_build_object('name', notif_person_name(v_admin), 'days', 30, 'since', v_last);
      return next;
    end if;
  end if;
end $$;

-- Hourly: notify the Steward and the owner of each warning the first time it
-- appears. A warning that clears and comes back is reported again.
create or replace function check_group_alerts() returns integer
language plpgsql security definer set search_path = public as $$
declare
  g record;
  f record;
  v_sent integer := 0;
begin
  perform close_expired_admin_replacements(null);
  for g in select id, name from groups loop
    create temp table if not exists _flags (flag text, params jsonb) on commit drop;
    truncate _flags;
    insert into _flags select * from group_alert_flags(g.id);

    delete from group_alert_state s where s.group_id = g.id and not exists (select 1 from _flags x where x.flag = s.flag);
    for f in select x.* from _flags x
             where not exists (select 1 from group_alert_state s where s.group_id = g.id and s.flag = x.flag) loop
      insert into group_alert_state (group_id, flag) values (g.id, f.flag);
      begin
        perform notify_atlast(g.id,
          case when f.flag = 'admin_inactive' then 'atlast.admin_inactive' else 'atlast.group_warning' end,
          g.id, f.params || jsonb_build_object('flag', f.flag, 'group', g.name));
        v_sent := v_sent + 1;
      exception when others then raise warning 'alert (% %) failed: %', g.id, f.flag, sqlerrm; end;
    end loop;
  end loop;
  return v_sent;
end $$;

-- ---------------------------------------------------------------------------
-- Grants: server only
-- ---------------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array[
    'group_active_member_count(uuid)',
    'close_expired_admin_replacements(uuid)',
    'admin_replacement_candidate_check(uuid, uuid)',
    'open_admin_replacement_vote(uuid)',
    'start_admin_replacement(uuid, uuid, uuid, text, text)',
    'sign_admin_replacement(uuid, uuid)',
    'apply_admin_replacement(uuid)',
    'cast_admin_replacement_vote(uuid, uuid, text)',
    'cancel_admin_replacement(uuid, uuid, text)',
    'group_alert_flags(uuid)',
    'check_group_alerts()'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

-- Hourly at :17.
select cron.unschedule(jobid) from cron.job where jobname = 'atlast-group-alerts';
select cron.schedule('atlast-group-alerts', '17 * * * *', 'select public.check_group_alerts()');
