import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { BarList } from '@/components/charts/bar-list';
import { HealthGauge } from '@/components/charts/health-gauge';
import { AdminReplacementView } from '@/components/admin-replacement-view';
import { GroupRulesView } from '@/components/group-rules-view';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { Card, Divider, Pill } from '@/components/ui/screen';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useSession } from '@/lib/auth/session-context';
import { auditActionLabel } from '@/lib/audit-labels';
import { formatDateTime } from '@/lib/datetime';
import { canOversee, fetchAtlastAccess, groupNeedsFirstAdmin } from '@/lib/atlast-staff';
import { CATEGORY_LABELS, COMPLAINT_COLUMNS, STATUS_LABELS, STATUS_TONES, type Complaint } from '@/lib/complaints';
import { loadEcosystem, type GroupHealth } from '@/lib/ecosystem';
import { loadGroupAudit, type AuditRow } from '@/lib/group-rules';
import { useT } from '@/lib/i18n';
import { fetchNames } from '@/lib/spending';
import { supabase } from '@/lib/supabase';

type Tab = 'overview' | 'complaints' | 'rules' | 'leadership' | 'members' | 'audit';
type MemberRow = { user_id: string; role: string; status: string; name: string };

// One group in the AtLast console: its rules (same view members see, with
// the AtLast controls for the owner and the group's Steward), its members
// (with PIN reset codes), and its audit log, read-only.
export default function AtlastGroupScreen() {
  const t = useT();
  const theme = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { session } = useSession();
  const router = useRouter();
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [group, setGroup] = useState<{ name: string; currency: string } | null>(null);
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [tab, setTab] = useState<Tab>('overview');
  const [health, setHealth] = useState<GroupHealth | null>(null);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [names, setNames] = useState<Map<string, string>>(new Map());
  const [needsAdmin, setNeedsAdmin] = useState(false);
  const [complaints, setComplaints] = useState<Complaint[]>([]);

  const load = useCallback(async () => {
    if (!session || !id) return;
    const access = await fetchAtlastAccess(session.user.id);
    const ok = canOversee(access, id);
    setAllowed(ok);
    if (!ok) return;
    setNeedsAdmin(access.role === 'owner' && (await groupNeedsFirstAdmin(id)));
    const { data } = await supabase.from('groups').select('name, currency').eq('id', id).maybeSingle();
    setGroup(data ?? null);
    loadEcosystem([id]).then((h) => setHealth(h[0] ?? null));
    supabase
      .from('member_complaints')
      .select(COMPLAINT_COLUMNS)
      .eq('group_id', id)
      .order('created_at', { ascending: false })
      .then(({ data: cs }) => setComplaints((cs ?? []) as Complaint[]));
    const rows = await loadGroupAudit(id);
    setAudit(rows);
    const { data: ms } = await supabase
      .from('memberships')
      .select('user_id, role, status')
      .eq('group_id', id)
      .in('status', ['active', 'pending']);
    const nameMap = await fetchNames([...rows.map((r) => r.actor_id ?? ''), ...(ms ?? []).map((m) => m.user_id)]);
    setNames(nameMap);
    setMembers(
      (ms ?? [])
        .map((m) => ({ ...m, name: nameMap.get(m.user_id) ?? '' }))
        .sort((a, b) => a.name.localeCompare(b.name))
    );
  }, [session, id]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  if (allowed === false) {
    return (
      <ThemedView style={[styles.flex, styles.center]}>
        <ThemedText type="default" themeColor="textSecondary">
          {t('This group is not one you oversee.')}
        </ThemedText>
      </ThemedView>
    );
  }
  if (!group || !id) return <ThemedView style={styles.flex} />;

  return (
    <ThemedView style={styles.flex}>
      <View style={[styles.tabs, styles.column]}>
        <ThemedText type="subtitle" style={styles.title}>
          {group.name}
        </ThemedText>
        <View style={[styles.tabRow, styles.wrap]}>
          {(['overview', 'complaints', 'rules', 'leadership', 'members', 'audit'] as const).map((k) => {
            const on = tab === k;
            return (
              <Pressable
                key={k}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                onPress={() => setTab(k)}
                style={[styles.chip, { backgroundColor: on ? theme.primary : theme.backgroundSelected }]}>
                <ThemedText type="small" style={{ color: on ? theme.onPrimary : theme.text }}>
                  {k === 'overview' ? t('Overview') : k === 'complaints' ? t('Complaints') : k === 'rules' ? t('Group Rules') : k === 'leadership' ? t('Leadership') : k === 'members' ? t('Members') : t('Audit Log')}
                </ThemedText>
              </Pressable>
            );
          })}
        </View>
      </View>
      {tab === 'overview' ? (
        <ScrollView contentContainerStyle={styles.content}>
          <View style={styles.column}>
            {needsAdmin ? (
              <Card style={styles.needsAdmin}>
                <Pill label={t('Act now')} tone="bad" />
                <ThemedText type="default">{t('This group has no Group Admin yet.')}</ThemedText>
                <Button
                  title={t('Name the Group Admin')}
                  onPress={() => router.push({ pathname: '/(app)/atlast/new-group', params: { group: id, name: group.name } })}
                />
              </Card>
            ) : null}
            {!health ? null : (
              <>
                <Card style={styles.gap}>
                  <HealthGauge
                    score={health.overview.health.score}
                    tone={health.band.tone}
                    bandLabel={t(health.band.label)}
                    caption={t('out of 100')}
                  />
                  <Divider />
                  <ThemedText type="smallBold">{t('What makes up the score')}</ThemedText>
                  <BarList
                    max={100}
                    items={health.overview.health.parts.map((p) => ({
                      key: p.key,
                      label: p.detail ? `${t(p.label)} (${p.detail})` : t(p.label),
                      value: p.value,
                      display: `${p.value}%`,
                    }))}
                  />
                </Card>
                <Card style={styles.gap}>
                  <ThemedText type="smallBold">{t('Warning signs')}</ThemedText>
                  {health.flags.length === 0 ? (
                    <ThemedText type="small" themeColor="textSecondary">
                      {t('Nothing to follow up right now.')}
                    </ThemedText>
                  ) : (
                    health.flags.map((f) => (
                      <View key={f.key} style={styles.flagRow}>
                        <Pill label={f.tone === 'bad' ? t('Act now') : t('Check')} tone={f.tone} />
                        <ThemedText type="small" style={styles.flex}>
                          {t(f.text, f.vars)}
                        </ThemedText>
                      </View>
                    ))
                  )}
                </Card>
                <Card style={styles.gap}>
                  {[
                    [t('Members'), String(health.overview.members)],
                    [t('Total Savings'), `${health.currency} ${Math.round(health.overview.savings).toLocaleString()}`],
                    [t('Money held'), `${health.currency} ${Math.round(health.overview.cash).toLocaleString()}`],
                    [t('Active loans'), String(health.overview.activeLoans)],
                    [t('Still owed on loans'), `${health.currency} ${Math.round(health.overview.activeLoansOwed).toLocaleString()}`],
                    [
                      t('Last cash count'),
                      health.lastCashCount ? formatDateTime(health.lastCashCount.at) : t('Never'),
                    ],
                  ].map(([label, value], i) => (
                    <View key={label}>
                      {i > 0 ? <Divider /> : null}
                      <View style={styles.flagRow}>
                        <ThemedText type="small" themeColor="textSecondary" style={styles.flex}>
                          {label}
                        </ThemedText>
                        <ThemedText type="smallBold">{value}</ThemedText>
                      </View>
                    </View>
                  ))}
                </Card>
              </>
            )}
          </View>
        </ScrollView>
      ) : tab === 'rules' ? (
        <GroupRulesView groupId={id} currency={group.currency} />
      ) : tab === 'leadership' ? (
        <AdminReplacementView groupId={id} />
      ) : tab === 'complaints' ? (
        <ScrollView contentContainerStyle={styles.content}>
          <View style={styles.column}>
            <ThemedText type="small" themeColor="textSecondary">
              {t('Complaints sent to AtLast come first. The group Steward, or the owner, gives the final answer.')}
            </ThemedText>
            {complaints.length === 0 ? (
              <ThemedText type="default" themeColor="textSecondary">
                {t('No complaints in this group.')}
              </ThemedText>
            ) : (
              <Card>
                {[...complaints]
                  .sort((a, b) => Number(b.status === 'escalated') - Number(a.status === 'escalated'))
                  .map((c, i) => (
                    <View key={c.id}>
                      {i > 0 ? <Divider /> : null}
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => router.push({ pathname: '/(app)/complaints/[id]', params: { id: c.id } })}
                        style={styles.complaintRow}>
                        <View style={styles.flex}>
                          <ThemedText type="smallBold" numberOfLines={2}>
                            {c.subject}
                          </ThemedText>
                          <ThemedText type="small" themeColor="textSecondary">
                            {names.get(c.member_id) || t('Member')} • {t(CATEGORY_LABELS[c.category])} • {formatDateTime(c.created_at)}
                          </ThemedText>
                        </View>
                        <Pill label={t(STATUS_LABELS[c.status])} tone={c.status === 'escalated' ? 'bad' : STATUS_TONES[c.status]} />
                      </Pressable>
                    </View>
                  ))}
              </Card>
            )}
          </View>
        </ScrollView>
      ) : tab === 'members' ? (
        <ScrollView contentContainerStyle={styles.content}>
          <View style={styles.column}>
            <ThemedText type="small" themeColor="textSecondary">
              {t('Give a PIN reset code when a member cannot get one from their Group Admin or Treasurer. The member and the group officers are told.')}
            </ThemedText>
            <Card>
              {members.map((m, i) => (
                <View key={m.user_id}>
                  {i > 0 ? <Divider /> : null}
                  <View style={styles.memberRow}>
                    <View style={styles.flex}>
                      <ThemedText type="smallBold">{m.name || t('Member')}</ThemedText>
                      <ThemedText type="small" themeColor="textSecondary">
                        {m.role === 'group_admin' ? t('Group Admin') : m.role === 'treasurer' ? t('Treasurer') : t('Member')}
                        {m.status === 'pending' ? ` · ${t('Applying')}` : ''}
                      </ThemedText>
                    </View>
                    {m.user_id !== session?.user.id ? (
                      <Button
                        title={t('Reset code')}
                        variant="secondary"
                        onPress={() =>
                          router.push({
                            pathname: '/(app)/access-code',
                            params: { member: m.user_id, name: m.name, group: id, groupName: group.name },
                          })
                        }
                      />
                    ) : null}
                  </View>
                </View>
              ))}
            </Card>
          </View>
        </ScrollView>
      ) : (
        <ScrollView contentContainerStyle={styles.content}>
          <View style={styles.column}>
            <Card>
              {audit.length === 0 ? (
                <ThemedText type="small" themeColor="textSecondary">
                  {t('No entries yet.')}
                </ThemedText>
              ) : (
                audit.map((a, i) => (
                  <View key={a.id}>
                    {i > 0 ? <Divider /> : null}
                    <View style={styles.auditRow}>
                      <ThemedText type="smallBold">{t(auditActionLabel(a.action))}</ThemedText>
                      <ThemedText type="small" themeColor="textSecondary">
                        {a.actor_id ? names.get(a.actor_id) || t('Member') : t('System')} · {formatDateTime(a.created_at)}
                      </ThemedText>
                      {a.reason ? <ThemedText type="small">“{a.reason}”</ThemedText> : null}
                    </View>
                  </View>
                ))
              )}
            </Card>
          </View>
        </ScrollView>
      )}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  complaintRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, paddingVertical: Spacing.two },
  needsAdmin: { gap: Spacing.two, alignItems: 'flex-start' },
  flex: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center', padding: Spacing.four },
  column: { width: '100%', maxWidth: MaxContentWidth, alignSelf: 'center', gap: Spacing.three },
  content: { flexGrow: 1, padding: Spacing.four, paddingBottom: Spacing.five },
  tabs: { paddingHorizontal: Spacing.four, paddingTop: Spacing.three },
  title: { fontSize: 20, lineHeight: 26 },
  tabRow: { flexDirection: 'row', gap: Spacing.two },
  wrap: { flexWrap: 'wrap' },
  chip: { paddingHorizontal: Spacing.three, paddingVertical: Spacing.one + 2, borderRadius: 999 },
  auditRow: { gap: 2, paddingVertical: Spacing.two },
  gap: { gap: Spacing.two },
  flagRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, paddingVertical: Spacing.one },
  memberRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, paddingVertical: Spacing.two },
});
