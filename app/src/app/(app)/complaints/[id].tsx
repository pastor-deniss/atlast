import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { Card, Divider, icon, MenuRow, Pill } from '@/components/ui/screen';
import { TextField } from '@/components/ui/text-field';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { formatDateTime } from '@/lib/datetime';
import { useSession } from '@/lib/auth/session-context';
import { canManageRules, fetchAtlastAccess } from '@/lib/atlast-staff';
import {
  CATEGORY_LABELS,
  COMPLAINT_COLUMNS,
  decideComplaint,
  escalateComplaint,
  escalationState,
  STATUS_LABELS,
  STATUS_TONES,
  type Complaint,
  type ComplaintStatus,
} from '@/lib/complaints';
import { functionErrorMessage } from '@/lib/function-error';
import { useT } from '@/lib/i18n';
import { useMembership } from '@/lib/membership-context';
import { supabase } from '@/lib/supabase';

type LinkedTx = { id: string; type: string; amount: number; created_at: string; reference: string | null; txn_number: string };

const TX_LABELS: Record<string, string> = {
  contribution: 'Contribution',
  loan_disbursement: 'Loan received',
  repayment: 'Loan repayment',
  reversal: 'Reversal',
  jamii_contribution: 'Jamii contribution',
  jamii_payout: 'Jamii help received',
  group_expense: 'Group expense',
};

