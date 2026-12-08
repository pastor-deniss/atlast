import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AtlastLogo } from '@/components/atlast-logo';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { TextField } from '@/components/ui/text-field';
import { Spacing } from '@/constants/theme';
import { useAppLock } from '@/lib/auth/app-lock-context';
import { authenticateWithBiometric, isBiometricEnabled } from '@/lib/auth/biometric';
import { verifyPin } from '@/lib/auth/pin';
import { useT } from '@/lib/i18n';

export default function UnlockScreen() {
  const router = useRouter();
  const { unlock } = useAppLock();
  const t = useT();

  const [pin, setPinValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [biometricReady, setBiometricReady] = useState(false);

  useEffect(() => {
    isBiometricEnabled().then((enabled) => {
      setBiometricReady(enabled);
      if (enabled) tryBiometric();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function tryBiometric() {
    const success = await authenticateWithBiometric();
    if (success) unlock();
  }

  async function handleUnlock() {
    setError(null);
    // 4 digits now; a phone set up before 2026-12-08 may still hold a 6-digit PIN.
    if (pin.length < 4) {
      setError('Enter your PIN.');
      return;
    }
    setChecking(true);
    const valid = await verifyPin(pin);
    setChecking(false);
    if (!valid) {
      setError('Incorrect PIN.');
      setPinValue('');
      return;
    }
    unlock();
  }

  return (
    <ThemedView style={styles.flex}>
      <SafeAreaView style={styles.flex} edges={['top', 'bottom']}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <AtlastLogo width={180} />
          <ThemedText type="default" themeColor="textSecondary">
            {t('Enter your PIN to continue')}
          </ThemedText>

          <TextField
            label={t('PIN')}
            value={pin}
            onChangeText={(v) => setPinValue(v.replace(/\D/g, '').slice(0, 6))}
            keyboardType="number-pad"
            secureTextEntry
            maxLength={6}
            autoFocus
            style={styles.pinInput}
          />

          {error ? (
            <ThemedText type="small" themeColor="danger">
              {t(error)}
            </ThemedText>
          ) : null}

          <Button title={t('Unlock')} onPress={handleUnlock} loading={checking} />

          {biometricReady ? (
            <Button title={t('Use Face ID / Fingerprint')} variant="secondary" onPress={tryBiometric} />
          ) : null}

          <Pressable style={styles.forgot} onPress={() => router.push('/forgot-pin')}>
            <ThemedText type="link" themeColor="primary">
              {t('Forgot PIN?')}
            </ThemedText>
          </Pressable>
        </ScrollView>
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { flexGrow: 1, justifyContent: 'center', padding: Spacing.four, gap: Spacing.three },
  pinInput: { fontSize: 24, letterSpacing: 8, textAlign: 'center' },
  forgot: { alignItems: 'center', marginTop: Spacing.two },
});
