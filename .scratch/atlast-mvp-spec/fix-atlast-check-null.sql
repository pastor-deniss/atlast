-- SECURITY FIX (2026-12-04): atlast_admin_check_for_group let through anyone
-- who is not on the AtLast team (their role is null, and NOT(NULL) is NULL,
-- which an IF treats as false). Callers: atlast_set_group_rules,
-- open_group_rule_vote, decide_group_rule_change, decide_escalated_complaint.
-- Found while testing complaint escalation; audit log showed no misuse.

CREATE OR REPLACE FUNCTION public.atlast_admin_check_for_group(p_user_id uuid, p_group_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_role text := atlast_role_of(p_user_id);
begin
  -- v_role is null for anyone not on the AtLast team; without this test
  -- "not (null = 'owner' or ...)" is null and the check let them through.
  if v_role is null or not (v_role = 'owner'
          or (v_role = 'steward' and exists (select 1 from atlast_steward_groups
                                             where group_id = p_group_id and steward_id = p_user_id))) then
    raise exception 'Only the AtLast Steward of this group or the AtLast owner can do this.';
  end if;
  if exists (select 1 from memberships where group_id = p_group_id and user_id = p_user_id
             and role in ('group_admin', 'treasurer') and status = 'active') then
    raise exception 'You are an officer of this group, so you cannot also act as AtLast for it.';
  end if;
end $function$;
