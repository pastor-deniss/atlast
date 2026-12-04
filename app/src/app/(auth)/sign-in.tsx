import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { PhoneField } from '@/components/phone-field';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { TextField } from '@/components/ui/text-field';
import { Spacing } from '@/constants/theme';
import { useAppLock } from '@/lib/auth/app-lock-context';
import { useT } from '@/lib/i18n';
import { COUNTRIES, isValidE164, toE164, type CountryCode } from '@/lib/phone';
import { PIN_LENGTH, signInWithPin } from '@/lib/pin-auth';

// Phone number + 6-digit PIN, no SMS. Once the session opens, the root
// layout's guards move the member into the app.
export default function SignInScreen() {
  const router = useRouter();
  const t = useT();
  const { completePinSetup } = useAppLock();

  const [localNumber, setLocalNumber] = useState('');
  const [countryCode, setCountryCode] = useState<CountryCode>('TZ');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const country = COUNTRIES.find((c) => c.code === countryCode)!;
  const phone = toE164(country.dialCode, localNumber);

  async function handleSignIn() {
    setError(null);
    if (!isValidE164(phone)) {
      setError('Enter a valid phone number.');
      return;
    }
    if (pin.length !== PIN_LENGTH) {
      setError('Enter your 6-digit PIN.');
      return;
    }
    setSubmitting(true);
    const message = await signInWithPin(phone, pin, completePinSetup);
    setSubmitting(false);
    if (message) {
      setError(message);
      setPin('');
    }
  }

  return (
    <ThemedView style={styles.flex}>
      <SafeAreaView style={styles.flex} edges={['bottom']}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <PhoneField
            countryCode={countryCode}
            onCountryChange={setCountryCode}
            localNumber={localNumber}
            onLocalNumberChange={setLocalNumber}
          />

          <TextField
            label={t('PIN')}
            value={pin}
            onChangeText={(v) => setPin(v.replace(/\D/g, '').slice(0, PIN_LENGTH))}
            keyboardType="number-pad"
            secureTextEntry
            maxLength={PIN_LENGTH}
            style={styles.pinInput}
            onSubmitEditing={handleSignIn}
          />

          {error ? (
            <ThemedText type="small" themeColor="danger">
              {t(error)}
            </ThemedText>
          ) : null}

          <Button title={t('Sign In')} onPress={handleSignIn} loading={submitting} />

          <View style={styles.help}>
            <ThemedText type="small" themeColor="textSecondary">
              {t('Forgot your PIN, or new to AtLast? Ask your Group Admin or Treasurer for a code.')}
            </ThemedText>
            <Pressable onPress={() => router.replace('/(auth)/activate')}>
              <ThemedText type="link" themeColor="primary">
                {t('I have a code')}
              </ThemedText>
            </Pressable>
          </View>
        </ScrollView>
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { padding: Spacing.four, gap: Spacing.three },
  pinInput: { fontSize: 24, letterSpacing: 8, textAlign: 'center' },
  help: { gap: Spacing.one, marginTop: Spacing.two },
});
