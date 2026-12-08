// pin-auth: sign in with phone number + 4-digit PIN, no SMS.
// Rules live in SQL (.scratch/atlast-mvp-spec/pin-sign-in.sql).
//
//   issue     (signed in) Group Admin / Treasurer / AtLast admin gets a
//             one-time access code: { group_id, user_id } for a PIN reset,
//             or { group_id, phone, first_name, last_name } for a new person.
//   activate  (no session) { phone, code, pin }: redeem a code and set the
//             PIN. Creates the account for an invite. Returns a session.
//   sign_in   (no session) { phone, pin }. Returns a session.
//   change_pin (signed in) { current_pin, new_pin }.
//
// The Supabase password is HMAC-SHA256(PIN_PEPPER, user_id:pin), never the
// PIN itself, so PINs can only be tried through here. Every 5 wrong ones lock
// the number: 15 minutes, then 1 hour, then 24 hours each time
// (record_pin_sign_in, .scratch/atlast-mvp-spec/pin-4-digits-lockout.sql).
//
// Deploy with --no-verify-jwt: activate and sign_in have no session; issue
// checks the caller's token itself.
import { createClient } from 'npm:@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const PIN_PEPPER = Deno.env.get('PIN_PEPPER');

// No 0/O, 1/I/L: easy to read out and type.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const WEAK_PINS = new Set(['0000', '1111', '2222', '3333', '4444', '5555', '6666', '7777', '8888', '9999', '1234', '4321', '0123', '9876', '1212', '1122', '2580', '0852']);
const PIN_RE = /^\d{4}$/;

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: cors });
const fail = (error: string, status = 400) => reply({ error }, status);

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });

// Fixed sentences (the app translates them), chosen by how long is left.
function lockedMessage(until: string) {
  const minutes = (new Date(until).getTime() - Date.now()) / 60000;
  if (minutes <= 15) return 'Too many wrong PINs. Try again in 15 minutes.';
  if (minutes <= 60) return 'Too many wrong PINs. Try again in 1 hour.';
  return 'Too many wrong PINs. Try again in 24 hours.';
}

const digits = (s: unknown) => String(s ?? '').replace(/\D/g, '');
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

