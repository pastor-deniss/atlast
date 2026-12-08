import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { Card, Divider, Pill, ProgressBar } from '@/components/ui/screen';
import { TextField } from '@/components/ui/text-field';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useSession } from '@/lib/auth/session-context';
import {
  isLive,
  loadReplacements,
  REPLACEMENT_STATUS_LABEL,
  REPLACEMENT_STATUS_TONE,
  replacementAction,
  type Replacement,
  type ReplacementState,
} from '@/lib/admin-replacement';
import { formatDateTime } from '@/lib/datetime';
import { useT } from '@/lib/i18n';

// Who leads the group, and replacing the Group Admin by member vote. Used by
// members (More → Group leadership) and by the AtLast Console (Leadership tab).
export function AdminReplacementView({ groupId }: { groupId: string }) {
  const t = useT();
  const theme = useTheme();
  const { session } = useSession();
  const me = session?.user.id ?? '';

  const [state, setState] = useState<ReplacementState | null>(null);
  const [candidate, setCandidate] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!me) return;
    setState(await loadReplacements(groupId, me));
  }, [groupId, me]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  if (!state) return <ThemedView style={styles.flex} />;

  const name = (id: string | null) => (id ? state.names.get(id) || t('Member') : '');
  const signaturesNeeded = Math.max(1, Math.ceil(state.activeMembers / 3));
  const votesNeeded = Math.floor(state.activeMembers / 2) + 1;
  const open = state.open && isLive(state.open) ? state.open : null;
  const canPetition = state.isMember && !state.isGroupAdmin;
  const canStart = !open && (canPetition || state.canActForAtlast) && state.candidates.length > 0;

  async function run(key: string, body: Record<string, unknown>, done: string) {
    setError(null);
    setNotice(null);
    setBusy(key);
    const { error: message } = await replacementAction(body);
    setBusy(null);
    if (message) {
      setError(message);
      return false;
    }
    setNotice(done);
    await load();
    return true;
  }

  async function start(via: 'members' | 'atlast') {
    if (!candidate) {
      setError('Choose the new Group Admin.');
      return;
    }
    const ok = await run(
      via,
      { action: 'start', group_id: groupId, candidate_id: candidate, reason, via },
      via === 'atlast' ? 'The vote is open to all members.' : 'Petition started. Your signature is counted.'
    );
    if (ok) {
      setCandidate(null);
      setReason('');
    }
  }

  return (
    <ThemedView style={styles.flex}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.column}>
          {/* Who leads now, and how a change works */}
          <Card>
            <ThemedText type="small" themeColor="textSecondary">
              {t('Group Admin')}
            </ThemedText>
            <ThemedText type="subtitle">{state.currentAdmin ? state.currentAdmin.name : t('No Group Admin')}</ThemedText>
            <Divider />
            <ThemedText type="small" themeColor="textSecondary">
              {t(
                'Members can change their Group Admin. A member starts a petition; once {signatures} of {members} members have signed (a third), a 7-day vote opens. AtLast can also open the vote directly. The new Group Admin takes over when {votes} members (more than half) vote yes. The old Group Admin stays on as an ordinary member.',
                { signatures: signaturesNeeded, members: state.activeMembers, votes: votesNeeded }
              )}
            </ThemedText>
          </Card>

          {open ? (
            <RequestCard
              r={open}
              name={name}
              tally={state.tallies.get(open.id)}
              signed={state.mySignatures.has(open.id)}
              myVote={state.myVotes.get(open.id)}
            >
              {state.isMember && open.status === 'petition' && !state.mySignatures.has(open.id) ? (
                <Button
                  title={t('Sign the petition')}
                  loading={busy === 'sign'}
                  onPress={() => run('sign', { action: 'sign', replacement_id: open.id }, 'Thank you. Your signature is counted.')}
                />
              ) : null}
              {state.isMember && open.status === 'voting' && !state.myVotes.has(open.id) ? (
                <View style={styles.buttons}>
                  <Button
                    title={t('Vote no')}
                    variant="danger"
                    loading={busy === 'no'}
                    onPress={() => run('no', { action: 'vote', replacement_id: open.id, choice: 'decline' }, 'Your vote has been recorded.')}
                  />
                  <Button
                    title={t('Vote yes')}
                    loading={busy === 'yes'}
                    onPress={() => run('yes', { action: 'vote', replacement_id: open.id, choice: 'approve' }, 'Your vote has been recorded.')}
                  />
                </View>
              ) : null}
              {open.status === 'petition' && open.started_by === me && !state.canActForAtlast ? (
                <Button
                  title={t('Withdraw petition')}
                  variant="secondary"
                  loading={busy === 'cancel'}
                  onPress={() => run('cancel', { action: 'cancel', replacement_id: open.id }, 'Petition withdrawn.')}
                />
              ) : null}
              {state.canActForAtlast ? (
                <>
                  <TextField label={t('Note (required to stop it)')} value={note} onChangeText={setNote} />
                  <Button
                    title={t('Stop this request')}
                    variant="danger"
                    loading={busy === 'cancel'}
                    onPress={async () => {
                      const ok = await run('cancel', { action: 'cancel', replacement_id: open.id, note }, 'Request stopped. Members have been told.');
                      if (ok) setNote('');
                    }}
                  />
                </>
              ) : null}
            </RequestCard>
          ) : null}

          {canStart ? (
            <Card>
              <ThemedText type="smallBold">
                {state.canActForAtlast ? t('AtLast: open a vote for a new Group Admin') : t('Start a petition for a new Group Admin')}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {t('Who should be the new Group Admin?')}
              </ThemedText>
              <View style={styles.chips}>
                {state.candidates.map((c) => {
                  const on = candidate === c.id;
                  return (
                    <Pressable
                      key={c.id}
                      accessibilityRole="button"
                      accessibilityState={{ selected: on }}
                      onPress={() => setCandidate(c.id)}
                      style={[styles.chip, { backgroundColor: on ? theme.primary : theme.backgroundSelected }]}>
                      <ThemedText type="small" style={{ color: on ? theme.onPrimary : theme.text }}>
                        {c.id === me ? t('{name} (you)', { name: c.name }) : c.name}
                      </ThemedText>
                    </Pressable>
                  );
                })}
              </View>
              <TextField label={t('Reason')} value={reason} onChangeText={setReason} multiline />
              <Button
                title={state.canActForAtlast ? t('Open the member vote (7 days)') : t('Start petition')}
                loading={busy === 'members' || busy === 'atlast'}
                onPress={() => start(state.canActForAtlast ? 'atlast' : 'members')}
              />
            </Card>
          ) : null}

          {error ? (
            <ThemedText type="small" themeColor="danger">
              {t(error)}
            </ThemedText>
          ) : null}
          {notice ? (
            <ThemedText type="small" themeColor="primary">
              {t(notice)}
            </ThemedText>
          ) : null}

          {state.past.length > 0 || (state.open && !open) ? (
            <>
              <ThemedText type="smallBold">{t('Earlier requests')}</ThemedText>
              {[...(state.open && !open ? [state.open] : []), ...state.past].map((r) => (
                <RequestCard key={r.id} r={r} name={name} tally={state.tallies.get(r.id)} signed={state.mySignatures.has(r.id)} myVote={state.myVotes.get(r.id)} />
              ))}
            </>
          ) : null}
        </View>
      </ScrollView>
    </ThemedView>
  );
}

