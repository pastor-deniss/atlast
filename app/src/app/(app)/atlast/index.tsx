import { useFocusEffect, useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Card, Chevron, icon, IconBadge, MenuRow, Pill } from '@/components/ui/screen';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useSession } from '@/lib/auth/session-context';
import { ATLAST_ROLE_LABEL, canOversee, fetchAtlastAccess, loadTeam, type AtlastAccess } from '@/lib/atlast-staff';
import { byAttention, loadEcosystem, needsAttention, type GroupHealth } from '@/lib/ecosystem';
import { loadConsoleGroups, type ConsoleGroup } from '@/lib/group-rules';
import { useT } from '@/lib/i18n';

// AtLast console, for the AtLast team, with no membership needed: the owner
// and Support see every group, a Steward the groups assigned to them. An
// overview of all of them: totals, then each group with its health score and
// warning signs (most worrying first), lock status, Steward, and any rule
// change waiting on AtLast.
export default function AtlastConsoleScreen() {
  const t = useT();
  const theme = useTheme();
  const router = useRouter();
  const { session } = useSession();
  const [access, setAccess] = useState<AtlastAccess | null>(null);
  const [groups, setGroups] = useState<ConsoleGroup[]>([]);
  const [stewardName, setStewardName] = useState<Map<string, string>>(new Map());
  const [health, setHealth] = useState<Map<string, GroupHealth>>(new Map());

  const load = useCallback(async () => {
    if (!session) return;
    const a = await fetchAtlastAccess(session.user.id);
    setAccess(a);
    if (!a.role) return;
    const all = await loadConsoleGroups();
    const mine = all.filter((g) => canOversee(a, g.id));
    setGroups(mine);
    const h = await loadEcosystem(mine.map((g) => g.id));
    setHealth(new Map(h.map((x) => [x.id, x])));
    if (a.role === 'owner') {
      const { staff, stewardByGroup } = await loadTeam();
      const nameOf = new Map(staff.map((s) => [s.user_id, s.name]));
      setStewardName(new Map([...stewardByGroup].map(([gid, sid]) => [gid, nameOf.get(sid) ?? ''])));
    }
  }, [session]);
  const allowed = access === null ? null : access.role !== null;

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  if (allowed === null) return <ThemedView style={styles.flex} />;
  if (!allowed) {
    return (
      <ThemedView style={[styles.flex, styles.center]}>
        <ThemedText type="default" themeColor="textSecondary">
          {t('This area is for the AtLast admin only.')}
        </ThemedText>
      </ThemedView>
    );
  }

  const sorted = [...groups].sort((a, b) => {
    const ha = health.get(a.id);
    const hb = health.get(b.id);
    return ha && hb ? byAttention(ha, hb) : 0;
  });
  const healths = [...health.values()];
  const attention = healths.filter(needsAttention).length;
  const totalMembers = groups.reduce((n, g) => n + g.members, 0);
  const currencies = [...new Set(healths.map((h) => h.currency))];
  const totalSavings =
    currencies.length === 1
      ? `${currencies[0]} ${Math.round(healths.reduce((n, h) => n + h.overview.savings, 0)).toLocaleString()}`
      : null;

  const waiting = (g: ConsoleGroup) =>
    g.open && (g.open.status === 'proposed' || (g.open.needed !== null && g.open.yes >= g.open.needed));

  return (
    <ThemedView style={styles.flex}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.column}>
          <Pill label={t(ATLAST_ROLE_LABEL[access!.role!])} tone="good" />
          <ThemedText type="small" themeColor="textSecondary">
            {access!.role === 'owner'
              ? t('You oversee every group here without being a member. Open a group to enter and lock its rules, run votes on changes and read its audit log.')
              : access!.role === 'steward'
                ? t('These are the groups you look after. Open one to lock its rules, run votes on changes, read its records and give access codes.')
                : t('You can read every group and give access codes. Rule changes are for the Steward of each group.')}
          </ThemedText>
          {access!.role === 'owner' ? (
            <Card>
              <MenuRow
                iconName={icon('person.3', 'groups')}
                title={t('AtLast Team')}
                subtitle={t('Add Stewards and Support, and choose who looks after each group')}
                onPress={() => router.push('/(app)/atlast/team')}
              />
              <MenuRow
                iconName={icon('plus.circle', 'add_circle')}
                title={t('New group')}
                subtitle={t('Create a group and name its first Group Admin')}
                onPress={() => router.push('/(app)/atlast/new-group')}
              />
            </Card>
          ) : null}
          {groups.length > 0 ? (
            <View style={styles.tiles}>
              <Tile iconName={['person.3', 'groups']} value={String(groups.length)} label={t('Groups')} />
              <Tile iconName={['person.2', 'group']} value={String(totalMembers)} label={t('Members')} />
              <Tile
                iconName={['exclamationmark.triangle', 'warning']}
                value={health.size ? String(attention) : '…'}
                label={t('Need attention')}
              />
              {totalSavings ? <Tile iconName={['banknote', 'payments']} value={totalSavings} label={t('Total Savings')} /> : null}
            </View>
          ) : null}
          {groups.length === 0 ? (
            <ThemedText type="default" themeColor="textSecondary">
              {t('No groups assigned to you yet.')}
            </ThemedText>
          ) : null}
          {sorted.map((g) => (
            <Pressable
              key={g.id}
              accessibilityRole="button"
              onPress={() => router.push({ pathname: '/(app)/atlast/group/[id]', params: { id: g.id } })}
              style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}>
              <Card>
                <View style={styles.row}>
                  <SymbolView
                    name={g.lockedAt ? icon('lock.fill', 'lock') : icon('lock.open', 'lock_open')}
                    size={20}
                    tintColor={theme.primary}
                  />
                  <View style={styles.flex}>
                    <ThemedText type="smallBold">{g.name}</ThemedText>
                    <ThemedText type="small" themeColor="textSecondary">
                      {g.members === 1 ? t('1 member') : t('{count} members', { count: g.members })} · {g.lockedAt ? t('Rules locked') : t('Rules not locked')}
                    </ThemedText>
                    {access!.role === 'owner' ? (
                      <ThemedText type="small" themeColor="textSecondary">
                        {stewardName.get(g.id) ? t('Steward: {name}', { name: stewardName.get(g.id)! }) : t('No Steward yet')}
                      </ThemedText>
                    ) : null}
                  </View>
                  {health.get(g.id) ? (
                    <View style={styles.score}>
                      <ThemedText type="subtitle" style={styles.scoreValue}>
                        {health.get(g.id)!.overview.health.score}
                      </ThemedText>
                      <Pill label={t(health.get(g.id)!.band.label)} tone={health.get(g.id)!.band.tone} />
                    </View>
                  ) : null}
                  <Chevron />
                </View>
                {health.get(g.id)?.flags.length ? (
                  <View style={styles.flags}>
                    {health.get(g.id)!.flags.map((f) => (
                      <Pill key={f.key} label={t(f.text, f.vars)} tone={f.tone} />
                    ))}
                  </View>
                ) : null}
                {g.open ? (
                  <View style={styles.row}>
                    <Pill
                      label={
                        g.open.status === 'proposed'
                          ? t('Change proposed — open the vote')
                          : waiting(g)
                            ? t('A third voted yes — your decision')
                            : t('Vote in progress: {yes}/{needed} yes', { yes: g.open.yes, needed: g.open.needed ?? 0 })
                      }
                      tone={waiting(g) ? 'warn' : 'neutral'}
                    />
                  </View>
                ) : null}
              </Card>
            </Pressable>
          ))}
        </View>
      </ScrollView>
    </ThemedView>
  );
}

function Tile({ iconName, value, label }: { iconName: [string, string]; value: string; label: string }) {
  const theme = useTheme();
  return (
    <View style={[styles.tile, { backgroundColor: theme.backgroundSelected }]}>
      <IconBadge name={icon(iconName[0], iconName[1])} size={32} />
      <ThemedText type="smallBold" style={styles.tileValue}>
        {value}
      </ThemedText>
      <ThemedText type="small" themeColor="textSecondary" style={styles.tileLabel}>
        {label}
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  tile: { flexGrow: 1, flexBasis: 140, alignItems: 'center', gap: Spacing.one, padding: Spacing.three, borderRadius: 14 },
  tileValue: { fontSize: 18 },
  tileLabel: { textAlign: 'center' },
  score: { alignItems: 'flex-end', gap: Spacing.half },
  scoreValue: { fontSize: 22, lineHeight: 26 },
  flags: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.one, marginTop: Spacing.two },
  flex: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center', padding: Spacing.four },
  content: { flexGrow: 1, padding: Spacing.four, paddingBottom: Spacing.five },
  column: { width: '100%', maxWidth: MaxContentWidth, alignSelf: 'center', gap: Spacing.three },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
});
