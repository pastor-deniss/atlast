-- Wipe Tuanze Group test data and delete 4 test accounts (user-approved 2026-12-08).
create temp table w_people on commit drop as
  select unnest(array['9773ffc7-2765-476c-9909-78816be61168','5ebaeb99-b079-4e10-8264-d4bf04b06ee3',
                      'ee856771-05b9-494d-8475-34d0bee56afe','bcb69d0d-3e72-407e-90c9-d058745eb2e3']::uuid[]) id;
create temp table w_g on commit drop as select '371940ed-b92f-4567-b906-b14ff6b13036'::uuid id;

-- Group activity
delete from member_complaints where group_id in (select id from w_g);
delete from group_spend_requests where group_id in (select id from w_g);
delete from reconciliation_cases where group_id in (select id from w_g);
delete from profit_shareouts where group_id in (select id from w_g);
delete from group_balance_checks where group_id in (select id from w_g);
delete from group_rule_changes where group_id in (select id from w_g);
delete from loan_clarification_requests where loan_id in (select id from loans where group_id in (select id from w_g));
delete from loan_reviewers where loan_id in (select id from loans where group_id in (select id from w_g));
delete from transactions where group_id in (select id from w_g);
delete from loans where group_id in (select id from w_g);
delete from votes where motion_id in (select id from motions where group_id in (select id from w_g));
update memberships set decision_motion_id = null where group_id in (select id from w_g);
delete from motions where group_id in (select id from w_g);
delete from memberships where group_id in (select id from w_g);
delete from announcements where group_id in (select id from w_g);
delete from access_codes where group_id in (select id from w_g);
delete from notifications where group_id in (select id from w_g);
delete from audit_events where group_id in (select id from w_g);

-- The 4 people, anywhere else
delete from notifications where user_id in (select id from w_people);
delete from access_codes where user_id in (select id from w_people) or issued_by in (select id from w_people);
delete from atlast_staff where user_id in (select id from w_people);
delete from audit_events where actor_id in (select id from w_people);
delete from pin_sign_in_attempts where phone in (select phone from profiles where id in (select id from w_people));
delete from profiles where id in (select id from w_people);
delete from auth.users where id in (select id from w_people);