function RequestCard({
  r,
  name,
  tally,
  signed,
  myVote,
  children,
}: {
  r: Replacement;
  name: (id: string | null) => string;
  tally?: { signatures: number; yes: number; no: number };
  signed: boolean;
  myVote?: 'approve' | 'decline';
  children?: React.ReactNode;
}) {
  const t = useT();
  // A request past its closing time shows as such until the server's hourly job closes it.
  const status = isLive(r) || !['petition', 'voting'].includes(r.status) ? r.status : 'expired';
  const yes = tally?.yes ?? 0;
  const sigs = tally?.signatures ?? 0;

  return (
    <Card>
      <View style={styles.head}>
        <ThemedText type="smallBold" style={styles.flex}>
          {t('New Group Admin: {name}', { name: name(r.candidate_id) })}
        </ThemedText>
        <Pill label={t(REPLACEMENT_STATUS_LABEL[status])} tone={REPLACEMENT_STATUS_TONE[status]} />
      </View>
      {r.previous_admin_id ? (
        <ThemedText type="small" themeColor="textSecondary">
          {t('Replacing {name}', { name: name(r.previous_admin_id) })}
        </ThemedText>
      ) : null}
      <ThemedText type="small">“{r.reason}”</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        {r.started_via === 'atlast'
          ? t('Opened by AtLast on {date}', { date: formatDateTime(r.created_at) })
          : t('Petition started by a member on {date}', { date: formatDateTime(r.created_at) })}
      </ThemedText>

      {r.started_via === 'members' && r.signatures_needed ? (
        <>
          <View style={styles.row}>
            <ThemedText type="small" themeColor="textSecondary" style={styles.flex}>
              {t('Signatures (a third of members needed)')}
            </ThemedText>
            <ThemedText type="smallBold">
              {sigs}/{r.signatures_needed}
            </ThemedText>
          </View>
          <ProgressBar value={Math.min(1, sigs / r.signatures_needed)} />
          {status === 'petition' && r.petition_closes_at ? (
            <ThemedText type="small" themeColor="textSecondary">
              {t('Signatures close {date}', { date: formatDateTime(r.petition_closes_at) })}
            </ThemedText>
          ) : null}
          {signed ? (
            <ThemedText type="small" themeColor="primary">
              {t('✓ You signed')}
            </ThemedText>
          ) : null}
        </>
      ) : null}

      {r.approvals_needed ? (
        <>
          <View style={styles.row}>
            <ThemedText type="small" themeColor="textSecondary" style={styles.flex}>
              {t('Yes votes (more than half of members needed)')}
            </ThemedText>
            <ThemedText type="smallBold">
              {yes}/{r.approvals_needed}
            </ThemedText>
          </View>
          <ProgressBar value={Math.min(1, yes / r.approvals_needed)} />
          <ThemedText type="small" themeColor="textSecondary">
            {t('{yes} yes · {no} no — secret ballot, only totals are shown.', { yes, no: tally?.no ?? 0 })}
          </ThemedText>
          {status === 'voting' && r.vote_closes_at ? (
            <ThemedText type="small" themeColor="textSecondary">
              {t('Vote closes {date}', { date: formatDateTime(r.vote_closes_at) })}
            </ThemedText>
          ) : null}
        </>
      ) : null}

      {myVote ? (
        <ThemedText type="small" themeColor="primary">
          {myVote === 'approve' ? t('✓ You voted yes') : t('✓ You voted no')}
        </ThemedText>
      ) : null}
      {r.decided_at && status !== 'petition' && status !== 'voting' ? (
        <ThemedText type="small" themeColor="textSecondary">
          {t('Closed on {date}', { date: formatDateTime(r.decided_at) })}
          {r.decision_note ? `: ${r.decision_note}` : ''}
        </ThemedText>
      ) : null}
      {children}
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { flexGrow: 1, padding: Spacing.four, paddingBottom: Spacing.five },
  column: { width: '100%', maxWidth: MaxContentWidth, alignSelf: 'center', gap: Spacing.three },
  head: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, paddingVertical: Spacing.one },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  chip: { paddingHorizontal: Spacing.three, paddingVertical: Spacing.one + 2, borderRadius: 999 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two, justifyContent: 'flex-end' },
});
