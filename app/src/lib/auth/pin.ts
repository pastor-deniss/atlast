import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

/**
 * Device-local AtLast PIN (ticket 07 / 14). Never touches the database —
 * only a SHA-256 hash lives in SecureStore, keyed per-device. Losing the
 * device or signing out wipes it (ticket 14, Q6).
 */
const PIN_HASH_KEY = 'thrive_pin_hash';

/** AtLast PINs are 4 digits (the same PIN signs in and unlocks the device). */
export const PIN_LENGTH = 4;

// Trivially-guessable PINs, refused here and by the pin-auth Edge Function
// (keep the two lists the same).
export const WEAK_PINS = new Set(['0000', '1111', '2222', '3333', '4444', '5555', '6666', '7777', '8888', '9999', '1234', '4321', '0123', '9876', '1212', '1122', '2580', '0852']);

export function isWeakPin(pin: string): boolean {
  return WEAK_PINS.has(pin);
}

async function hashPin(pin: string): Promise<string> {
  return Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, pin);
}

// SecureStore has no web implementation, and ticket 07 explicitly scoped the
// PIN/biometric AppLockGate as native-only — web skips the lock gate
// entirely (see AppLockProvider), so these are never called there in
// practice. Guarded anyway so nothing throws if that ever changes.
const isNative = Platform.OS !== 'web';

export async function hasPin(): Promise<boolean> {
  if (!isNative) return true;
  const hash = await SecureStore.getItemAsync(PIN_HASH_KEY);
  return hash !== null;
}

export async function setPin(pin: string): Promise<void> {
  if (!isNative) return;
  const hash = await hashPin(pin);
  await SecureStore.setItemAsync(PIN_HASH_KEY, hash);
}

export async function verifyPin(pin: string): Promise<boolean> {
  if (!isNative) return false; // unreachable in practice — unlock is skipped on web
  const stored = await SecureStore.getItemAsync(PIN_HASH_KEY);
  if (!stored) return false;
  const candidate = await hashPin(pin);
  return candidate === stored;
}

export async function clearPin(): Promise<void> {
  if (!isNative) return;
  await SecureStore.deleteItemAsync(PIN_HASH_KEY);
}
