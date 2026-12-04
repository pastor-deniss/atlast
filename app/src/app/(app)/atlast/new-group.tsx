import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { PhoneField } from '@/components/phone-field';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { Card, SectionTitle } from '@/components/ui/screen';
import { TextField } from '@/components/ui/text-field';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { createGroup, CURRENCY_BY_COUNTRY, setFirstAdmin, type FirstAdminResult } from '@/lib/atlast-staff';
import { formatDateTime } from '@/lib/datetime';
import { useT } from '@/lib/i18n';
import { COUNTRIES, isValidE164, toE164, type CountryCode } from '@/lib/phone';
import { codeMessage } from '@/lib/pin-auth';
import { shareApp } from '@/lib/share-app';

// Owner only: create a group and name its first Group Admin.
//   no params              a new group
//   ?group=<id>&name=<n>   name the first Group Admin of a group that has none
// Someone with an AtLast account becomes Group Admin at once; someone new
// gets an invite code that makes them Group Admin when they use it.
export default function NewGroupScreen() {
  const t = useT();
  const theme = useTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ group?: string; name?: string }>();
  const adminOnly = !!params.group;

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [country, setCountry] = useState<CountryCode>('TZ');
  const [frequency, setFrequency] = useState<'weekly' | 'monthly'>('monthly');
  const [amount, setAmount] = useState('');
  const [shareValue, setShareValue] = useState('');

  const [adminCountry, setAdminCountry] = useState<CountryCode>('TZ');
  const [adminNumber, setAdminNumber] = useState('');
  const [adminFirst, setAdminFirst] = useState('');
  const [adminLast, setAdminLast] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ groupId: string | null; groupName: string; admin: FirstAdminResult | null; adminError: string | null } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const currency = CURRENCY_BY_COUNTRY[country];
  const num = (s: string) => Number(s.replace(/[^\d.]/g, ''));

  async function handleSubmit() {
    setError(null);
    const dial = COUNTRIES.find((c) => c.code === adminCountry)!.dialCode;
    const adminPhone = toE164(dial, adminNumber);
    if (!adminOnly) {
      if (name.trim().length < 3) return setError('Give the group a name.');
      if (!(num(amount) > 0)) return setError('Enter the contribution amount.');
      if (!(num(shareValue) > 0)) return setError('Enter the share value.');
    }
    if (!isValidE164(adminPhone)) return setError("Enter the Group Admin's phone number.");
    const admin = { phone: adminPhone, first_name: adminFirst.trim(), last_name: adminLast.trim() };

    setBusy(true);
    if (adminOnly) {
      const r = await setFirstAdmin(params.group!, admin);
      setBusy(false);
      if (r.error) return setError(r.error);
      setDone({ groupId: params.group!, groupName: params.name ?? '', admin: r.admin, adminError: null });
      return;
    }
    const r = await createGroup({
      name: name.trim(),
      description: description.trim(),
      country,
      frequency,
      contribution_amount: num(amount),
      share_value: num(shareValue),
      admin,
    });
    setBusy(false);
    if (!r.groupId) return setError(r.error ?? 'Something went wrong. Please try again.');
    setDone({ groupId: r.groupId, groupName: name.trim(), admin: r.admin, adminError: r.admin ? null : r.error });
  }

  const chip = (label: string, on: boolean, onPress: () => void, key: string) => (
    <Pressable
      key={key}
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      onPress={onPress}
      style={[styles.chip, { backgroundColor: on ? theme.primary : theme.backgroundSelected }]}>
      <ThemedText type="small" style={{ color: on ? theme.onPrimary : theme.text }}>
        {label}
      </ThemedText>
    </Pressable>
  );

  if (done) {
    const a = done.admin;
    return (
      <ThemedView style={styles.flex}>
        <ScrollView contentContainerStyle={styles.content}>
          <View style={styles.column}>
            <ThemedText type="subtitle">{done.groupName}</ThemedText>
            {!adminOnly ? (
              <ThemedText type="default" themeColor="textSecondary">
                {t('The group is created.')}
              </ThemedText>
            ) : null}
            {a?.admin === 'existing' ? (
              <Card>
                <ThemedText type="default">{t('{name} is now the Group Admin.', { name: a.name })}</ThemedText>
              </Card>
            ) : a?.admin === 'invited' ? (
              <>
                <Card style={styles.codeCard}>
                  <ThemedText type="small" themeColor="textSecondary">
                    {t('Group Admin invite code for {name}', { name: a.name })}
                  </ThemedText>
                  <ThemedText type="title" selectable style={styles.code}>
                    {a.code}
                  </ThemedText>
                  <ThemedText type="small" themeColor="textSecondary">
                    {t('Works once, until {date}', { date: formatDateTime(a.expires_at) })}
                  </ThemedText>
                </Card>
                <ThemedText type="default" themeColor="textSecondary">
                  {t('Give this code to {name} yourself. When they use it with "I have a code", they become the Group Admin of this group.', { name: a.name })}
                </ThemedText>
                <Button
                  title={t('Share code')}
                  variant="secondary"
                  onPress={async () => {
                    const outcome = await shareApp(codeMessage({ ...a, kind: 'invite' }, formatDateTime(a.expires_at), t));
                    setNotice(outcome === 'copied' ? t('Message copied. Paste it into WhatsApp or SMS.') : null);
                  }}
                />
                {notice ? (
                  <ThemedText type="small" themeColor="primary">
                    {notice}
                  </ThemedText>
                ) : null}
              </>
            ) : (
              <Card>
                <ThemedText type="small" themeColor="danger">
                  {t(done.adminError ?? 'The Group Admin was not set.')}
                </ThemedText>
                <ThemedText type="small" themeColor="textSecondary">
                  {t('Open the group in the Console to name its Group Admin.')}
                </ThemedText>
              </Card>
            )}
            {done.groupId ? (
              <Button
                title={t('Open the group')}
                onPress={() => router.replace({ pathname: '/(app)/atlast/group/[id]', params: { id: done.groupId! } })}
              />
            ) : null}
          </View>
        </ScrollView>
      </ThemedView>
    );
  }

  return (
    <ThemedView style={styles.flex}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.column}>
          {adminOnly ? (
            <ThemedText type="subtitle">{params.name ?? ''}</ThemedText>
          ) : (
            <>
              <SectionTitle title={t('The group')} />
              <Card style={styles.form}>
                <TextField label={t('Group name')} value={name} onChangeText={setName} />
                <TextField label={t('Description (optional)')} value={description} onChangeText={setDescription} multiline />
                <ThemedText type="small" themeColor="textSecondary">
                  {t('Country')}
                </ThemedText>
                <View style={styles.chipRow}>
                  {COUNTRIES.map((c) => chip(`${c.name} (${CURRENCY_BY_COUNTRY[c.code]})`, country === c.code, () => setCountry(c.code), c.code))}
                </View>
                <ThemedText type="small" themeColor="textSecondary">
                  {t('Contribution frequency')}
                </ThemedText>
                <View style={styles.chipRow}>
                  {chip(t('Weekly'), frequency === 'weekly', () => setFrequency('weekly'), 'weekly')}
                  {chip(t('Monthly'), frequency === 'monthly', () => setFrequency('monthly'), 'monthly')}
                </View>
                <TextField
                  label={t('Contribution amount ({currency})', { currency })}
                  value={amount}
                  onChangeText={setAmount}
                  keyboardType="number-pad"
                />
                <TextField
                  label={t('Share value ({currency})', { currency })}
                  value={shareValue}
                  onChangeText={setShareValue}
                  keyboardType="number-pad"
                />
                <ThemedText type="small" themeColor="textSecondary">
                  {t('Loan interest, late penalties and Jamii start at zero. Set them, then lock the rules, from the group page.')}
                </ThemedText>
              </Card>
            </>
          )}

          <SectionTitle title={t('First Group Admin')} />
          <Card style={styles.form}>
            <ThemedText type="small" themeColor="textSecondary">
              {t('If they already use AtLast, they become Group Admin at once. If not, enter their name too and you get an invite code to give them.')}
            </ThemedText>
            <PhoneField
              countryCode={adminCountry}
              onCountryChange={setAdminCountry}
              localNumber={adminNumber}
              onLocalNumberChange={setAdminNumber}
            />
            <TextField label={t('First Name')} value={adminFirst} onChangeText={setAdminFirst} />
            <TextField label={t('Last Name')} value={adminLast} onChangeText={setAdminLast} />
          </Card>

          {error ? (
            <ThemedText type="small" themeColor="danger">
              {t(error)}
            </ThemedText>
          ) : null}
          <Button title={adminOnly ? t('Set Group Admin') : t('Create group')} onPress={handleSubmit} loading={busy} />
        </View>
      </ScrollView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { flexGrow: 1, padding: Spacing.four, paddingBottom: Spacing.five },
  column: { width: '100%', maxWidth: MaxContentWidth, alignSelf: 'center', gap: Spacing.three },
  form: { gap: Spacing.three },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.one },
  chip: { paddingHorizontal: Spacing.three, paddingVertical: Spacing.one + 2, borderRadius: 999 },
  codeCard: { alignItems: 'center', gap: Spacing.two, paddingVertical: Spacing.four },
  code: { letterSpacing: 4 },
});
