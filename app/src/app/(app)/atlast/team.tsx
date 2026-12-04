import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { PhoneField } from '@/components/phone-field';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { Card, Divider, Pill, SectionTitle } from '@/components/ui/screen';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { assignSteward, ATLAST_ROLE_LABEL, fetchAtlastAccess, loadTeam, setStaff, type StaffMember } from '@/lib/atlast-staff';
import { useSession } from '@/lib/auth/session-context';
import { loadConsoleGroups, type ConsoleGroup } from '@/lib/group-rules';
import { useT } from '@/lib/i18n';
import { COUNTRIES, isValidE164, toE164, type CountryCode } from '@/lib/phone';

type StaffRole = 'steward' | 'support';

// Owner only: who is on the AtLast team, and which Steward looks after each
// group. Every change is audited and the person is notified.
export default function AtlastTeamScreen() {
  const t = useT();
  const theme = useTheme();
  const router = useRouter();
  const { session } = useSession();
  const [isOwner, setIsOwner] = useState<boolean | null>(null);
  const [staff, setStaffList] = useState<StaffMember[]>([]);
  const [stewardByGroup, setStewardByGroup] = useState<Map<string, string>>(new Map());
  const [groups, setGroups] = useState<ConsoleGroup[]>([]);

  const [localNumber, setLocalNumber] = useState('');
  const [countryCode, setCountryCode] = useState<CountryCode>('TZ');
  const [newRole, setNewRole] = useState<StaffRole>('steward');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!session) return;
    const a = await fetchAtlastAccess(session.user.id);
    setIsOwner(a.role === 'owner');
    if (a.role !== 'owner') return;
    const [team, all] = await Promise.all([loadTeam(), loadConsoleGroups()]);
    setStaffList(team.staff);
    setStewardByGroup(team.stewardByGroup);
    setGroups(all);
  }, [session]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  async function run(key: string, action: () => Promise<{ error: string | null }>) {
    setError(null);
    setBusy(key);
    const { error: message } = await action();
    setBusy(null);
    if (message) setError(message);
    else await load();
  }

  async function handleAdd() {
    const country = COUNTRIES.find((c) => c.code === countryCode)!;
    const phone = toE164(country.dialCode, localNumber);
    if (!isValidE164(phone)) {
      setError('Enter a valid phone number.');
      return;
    }
    await run('add', () => setStaff({ phone, role: newRole }));
    setLocalNumber('');
  }

  const chip = (label: string, on: boolean, onPress: () => void, key: string) => (
    <Pressable
      key={key}
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      disabled={busy !== null}
      onPress={onPress}
      style={[styles.chip, { backgroundColor: on ? theme.primary : theme.backgroundSelected }]}>
      <ThemedText type="small" style={{ color: on ? theme.onPrimary : theme.text }}>
        {label}
      </ThemedText>
    </Pressable>
  );

  if (isOwner === null) return <ThemedView style={styles.flex} />;
  if (!isOwner) {
    return (
      <ThemedView style={[styles.flex, styles.center]}>
        <ThemedText type="default" themeColor="textSecondary">
          {t('Only the AtLast owner can manage the team.')}
        </ThemedText>
      </ThemedView>
    );
  }

  const groupName = new Map(groups.map((g) => [g.id, g.name]));
  const stewards = staff.filter((s) => s.role === 'steward');

  return (
    <ThemedView style={styles.flex}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.column}>
          {error ? (
            <ThemedText type="small" themeColor="danger">
              {t(error)}
            </ThemedText>
          ) : null}

          <SectionTitle title={t('The team')} />
          <Card>
            {staff.length === 0 ? (
              <ThemedText type="small" themeColor="textSecondary">
                {t('Nobody yet. Add your first Steward or Support person below.')}
              </ThemedText>
            ) : (
              staff.map((s, i) => (
                <View key={s.user_id}>
                  {i > 0 ? <Divider /> : null}
                  <View style={styles.person}>
                    <View style={styles.row}>
                      <ThemedText type="smallBold" style={styles.flex}>
                        {s.name || t('Team member')}
                      </ThemedText>
                      <Pill label={t(ATLAST_ROLE_LABEL[s.role])} tone={s.role === 'steward' ? 'good' : 'neutral'} />
                    </View>
                    {s.role === 'steward' ? (
                      <ThemedText type="small" themeColor="textSecondary">
                        {s.groups.length
                          ? t('Looks after: {groups}', { groups: s.groups.map((g) => groupName.get(g) ?? '').join(', ') })
                          : t('No groups yet')}
                      </ThemedText>
                    ) : null}
                    <View style={styles.chipRow}>
                      {chip(
                        s.role === 'steward' ? t('Make Support') : t('Make Steward'),
                        false,
                        () => run(s.user_id, () => setStaff({ user_id: s.user_id, role: s.role === 'steward' ? 'support' : 'steward' })),
                        'switch'
                      )}
                      {chip(t('Remove from team'), false, () => run(s.user_id, () => setStaff({ user_id: s.user_id, role: null })), 'remove')}
                      {chip(
                        t('PIN reset code'),
                        false,
                        () => router.push({ pathname: '/(app)/access-code', params: { staff: '1', member: s.user_id, name: s.name } }),
                        'reset'
                      )}
                    </View>
                  </View>
                </View>
              ))
            )}
          </Card>

          <SectionTitle title={t('Add to the team')} />
          <Card style={styles.form}>
            <ThemedText type="small" themeColor="textSecondary">
              {t('They need an AtLast account first. If they have none, make them a staff invite code, and add them here once they have chosen their PIN.')}
            </ThemedText>
            <PhoneField
              countryCode={countryCode}
              onCountryChange={setCountryCode}
              localNumber={localNumber}
              onLocalNumberChange={setLocalNumber}
            />
            <View style={styles.chipRow}>
              {chip(t('Steward'), newRole === 'steward', () => setNewRole('steward'), 'steward')}
              {chip(t('Support'), newRole === 'support', () => setNewRole('support'), 'support')}
            </View>
            <ThemedText type="small" themeColor="textSecondary">
              {newRole === 'steward'
                ? t('A Steward looks after the groups you give them: rules, rule votes, records and access codes.')
                : t('Support reads every group and gives access codes, but cannot change rules.')}
            </ThemedText>
            <Button title={t('Add to the team')} onPress={handleAdd} loading={busy === 'add'} />
            <Button
              title={t('Make a staff invite code')}
              variant="secondary"
              onPress={() => router.push({ pathname: '/(app)/access-code', params: { staff: '1' } })}
            />
          </Card>

          <SectionTitle title={t('Who looks after each group')} />
          <Card>
            {groups.map((g, i) => (
              <View key={g.id}>
                {i > 0 ? <Divider /> : null}
                <View style={styles.person}>
                  <ThemedText type="smallBold">{g.name}</ThemedText>
                  {stewards.length === 0 ? (
                    <ThemedText type="small" themeColor="textSecondary">
                      {t('Add a Steward to the team first.')}
                    </ThemedText>
                  ) : (
                    <View style={styles.chipRow}>
                      {chip(t('No Steward'), !stewardByGroup.has(g.id), () => run(g.id, () => assignSteward(g.id, null)), 'none')}
                      {stewards.map((s) =>
                        chip(
                          s.name || t('Team member'),
                          stewardByGroup.get(g.id) === s.user_id,
                          () => run(g.id, () => assignSteward(g.id, s.user_id)),
                          s.user_id
                        )
                      )}
                    </View>
                  )}
                </View>
              </View>
            ))}
          </Card>
        </View>
      </ScrollView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center', padding: Spacing.four },
  content: { flexGrow: 1, padding: Spacing.four, paddingBottom: Spacing.five },
  column: { width: '100%', maxWidth: MaxContentWidth, alignSelf: 'center', gap: Spacing.three },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  person: { gap: Spacing.one, paddingVertical: Spacing.two },
  form: { gap: Spacing.three },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.one },
  chip: { paddingHorizontal: Spacing.three, paddingVertical: Spacing.one + 2, borderRadius: 999 },
});