async function sha256(text: string) {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

async function derivePassword(userId: string, pin: string) {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(PIN_PEPPER!), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${userId}:${pin}`)));
}

/** Codes are typed as e.g. "K7Q4-M2XB"; compare without dash/space/case. */
const normalizeCode = (code: unknown) => String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

function newCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

/** Pull "message" out of a Postgres exception for the user. */
const sqlMessage = (e: { message?: string } | null) => e?.message ?? 'Something went wrong.';

async function signIn(phone: string, userId: string, pin: string) {
  const anon = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false } });
  const { data, error } = await anon.auth.signInWithPassword({ phone, password: await derivePassword(userId, pin) });
  if (error || !data.session) return null;
  return { access_token: data.session.access_token, refresh_token: data.session.refresh_token };
}

async function userIdForPhone(phone: string) {
  const { data } = await admin.from('profiles').select('id').eq('phone', phone).maybeSingle();
  return (data?.id as string | undefined) ?? null;
}

async function handleIssue(req: Request, p: Record<string, unknown>) {
  const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return fail('Please sign in again.', 401);
  const { data: who, error: whoError } = await admin.auth.getUser(token);
  if (whoError || !who.user) return fail('Please sign in again.', 401);

  const code = newCode();
  const { data, error } = await admin.rpc('issue_access_code', {
    p_group_id: p.group_id ?? null,
    p_issuer_id: who.user.id,
    p_user_id: p.user_id ?? null,
    p_phone: p.user_id ? null : digits(p.phone),
    p_first_name: p.first_name ?? null,
    p_last_name: p.last_name ?? null,
    p_code_hash: await sha256(code),
  });
  if (error) return fail(sqlMessage(error));
  return reply({ ...data, code: `${code.slice(0, 4)}-${code.slice(4)}` });
}

async function handleActivate(p: Record<string, unknown>) {
  const phone = digits(p.phone);
  const pin = String(p.pin ?? '');
  const codeText = normalizeCode(p.code);
  if (phone.length < 9) return fail('Enter a valid phone number.');
  if (!PIN_RE.test(pin)) return fail('Your PIN must be 4 digits.');
  if (WEAK_PINS.has(pin)) return fail('That PIN is too easy to guess. Choose a different one.');
  if (codeText.length !== 8) return fail('Enter the 8-character code.');

  const { data: check, error: checkError } = await admin.rpc('check_access_code', {
    p_phone: phone,
    p_code_hash: await sha256(codeText),
  });
  if (checkError || !check?.ok) {
    return fail('That code is not valid or has expired. Ask your Group Admin or Treasurer for a new one.');
  }

  let userId: string;
  if (check.kind === 'invite') {
    const existing = await userIdForPhone(phone);
    if (existing) return fail('This number already has an AtLast account. Sign in instead.');
    // Create with a throwaway password first: the real one needs the new id.
    const { data: created, error: createError } = await admin.auth.admin.createUser({
      phone,
      phone_confirm: true,
      password: crypto.randomUUID() + crypto.randomUUID(),
      user_metadata: { first_name: check.first_name, last_name: check.last_name },
    });
    if (createError || !created.user) {
      console.error('pin-auth: createUser failed', createError);
      return fail('Could not create your account. Please try again.', 500);
    }
    userId = created.user.id;
  } else {
    userId = check.user_id;
  }

  const { error: pwError } = await admin.auth.admin.updateUserById(userId, {
    password: await derivePassword(userId, pin),
  });
  if (pwError) {
    console.error('pin-auth: set password failed', pwError);
    return fail('Could not set your PIN. Please try again.', 500);
  }

  const { error: consumeError } = await admin.rpc('consume_access_code', { p_code_id: check.id, p_user_id: userId });
  if (consumeError) return fail(sqlMessage(consumeError));
  await admin.rpc('record_pin_sign_in', { p_phone: phone, p_ok: true });

  const session = await signIn(phone, userId, pin);
  if (!session) return fail('Your PIN is set. Please sign in.', 500);
  return reply({ session, kind: check.kind });
}

async function handleSignIn(p: Record<string, unknown>) {
  const phone = digits(p.phone);
  const pin = String(p.pin ?? '');
  if (phone.length < 9 || !PIN_RE.test(pin)) return fail('Enter your phone number and 4-digit PIN.');

  const { data: lockedUntil } = await admin.rpc('pin_sign_in_locked_until', { p_phone: phone });
  if (lockedUntil) {
    return reply({ error: lockedMessage(lockedUntil), locked_until: lockedUntil }, 429);
  }

  const userId = await userIdForPhone(phone);
  const session = userId ? await signIn(phone, userId, pin) : null;
  await admin.rpc('record_pin_sign_in', { p_phone: phone, p_ok: !!session });
  if (!session) {
    const { data: nowLocked } = await admin.rpc('pin_sign_in_locked_until', { p_phone: phone });
    if (nowLocked) return reply({ error: lockedMessage(nowLocked), locked_until: nowLocked }, 429);
    return fail('Phone number or PIN is wrong.', 401);
  }
  return reply({ session });
}

async function handleChangePin(req: Request, p: Record<string, unknown>) {
  const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return fail('Please sign in again.', 401);
  const { data: who, error: whoError } = await admin.auth.getUser(token);
  if (whoError || !who.user?.phone) return fail('Please sign in again.', 401);
  const userId = who.user.id;
  const phone = digits(who.user.phone);

  const current = String(p.current_pin ?? '');
  const next = String(p.new_pin ?? '');
  if (!PIN_RE.test(next)) return fail('Your PIN must be 4 digits.');
  if (WEAK_PINS.has(next)) return fail('That PIN is too easy to guess. Choose a different one.');

  const { data: lockedUntil } = await admin.rpc('pin_sign_in_locked_until', { p_phone: phone });
  if (lockedUntil) return reply({ error: lockedMessage(lockedUntil) }, 429);

  // Checking the current PIN opens a throwaway session; close it again.
  const check = PIN_RE.test(current) ? await signIn(phone, userId, current) : null;
  await admin.rpc('record_pin_sign_in', { p_phone: phone, p_ok: !!check });
  if (!check) return fail('Your current PIN is wrong.');
  await admin.auth.admin.signOut(check.access_token, 'local');

  const { error } = await admin.auth.admin.updateUserById(userId, { password: await derivePassword(userId, next) });
  if (error) {
    console.error('pin-auth: change pin failed', error);
    return fail('Could not set your PIN. Please try again.', 500);
  }
  return reply({ ok: true });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return fail('Method not allowed', 405);
  if (!PIN_PEPPER) {
    console.error('pin-auth: PIN_PEPPER is not set');
    return fail('Sign-in is not configured.', 500);
  }

  let p: Record<string, unknown>;
  try {
    p = await req.json();
  } catch {
    return fail('Invalid JSON body');
  }

  switch (p.action) {
    case 'issue':
      return handleIssue(req, p);
    case 'activate':
      return handleActivate(p);
    case 'sign_in':
      return handleSignIn(p);
    case 'change_pin':
      return handleChangePin(req, p);
    default:
      return fail('Unknown action.');
  }
});
