-- DUPLICATES: one-off cleanup and safeguards (2026-12-04).
-- Scan of the whole system found no duplicate people, accounts, groups,
-- memberships, officers, open codes or open votes. Found and handled:
--  * 6 unread "team role" notifications to one person (role switched back and
--    forth): older ones deleted, latest kept; set_atlast_staff now replaces
--    instead of stacking, and does nothing when the role is unchanged.
--  * one payment entered twice (same reference) on 2026-11-22, already
--    reversed: kept (payments are never deleted; the reversal is the record).
-- Safeguards added so duplicates cannot come back:
--  * a payment reference can be recorded only once per group (unless the
--    earlier payment was reversed)
--  * group names unique (ignoring case and spaces)
--  * a person can be active or applying in one group at a time
--  * phone numbers stored as digits only (one number, one form)

begin;

-- 1. cleanup: keep only the newest team-role notification per person
delete from notifications n
where n.kind = 'atlast.staff_role' and n.read_at is null
  and exists (select 1 from notifications m where m.user_id = n.user_id and m.kind = n.kind and m.read_at is null
              and (m.created_at, m.id) > (n.created_at, n.id));

-- 2. team-role changes replace their notification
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
  -- Same role again: nothing changes, so no audit entry and no new notification.
  if v_old is not distinct from p_role then return; end if;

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
  -- One team-role notification at a time: an unread older one is replaced.
  delete from notifications where user_id = p_user_id and kind = 'atlast.staff_role' and read_at is null;
  begin
    insert into notifications (user_id, kind, entity_id, params)
    values (p_user_id, 'atlast.staff_role', p_user_id, jsonb_build_object('role', p_role));
  exception when others then raise warning 'set_atlast_staff: notification failed: %', sqlerrm;
  end;
end $function$;

-- 3. payment reference used once per group
create or replace function trg_guard_duplicate_reference() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.type in ('contribution', 'repayment') and nullif(trim(coalesce(new.reference, '')), '') is not null then
    if exists (
      select 1 from transactions t
      where t.group_id = new.group_id
        and t.type in ('contribution', 'repayment')
        and lower(trim(t.reference)) = lower(trim(new.reference))
        and not exists (select 1 from transactions r where r.reversed_transaction_id = t.id)
    ) then
      raise exception 'This payment reference (%) has already been recorded in this group. Check the Statement before entering it again.', trim(new.reference);
    end if;
  end if;
  return new;
end $$;
drop trigger if exists guard_duplicate_reference on transactions;
create trigger guard_duplicate_reference before insert on transactions
  for each row execute function trg_guard_duplicate_reference();

-- 4. group names unique
create unique index if not exists groups_name_unique on groups (lower(trim(name)));

-- 5. one group per person (active or applying)
create unique index if not exists memberships_one_group_per_person on memberships (user_id)
  where status in ('active', 'pending');

-- 6. phone numbers: digits only
alter table profiles drop constraint if exists profiles_phone_digits;
alter table profiles add constraint profiles_phone_digits check (phone ~ '^[0-9]{9,15}$');

commit;
