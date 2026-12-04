import { setPin } from '@/lib/auth/pin';
import { functionErrorMessage } from '@/lib/function-error';
import { supabase } from '@/lib/supabase';

// Sign-in with phone number + 6-digit PIN, no SMS (Edge Function `pin-auth`,
// rules in .scratch/atlast-mvp-spec/pin-sign-in.sql). A Group Admin or the
// Treasurer hands out a one-time access code in person: an invite for a new
// person, or a reset for a member who forgot their PIN. Codes last 48 hours.

export const PIN_LENGTH = 6;
const WEAK_PINS = new Set(['000000', '111111', '123456', '654321', '112233', '121212']);

/** Same rule as the server; checked here first so the member hears it sooner. */
export function pinProblem(pin: string, confirm?: string): string | null {
  if (!/^\d{6}$/.test(pin)) return 'Your PIN must be 6 digits.';
  if (WEAK_PINS.has(pin)) return 'That PIN is too easy to guess. Choose a different one.';
  if (confirm !== undefined && pin !== confirm) return "The PINs don't match.";
  return null;
}

type SessionTokens = { access_token: string; refresh_token: string };

/**
 * Open the session. On a phone the same PIN also becomes this device's
 * unlock PIN, so the member isn't asked to make a second one.
 * `completePinSetup` comes from AppLockContext.
 */
async function startSession(tokens: SessionTokens, pin: string, completePinSetup: () => void) {
  await setPin(pin);
  completePinSetup();
  const { error } = await supabase.auth.setSession(tokens);
  return error ? error.message : null;
}

async function call(body: Record<string, unknown>) {
  const { data, error } = await supabase.functions.invoke('pin-auth', { body });
  if (error) return { data: null, error: await functionErrorMessage(error) };
  return { data: data as Record<string, unknown>, error: null };
}

export async function signInWithPin(phone: string, pin: string, completePinSetup: () => void) {
  const { data, error } = await call({ action: 'sign_in', phone, pin });
  if (error || !data) return error ?? 'Something went wrong. Please try again.';
  return startSession(data.session as SessionTokens, pin, completePinSetup);
}

export async function activateWithCode(phone: string, code: string, pin: string, completePinSetup: () => void) {
  const { data, error } = await call({ action: 'activate', phone, code, pin });
  if (error || !data) return error ?? 'Something went wrong. Please try again.';
  return startSession(data.session as SessionTokens, pin, completePinSetup);
}

/** Change the sign-in PIN (and, on a phone, this device's unlock PIN with it). */
export async function changePin(currentPin: string, newPin: string): Promise<string | null> {
  const { error } = await call({ action: 'change_pin', current_pin: currentPin, new_pin: newPin });
  if (error) return error;
  await setPin(newPin);
  return null;
}

export type IssuedCode = { code: string; kind: 'invite' | 'reset'; name: string; expires_at: string };

/** Group Admin / Treasurer: a reset code for a member, or an invite for a new person. */
export async function issueAccessCode(
  args:
    | { group_id: string | null; user_id: string }
    | { group_id: string | null; phone: string; first_name: string; last_name: string }
): Promise<{ data: IssuedCode | null; error: string | null }> {
  const { data, error } = await call({ action: 'issue', ...args });
  return { data: data as IssuedCode | null, error };
}

/** "Your AtLast code" message the officer can share or read out. */
export function codeMessage(c: IssuedCode, expires: string, t: (s: string, v?: Record<string, string>) => string) {
  return c.kind === 'invite'
    ? t('Your AtLast invite code is {code}. Open AtLast, tap "I have a code", and enter it with your phone number. It works until {expires}.', { code: c.code, expires })
    : t('Your AtLast PIN reset code is {code}. Open AtLast, tap "I have a code", and enter it with your phone number. It works until {expires}.', { code: c.code, expires });
}