export default function ComplaintDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const t = useT();
  const { session } = useSession();
  const { group, membership } = useMembership();

  const [complaint, setComplaint] = useState<Complaint | null>(null);
  const [memberName, setMemberName] = useState('');
  const [responderName, setResponderName] = useState('');
  const [tx, setTx] = useState<LinkedTx | null>(null);
  const [response, setResponse] = useState('');
  const [busy, setBusy] = useState<ComplaintStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [atlastName, setAtlastName] = useState('');
  const [currency, setCurrency] = useState('');
  const [canDecideAsAtlast, setCanDecideAsAtlast] = useState(false);
  const [reason, setReason] = useState('');
  const [decision, setDecision] = useState('');
  const [atlastBusy, setAtlastBusy] = useState<'escalate' | 'upheld' | 'not_upheld' | null>(null);
  const [atlastError, setAtlastError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    const { data } = await supabase.from('member_complaints').select(COMPLAINT_COLUMNS).eq('id', id).maybeSingle();
    const c = data as Complaint | null;
    setComplaint(c);
    if (!c) return;

    const ids = [c.member_id, c.responded_by, c.atlast_by].filter((v): v is string => !!v);
    const { data: profiles } = await supabase.from('profiles_public').select('id, first_name, last_name').in('id', ids);
    const nameById = new Map((profiles ?? []).map((p) => [p.id, `${p.first_name} ${p.last_name}`.trim()]));
    setMemberName(nameById.get(c.member_id) ?? '');
    setResponderName(c.responded_by ? (nameById.get(c.responded_by) ?? '') : '');
    setAtlastName(c.atlast_by ? (nameById.get(c.atlast_by) ?? '') : '');
    const { data: g } = await supabase.from('groups').select('currency').eq('id', c.group_id).maybeSingle();
    setCurrency(g?.currency ?? '');
    // AtLast's final answer: the group's Steward or the owner, never one of the group's own officers.
    if (session && c.status === 'escalated' && c.member_id !== session.user.id) {
      const access = await fetchAtlastAccess(session.user.id);
      const { data: mine } = await supabase
        .from('memberships')
        .select('role')
        .eq('group_id', c.group_id)
        .eq('user_id', session.user.id)
        .eq('status', 'active')
        .maybeSingle();
      setCanDecideAsAtlast(canManageRules(access, c.group_id) && !['group_admin', 'treasurer'].includes(mine?.role ?? ''));
    } else {
      setCanDecideAsAtlast(false);
    }

    if (c.transaction_id) {
      const { data: txRow } = await supabase
        .from('transactions')
        .select('id, txn_number, type, amount, created_at, reference')
        .eq('id', c.transaction_id)
        .maybeSingle();
      setTx(txRow as LinkedTx | null);
    } else {
      setTx(null);
    }
  }, [id, session]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  if (!complaint) return null;

  const isAdmin =
    membership?.role === 'group_admin' && membership.status === 'active' && membership.group_id === complaint.group_id;
  const isMine = complaint.member_id === session?.user.id;
  const isClosed = complaint.status === 'resolved' || complaint.status === 'rejected';
  const withAtlast = complaint.status === 'escalated';
  const canRespond = isAdmin && !isMine && !isClosed && !withAtlast && complaint.category !== 'about_officer';
  const escalation = isMine ? escalationState(complaint, isAdmin) : null;

  async function escalate() {
    setAtlastError(null);
    if (!reason.trim()) return setAtlastError('Say why you are sending it to AtLast.');
    setAtlastBusy('escalate');
    const message = await escalateComplaint(complaint!.id, reason.trim());
    setAtlastBusy(null);
    if (message) return setAtlastError(message);
    setReason('');
    await load();
  }

  async function decide(upheld: boolean) {
    setAtlastError(null);
    if (!decision.trim()) return setAtlastError('Write your answer to the member.');
    setAtlastBusy(upheld ? 'upheld' : 'not_upheld');
    const message = await decideComplaint(complaint!.id, upheld, decision.trim());
    setAtlastBusy(null);
    if (message) return setAtlastError(message);
    setDecision('');
    await load();
  }

  async function respond(status: Exclude<ComplaintStatus, 'open'>) {
    setError(null);
    if (status !== 'in_review' && !response.trim()) {
      setError('Write a response to the member before closing the complaint.');
      return;
    }
    setBusy(status);
    const { data, error: fnError } = await supabase.functions.invoke('respond-to-complaint', {
      body: { complaint_id: complaint!.id, status, response: response.trim() },
    });
    setBusy(null);
    const message = (data as { error?: string } | null)?.error ?? (await functionErrorMessage(fnError));
    if (message) {
      setError(message);
      return;
    }
    setResponse('');
    await load();
  }

  return (
    <ThemedView style={styles.flex}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.column}>
          <Card>
            <Pill label={t(STATUS_LABELS[complaint.status])} tone={STATUS_TONES[complaint.status]} />
            <ThemedText type="subtitle" style={styles.subject}>
              {complaint.subject}
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              {isMine ? t('You') : memberName} • {t(CATEGORY_LABELS[complaint.category])} •{' '}
              {formatDateTime(complaint.created_at)}
            </ThemedText>
            <Divider />
            <ThemedText type="default">{complaint.details}</ThemedText>
          </Card>

          {tx ? (
            <Card>
              <ThemedText type="small" themeColor="textSecondary">
                {t('About this transaction')}
              </ThemedText>
              <View style={styles.txRow}>
                <View style={styles.flex}>
                  <ThemedText type="smallBold">{t(TX_LABELS[tx.type] ?? tx.type)}</ThemedText>
                  <ThemedText type="small" themeColor="textSecondary">
                    {formatDateTime(tx.created_at)}
                    {` • ${tx.txn_number}`}
                    {tx.reference ? ` • ${tx.reference}` : ''}
                  </ThemedText>
                </View>
                <ThemedText type="smallBold">
                  {currency || group?.currency} {Math.abs(Number(tx.amount)).toLocaleString()}
                </ThemedText>
              </View>
              {isAdmin ? (
                <>
                  <Divider />
                  <MenuRow
                    iconName={icon('checkmark.rectangle', 'fact_check')}
                    title={t('Check or correct this transaction')}
                    subtitle={t('Reconcile it, or reverse it if it is wrong')}
                    onPress={() =>
                      router.push({ pathname: '/(app)/admin/transaction/[id]', params: { id: tx.id } })
                    }
                  />
                </>
              ) : null}
            </Card>
          ) : null}

          {complaint.admin_response ? (
            <Card>
              <ThemedText type="small" themeColor="textSecondary">
                {t('Response from {name}', { name: responderName || t('Group Admin') })}
                {complaint.responded_at ? ` • ${formatDateTime(complaint.responded_at)}` : ''}
              </ThemedText>
              <ThemedText type="default">{complaint.admin_response}</ThemedText>
            </Card>
          ) : !isClosed && !canRespond && !withAtlast ? (
            <ThemedText type="small" themeColor="textSecondary" style={styles.center}>
              {complaint.status === 'in_review'
                ? t('A Group Admin is looking into this.')
                : t('Waiting for a Group Admin to respond.')}
            </ThemedText>
          ) : null}

          {complaint.escalated_at ? (
            <Card>
              <ThemedText type="small" themeColor="textSecondary">
                {t('Sent to the AtLast team')} • {formatDateTime(complaint.escalated_at)}
              </ThemedText>
              {complaint.escalation_reason ? <ThemedText type="default">{complaint.escalation_reason}</ThemedText> : null}
              {withAtlast && !canDecideAsAtlast ? (
                <ThemedText type="small" themeColor="textSecondary">
                  {t('The AtLast team will look into it and answer. Their answer is final.')}
                </ThemedText>
              ) : null}
            </Card>
          ) : null}

          {complaint.atlast_response ? (
            <Card>
              <Pill
                label={complaint.status === 'resolved' ? t('Upheld by AtLast') : t('Not upheld by AtLast')}
                tone={complaint.status === 'resolved' ? 'good' : 'bad'}
              />
              <ThemedText type="small" themeColor="textSecondary">
                {t('Answer from AtLast ({name})', { name: atlastName || t('AtLast team') })}
                {complaint.atlast_at ? ` • ${formatDateTime(complaint.atlast_at)}` : ''}
              </ThemedText>
              <ThemedText type="default">{complaint.atlast_response}</ThemedText>
            </Card>
          ) : null}

          {escalation?.can ? (
            <Card>
              <ThemedText type="smallBold" style={styles.heading}>
                {t('Send to the AtLast team')}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {escalation.why === 'disagree'
                  ? t('Not happy with the answer? The AtLast team can look at it again. You can do this once.')
                  : escalation.why === 'officer'
                    ? t('You are a Group Admin, so the AtLast team answers your complaint. You can do this once.')
                    : t('Your Group Admin has not answered in 7 days. The AtLast team can look at it. You can do this once.')}
              </ThemedText>
              <TextField
                placeholder={t('Why are you sending it to AtLast?')}
                value={reason}
                onChangeText={setReason}
                maxLength={2000}
                multiline
                style={styles.responseInput}
              />
              {atlastError ? (
                <ThemedText type="small" themeColor="danger">
                  {t(atlastError)}
                </ThemedText>
              ) : null}
              <Button title={t('Send to AtLast')} onPress={escalate} loading={atlastBusy === 'escalate'} disabled={atlastBusy !== null} />
            </Card>
          ) : escalation && !escalation.can && escalation.from ? (
            <ThemedText type="small" themeColor="textSecondary" style={styles.center}>
              {t('If your Group Admin has not answered by {date}, you can send this to the AtLast team.', {
                date: formatDateTime(escalation.from.toISOString()),
              })}
            </ThemedText>
          ) : null}

          {canDecideAsAtlast ? (
            <Card>
              <ThemedText type="smallBold" style={styles.heading}>
                {t('AtLast decision')}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {t('Read the complaint, the Group Admin answer and the records first. Your answer goes to the member and is final.')}
              </ThemedText>
              <TextField
                placeholder={t('What you found, and what happens now')}
                value={decision}
                onChangeText={setDecision}
                maxLength={2000}
                multiline
                style={styles.responseInput}
              />
              {atlastError ? (
                <ThemedText type="small" themeColor="danger">
                  {t(atlastError)}
                </ThemedText>
              ) : null}
              <Button title={t('Uphold')} onPress={() => decide(true)} loading={atlastBusy === 'upheld'} disabled={atlastBusy !== null} />
              <Button
                title={t('Not Upheld')}
                variant="danger"
                onPress={() => decide(false)}
                loading={atlastBusy === 'not_upheld'}
                disabled={atlastBusy !== null}
              />
            </Card>
          ) : null}

          {isAdmin && isMine && !isClosed && !withAtlast ? (
            <ThemedText type="small" themeColor="textSecondary" style={styles.center}>
              {t('Another Group Admin must respond to your own complaint.')}
            </ThemedText>
          ) : null}

          {canRespond ? (
            <Card>
              <ThemedText type="smallBold" style={styles.heading}>
                {t('Respond to the member')}
              </ThemedText>
              <TextField
                placeholder={t('What you found, and what was done about it')}
                value={response}
                onChangeText={setResponse}
                maxLength={2000}
                multiline
                style={styles.responseInput}
              />
              {error ? (
                <ThemedText type="small" themeColor="danger">
                  {t(error)}
                </ThemedText>
              ) : null}
              {complaint.status === 'open' ? (
                <Button
                  title={t('Mark as Being Reviewed')}
                  variant="secondary"
                  onPress={() => respond('in_review')}
                  loading={busy === 'in_review'}
                  disabled={busy !== null}
                />
              ) : null}
              <Button
                title={t('Resolve')}
                onPress={() => respond('resolved')}
                loading={busy === 'resolved'}
                disabled={busy !== null}
              />
              <Button
                title={t('Not Upheld')}
                variant="danger"
                onPress={() => respond('rejected')}
                loading={busy === 'rejected'}
                disabled={busy !== null}
              />
            </Card>
          ) : null}
        </View>
      </ScrollView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { flexGrow: 1, padding: Spacing.four, paddingBottom: Spacing.five },
  column: { width: '100%', maxWidth: MaxContentWidth, alignSelf: 'center', gap: Spacing.three },
  subject: { fontSize: 20, lineHeight: 26 },
  heading: { fontSize: 16 },
  txRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  center: { textAlign: 'center' },
  responseInput: { minHeight: 100, textAlignVertical: 'top' },
});
