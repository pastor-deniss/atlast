-- 4-digit PINs (2026-12-08): fewer combinations (10,000), so the lockout now
-- escalates. Each run of 5 wrong PINs locks the number: 15 minutes the first
-- time, 1 hour the second, then 24 hours each time. A correct PIN (or a
-- reset code being used) clears the record. Never a permanent lock, so the
-- owner (whom nobody can reset) can't be locked out for good.
alter table pin_sign_in_attempts add column if not exists lockouts integer not null default 0;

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
    set failed_count = pin_sign_in_attempts.failed_count + 1,
        locked_until = null,
        updated_at = now();
  update pin_sign_in_attempts
  set lockouts = lockouts + 1,
      locked_until = now() + case lockouts when 0 then interval '15 minutes'
                                           when 1 then interval '1 hour'
                                           else interval '24 hours' end,
      failed_count = 0
  where phone = v_phone and failed_count >= 5;
end $$;

revoke all on function record_pin_sign_in(text, boolean) from public, anon, authenticated;
grant execute on function record_pin_sign_in(text, boolean) to service_role;
