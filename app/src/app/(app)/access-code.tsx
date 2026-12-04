import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { PhoneField } from '@/components/phone-field';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/screen';
import { TextField } from '@/components/ui/text-field';
import { Spacing } from '@/constants/theme';
import { formatDateTime } from '@/lib/datetime';
import { useT } from '@/lib/i18n';
import { useMembership } from '@/lib/membership-context';
import { COUNTRIES, isValidE164, toE164, type CountryCode } from '@/lib/phone';
import { codeMessage, issueAccessCode, type IssuedCode } from '@/lib/pin-auth';
import { shareApp } from '@/lib/share-app';

// Group Admin / Treasurer / AtLast staff: give someone a one-time code (valid 48 hours).
//   ?member=<id>&name=<name>  a PIN reset code for that member
//   no params                 an invite for a new person (name + phone)
//   &group=<id>&groupName=..  for AtLast staff, who are not in the group
//   ?staff=1                  owner: an invite with no group, for a new team member
//   ?staff=1&member=..&name=..  owner: a PIN reset code for a team member (no group)
// The code is shown once; it is handed over in person (or shared).
export default function AccessCodeScreen() {
  const params = useLocalSearchParams<{ member?: string; name?: string; group?: string; groupName?: string; staff?: string }>();
  const { member, name } = params;
  const { group: myGroup } = useMembership();
  const t = useT();
  const isReset = !!member;
  const isStaffInvite = params.staff === '1';
  const group = isStaffInvite
    ? null
    : params.group
      ? { id: params.group, name: params.groupName ?? '' }
      : myGroup
        ? { id: myGroup.id, name: myGroup.name }
        : null;

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [localNumber, setLocalNumber] = useState('');
  const [countryCode, setCountryCode] = useState<CountryCode>('TZ');
  const [issued, setIssued] = useState<IssuedCode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const country = COUNTRIES.find((c) => c.code === countryCode)!;
  const phone = toE164(country.dialCode, localNumber);

  async function handleIssue() {
    if (!group && !isStaffInvite) return;
    setError(null);
    if (!isReset) {
      if (!firstName.trim() || !lastName.trim()) return setError('Enter their first and last name.');
      if (!isValidE164(phone)) return setError('Enter a valid phone number.');
    }
    setBusy(true);
    const result = await issueAccessCode(
      isReset
        ? { group_id: group?.id ?? null, user_id: member! }
        : { group_id: group?.id ?? null, phone, first_name: firstName.trim(), last_name: lastName.trim() }
    );
    setBusy(false);
    if (result.error || !result.data) setError(result.error ?? 'Something went wrong. Please try again.');
    else setIssued(result.data);
  }

  async function handleShare() {
    if (!issued) return;
    const outcome = await shareApp(codeMessage(issued, formatDateTime(issued.expires_at), t));
    setNotice(outcome === 'copied' ? t('Message copied. Paste it into WhatsApp or SMS.') : null);
  }

  if (issued) {
    return (
      <ThemedView style={styles.flex}>
        <SafeAreaView style={styles.flex} edges={['bottom']}>
          <ScrollView contentContainerStyle={styles.content}>
            <Card style={styles.codeCard}>
              <ThemedText type="small" themeColor="textSecondary">
                {issued.kind === 'invite' ? t('Invite code for {name}', { name: issued.name }) : t('PIN reset code for {name}', { name: issued.name })}
              </ThemedText>
              <ThemedText type="title" selectable style={styles.code}>
                {issued.code}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {t('Works once, until {date}', { date: formatDateTime(issued.expires_at) })}
              </ThemedText>
            </Card>
            <ThemedText type="default" themeColor="textSecondary">
              {t('Give this code to {name} yourself, best in person. They open AtLast, tap "I have a code", enter their phone number and this code, and choose their PIN.', { name: issued.name })}
            </ThemedText>
            {issued.kind === 'invite' && !isStaffInvite ? (
              <ThemedText type="small" themeColor="textSecondary">
                {t('Their account will apply to join the group. Admission still goes to a member vote.')}
              </ThemedText>
            ) : null}
            <ThemedText type="small" themeColor="textSecondary">
              {t('You will not see this code again. Making a new code cancels this one.')}
            </ThemedText>
            <Button title={t('Share code')} variant="secondary" onPress={handleShare} />
            {notice ? (
              <ThemedText type="small" themeColor="primary">
                {notice}
              </ThemedText>
            ) : null}
          </ScrollView>
        </SafeAreaView>
      </ThemedView>
    );
  }

  return (
    <ThemedView style={styles.flex}>
      <SafeAreaView style={styles.flex} edges={['bottom']}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          {isReset ? (
            <>
              <ThemedText type="subtitle">{name ?? ''}</ThemedText>
              <ThemedText type="default" themeColor="textSecondary">
                {isStaffInvite
                  ? t('Give a PIN reset code only when the team member asks you in person. Their old PIN stops working once they use it.')
                  : t('Give a PIN reset code only when the member asks you in person. They and the other officers are told a code was made, and their old PIN stops working once they use it.')}
              </ThemedText>
            </>
          ) : (
            <>
              <ThemedText type="default" themeColor="textSecondary">
                {isStaffInvite
                  ? t('Invite a new AtLast team member. They get an account without joining any group; then add them on the Team screen.')
                  : t('Invite a new person to AtLast. They get an account and apply to join {group}; members still vote on admitting them.', { group: group?.name ?? '' })}
              </ThemedText>
              <TextField label={t('First Name')} value={firstName} onChangeText={setFirstName} />
              <TextField label={t('Last Name')} value={lastName} onChangeText={setLastName} />
              <PhoneField
                countryCode={countryCode}
                onCountryChange={setCountryCode}
                localNumber={localNumber}
                onLocalNumberChange={setLocalNumber}
              />
            </>
          )}

          {error ? (
            <ThemedText type="small" themeColor="danger">
              {t(error)}
            </ThemedText>
          ) : null}

          <View>
            <Button title={isReset ? t('Make reset code') : t('Make invite code')} onPress={handleIssue} loading={busy} />
          </View>
        </ScrollView>
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { padding: Spacing.four, gap: Spacing.three },
  codeCard: { alignItems: 'center', gap: Spacing.two, paddingVertical: Spacing.four },
  code: { letterSpacing: 4, fontVariant: ['tabular-nums'] },
});
