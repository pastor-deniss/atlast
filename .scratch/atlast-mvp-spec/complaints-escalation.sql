-- COMPLAINTS ESCALATED TO ATLAST (2026-12-04).
--
-- A member can send their complaint to the AtLast team, once, with a reason:
--   * the Group Admin has not closed it within 7 days, or
--   * the Admin closed it and the member disagrees (within 30 days of the answer), or
--   * the member is themselves a Group Admin (nobody else in the group can answer).
-- A complaint "about a group officer" (Admin or Treasurer) goes straight to
-- AtLast and the group's Admins cannot see it.
-- The group's Steward, or the owner, decides (upheld / not upheld, with an
-- answer); the decision is final. Support can read, not decide. Officers of
-- the group cannot act as AtLast for it (atlast_admin_check_for_group).

begin;

alter table member_complaints drop constraint if exists member_complaints_category_check;
alter table member_complaints add constraint member_complaints_category_check
  check (category in ('missing_contribution', 'wrong_amount', 'loan', 'about_officer', 'other'));
alter table member_complaints drop constraint if exists member_complaints_status_check;
alter table member_complaints add constraint member_complaints_status_check
  check (status in ('open', 'in_review', 'escalated', 'resolved', 'rejected'));

alter table member_complaints
  add column if not exists escalated_at timestamptz,
  add column if not exists escalation_reason text check (escalation_reason is null or char_length(escalation_reason) <= 2000),
  add column if not exists atlast_response text check (atlast_response is null or char_length(atlast_response) <= 2000),
  add column if not exists atlast_by uuid references profiles(id),
  add column if not exists atlast_at timestamptz;

-- Group Admins do not see complaints about officers.
drop policy if exists member_complaints_select on member_complaints;
create policy member_complaints_select on member_complaints for select using (
  member_id = auth.uid()
  or (is_group_admin(group_id) and category <> 'about_officer')
  or can_oversee_group(group_id)
);

