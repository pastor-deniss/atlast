import { useState } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { Spacing } from '@/constants/theme';
import { useAppLock } from '@/lib/auth/app-lock-context';
import { signOutAndWipeLocalSecrets } from '@/lib/auth/sign-out';
import { useT } from '@/lib/i18n';

// No SMS: a forgotten PIN is reset with a one-time code from the Group Admin
// or Treasurer. Signing out here returns to the welcome screen, where
// "I have a code" takes the reset code and the new PIN.
export default function ForgotPinScreen() {
  const { refreshPinExists } = useAppLock();
  const t = useT();
  const [busy, setBusy] = useState(false);

  async function handleHaveCode() {
    setBusy(true);
    await signOutAndWipeLocalSecrets();
    await refreshPinExists();
    setBusy(false);
  }

  return (
    <ThemedView style={styles.flex}>
      <SafeAreaView style={styles.flex} edges={['top', 'bottom']}>
        <ScrollView contentContainerStyle={styles.content}>
          <ThemedText type="title">{t('Forgot PIN')}</ThemedText>
          <ThemedText type="default" themeColor="textSecondary">
            {t('Ask your Group Admin or Treasurer for a PIN reset code. When you have it, tap below, then choose "I have a code".')}
          </ThemedText>
          <Button title={t('I have a reset code')} onPress={handleHaveCode} loading={busy} />
        </ScrollView>
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { flexGrow: 1, justifyContent: 'center', padding: Spacing.four, gap: Spacing.three },
});
