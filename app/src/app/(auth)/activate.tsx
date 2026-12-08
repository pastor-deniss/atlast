import { useState } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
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
import { activateWithCode, PIN_LENGTH, pinProblem } from '@/lib/pin-auth';

// Redeem an access code from the Group Admin or Treasurer: an invite (opens
// a new account and applies to their group) or a PIN reset. Either way the
// member chooses their PIN here and is signed in.
export default function ActivateScreen() {
  const t = useT();
  const { completePinSetup } = useAppLock();

  const [localNumber, setLocalNumber] = useState('');
  const [countryCode, setCountryCode] = useState<CountryCode>('TZ');
  const [code, setCode] = useState('');
  const [pin, setPin] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const country = COUNTRIES.find((c) => c.code === countryCode)!;
  const phone = toE164(country.dialCode, localNumber);

  async function handleActivate() {
    setError(null);
    if (!isValidE164(phone)) {
      setError('Enter a valid phone number.');
      return;
    }
    if (code.replace(/[^A-Za-z0-9]/g, '').length !== 8) {
      setError('Enter the 8-character code.');
      return;
    }
    const problem = pinProblem(pin, confirm);
    if (problem) {
      setError(problem);
      return;
    }
    setSubmitting(true);
    const message = await activateWithCode(phone, code, pin, completePinSetup);
    setSubmitting(false);
    if (message) setError(message);
  }

  const pinInput = (value: string, onChange: (v: string) => void, label: string) => (
    <TextField
      label={label}
      value={value}
      onChangeText={(v) => onChange(v.replace(/\D/g, '').slice(0, PIN_LENGTH))}
      keyboardType="number-pad"
      secureTextEntry
      maxLength={PIN_LENGTH}
      style={styles.pinInput}
    />
  );

  return (
    <ThemedView style={styles.flex}>
      <SafeAreaView style={styles.flex} edges={['bottom']}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <ThemedText type="default" themeColor="textSecondary">
            {t('Your Group Admin or Treasurer gives you a one-time code. Enter it with your phone number, then choose a 4-digit PIN you will use to sign in.')}
          </ThemedText>

          <PhoneField
            countryCode={countryCode}
            onCountryChange={setCountryCode}
            localNumber={localNumber}
            onLocalNumberChange={setLocalNumber}
          />

          <TextField
            label={t('Code')}
            value={code}
            onChangeText={(v) => setCode(v.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 9))}
            autoCapitalize="characters"
            autoCorrect={false}
            placeholder="ABCD-2345"
            style={styles.codeInput}
          />

          {pinInput(pin, setPin, t('Choose a 4-digit PIN'))}
          {pinInput(confirm, setConfirm, t('Enter the PIN again'))}

          {error ? (
            <ThemedText type="small" themeColor="danger">
              {t(error)}
            </ThemedText>
          ) : null}

          <Button title={t('Continue')} onPress={handleActivate} loading={submitting} />
        </ScrollView>
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { padding: Spacing.four, gap: Spacing.three },
  codeInput: { fontSize: 22, letterSpacing: 4, textAlign: 'center' },
  pinInput: { fontSize: 24, letterSpacing: 8, textAlign: 'center' },
});