-- The people at AtLast who answer for a group: its Steward and the owner(s).
create or replace function notify_atlast(p_group_id uuid, p_kind text, p_entity_id uuid, p_params jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  for r in
    select steward_id as uid from atlast_steward_groups where group_id = p_group_id
    union
    select id from profiles where is_system_admin
  loop
    perform notify_user(r.uid, p_group_id, p_kind, p_entity_id, p_params);
  end loop;
end $$;

-- Who is notified when. (Replaces the earlier version: officer complaints and
-- escalations no longer go to the Group Admins.)
create or replace function trg_notify_complaint() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_params jsonb;
begin
  begin
    v_params := jsonb_build_object('subject', new.subject, 'name', notif_person_name(new.member_id),
                                   'group', (select name from groups where id = new.group_id));
    if tg_op = 'INSERT' then
      if new.category = 'about_officer' then
        perform notify_atlast(new.group_id, 'complaint.escalated', new.id, v_params);
      else
        perform notify_group_admins(new.group_id, 'complaint.submitted', new.id, v_params, new.member_id);
      end if;
    elsif old.status is distinct from new.status then
      if new.status = 'escalated' then
        perform notify_atlast(new.group_id, 'complaint.escalated', new.id, v_params);
        if new.category <> 'about_officer' then
          perform notify_group_admins(new.group_id, 'complaint.escalated_admin', new.id, v_params, new.member_id);
        end if;
      else
        perform notify_user(new.member_id, new.group_id, 'complaint.' || new.status, new.id, v_params);
        if new.atlast_at is not null and old.status = 'escalated' and new.category <> 'about_officer' then
          perform notify_group_admins(new.group_id, 'complaint.atlast_decided', new.id, v_params, new.member_id);
        end if;
      end if;
    end if;
  exception when others then
    raise warning 'notification (complaint %) failed: %', new.id, sqlerrm;
  end;
  return null;
end $$;

-- A complaint about an officer starts with AtLast.
create or replace function trg_complaint_about_officer() returns trigger
language plpgsql as $$
begin
  if new.category = 'about_officer' then
    new.status := 'escalated';
    new.escalated_at := now();
  end if;
  return new;
end $$;
drop trigger if exists complaint_about_officer on member_complaints;
create trigger complaint_about_officer before insert on member_complaints
  for each row execute function trg_complaint_about_officer();

CREATE OR REPLACE FUNCTION public.respond_to_member_complaint(p_complaint_id uuid, p_admin_id uuid, p_status text, p_response text)
 RETURNS member_complaints
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_row member_complaints;
begin
  select * into v_row from member_complaints where id = p_complaint_id for update;
  if v_row is null then raise exception 'Complaint not found.'; end if;

  if not exists (
    select 1 from memberships
    where group_id = v_row.group_id and user_id = p_admin_id
      and role = 'group_admin' and status = 'active'
  ) then
    raise exception 'Only a Group Admin can respond to complaints.';
  end if;
  if v_row.member_id = p_admin_id then
    raise exception 'Another Group Admin must respond to your own complaint.';
  end if;
  if v_row.status in ('resolved', 'rejected') then
    raise exception 'This complaint has already been closed.';
  end if;
  if v_row.status = 'escalated' or v_row.category = 'about_officer' then
    raise exception 'This complaint is with the AtLast team, who will answer it.';
  end if;
  if p_status not in ('in_review', 'resolved', 'rejected') then
    raise exception 'Invalid status.';
  end if;
  if p_status in ('resolved', 'rejected') and coalesce(btrim(p_response), '') = '' then
    raise exception 'Write a response to the member before closing the complaint.';
  end if;

  update member_complaints
  set status = p_status,
      admin_response = coalesce(nullif(btrim(p_response), ''), admin_response),
      responded_by = p_admin_id,
      responded_at = now(),
      updated_at = now()
  where id = p_complaint_id
  returning * into v_row;

  insert into audit_events (group_id, actor_id, action, entity_type, entity_id, reason, metadata)
  values (v_row.group_id, p_admin_id, 'complaint.' || p_status, 'member_complaint', v_row.id,
          nullif(btrim(p_response), ''), jsonb_build_object('category', v_row.category));

  return v_row;
end;
$function$;

create or replace function escalate_member_complaint(p_complaint_id uuid, p_member_id uuid, p_reason text)
returns member_complaints
language plpgsql security definer set search_path = public as $$
declare v_row member_complaints; v_is_admin boolean;
begin
  select * into v_row from member_complaints where id = p_complaint_id for update;
  if v_row is null or v_row.member_id <> p_member_id then raise exception 'Complaint not found.'; end if;
  if v_row.escalated_at is not null then raise exception 'This complaint has already been sent to AtLast.'; end if;
  if coalesce(btrim(p_reason), '') = '' then raise exception 'Say why you are sending it to AtLast.'; end if;
  v_is_admin := exists (select 1 from memberships where group_id = v_row.group_id and user_id = p_member_id
                        and role = 'group_admin' and status = 'active');
  if v_row.status in ('open', 'in_review') then
    if not v_is_admin and v_row.created_at > now() - interval '7 days' then
      raise exception 'Give your Group Admin 7 days to answer first. You can send it to AtLast from %.',
        to_char((v_row.created_at + interval '7 days') at time zone 'Africa/Dar_es_Salaam', 'DD Mon YYYY');
    end if;
  elsif v_row.status in ('resolved', 'rejected') then
    if v_row.responded_at < now() - interval '30 days' then
      raise exception 'It is more than 30 days since the Group Admin answered, so it can no longer be sent to AtLast.';
    end if;
  else
    raise exception 'This complaint cannot be sent to AtLast.';
  end if;

  update member_complaints set status = 'escalated', escalated_at = now(),
    escalation_reason = btrim(p_reason), updated_at = now()
  where id = p_complaint_id returning * into v_row;

  insert into audit_events (group_id, actor_id, action, entity_type, entity_id, reason, metadata)
  values (v_row.group_id, p_member_id, 'complaint.escalated', 'member_complaint', v_row.id, btrim(p_reason),
          jsonb_build_object('category', v_row.category));
  return v_row;
end $$;

create or replace function decide_escalated_complaint(p_complaint_id uuid, p_user_id uuid, p_upheld boolean, p_response text)
returns member_complaints
language plpgsql security definer set search_path = public as $$
declare v_row member_complaints;
begin
  select * into v_row from member_complaints where id = p_complaint_id for update;
  if v_row is null then raise exception 'Complaint not found.'; end if;
  perform atlast_admin_check_for_group(p_user_id, v_row.group_id);
  if v_row.status <> 'escalated' then raise exception 'This complaint is not waiting for AtLast.'; end if;
  if v_row.member_id = p_user_id then raise exception 'You cannot decide your own complaint.'; end if;
  if coalesce(btrim(p_response), '') = '' then raise exception 'Write your answer to the member.'; end if;

  update member_complaints set
    status = case when p_upheld then 'resolved' else 'rejected' end,
    atlast_response = btrim(p_response), atlast_by = p_user_id, atlast_at = now(), updated_at = now()
  where id = p_complaint_id returning * into v_row;

  insert into audit_events (group_id, actor_id, action, entity_type, entity_id, reason, metadata)
  values (v_row.group_id, p_user_id, 'complaint.atlast_decided', 'member_complaint', v_row.id, btrim(p_response),
          jsonb_build_object('upheld', p_upheld, 'category', v_row.category));
  return v_row;
end $$;

do $$
declare f text;
begin
  foreach f in array array['escalate_member_complaint(uuid, uuid, text)', 'decide_escalated_complaint(uuid, uuid, boolean, text)',
                           'notify_atlast(uuid, text, uuid, jsonb)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

commit;
