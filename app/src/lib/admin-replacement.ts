import { canManageRules, fetchAtlastAccess } from '@/lib/atlast-staff';
import { functionErrorMessage } from '@/lib/function-error';
import { fetchNames } from '@/lib/spending';
import { supabase } from '@/lib/supabase';

// Replacing a Group Admin by member vote
// (.scratch/atlast-mvp-spec/admin-replacement-and-alerts.sql, Edge Function
// `admin-replacement`). AtLast (the group's Steward or the owner) opens the
// vote at once; or a member starts a petition, and once a third of members
// have signed the vote opens by itself. The candidate takes over when more
// than half of all active members vote yes. Secret ballot: totals only.

export type ReplacementStatus = 'petition' | 'voting' | 'approved' | 'rejected' | 'cancelled' | 'expired';

export type Replacement = {
  id: string;
  candidate_id: string;
  previous_admin_id: string | null;
  reason: string;
  started_by: string;
  started_via: 'atlast' | 'members';
  status: ReplacementStatus;
  signatures_needed: number | null;
  petition_closes_at: string | null;
  approvals_needed: number | null;
  vote_closes_at: string | null;
  created_at: string;
  decided_at: string | null;
  decision_note: string | null;
};

export type ReplacementState = {
  currentAdmin: { id: string; name: string } | null;
  /** Active members other than the current Group Admin: who could be chosen. */
  candidates: { id: string; name: string }[];
  activeMembers: number;
  open: Replacement | null;
  past: Replacement[];
  tallies: Map<string, { signatures: number; yes: number; no: number }>;
  names: Map<string, string>;
  mySignatures: Set<string>;
  myVotes: Map<string, 'approve' | 'decline'>;
  /** I am an active member of this group (can sign, vote, start a petition). */
  isMember: boolean;
  isGroupAdmin: boolean;
  /** I can act for AtLast here: owner or this group's Steward, and not one of its officers. */
  canActForAtlast: boolean;
};

export const REPLACEMENT_STATUS_LABEL: Record<ReplacementStatus, string> = {
  petition: 'Collecting signatures',
  voting: 'Voting',
  approved: 'New Group Admin',
  rejected: 'Not chosen',
  cancelled: 'Stopped',
  expired: 'Ran out of time',
};

export const REPLACEMENT_STATUS_TONE: Record<ReplacementStatus, 'neutral' | 'good' | 'warn' | 'bad'> = {
  petition: 'warn',
  voting: 'warn',
  approved: 'good',
  rejected: 'bad',
  cancelled: 'neutral',
  expired: 'neutral',
};

/** Still open, and not past its closing time (the server closes those hourly). */
export function isLive(r: Replacement) {
  const now = Date.now();
  if (r.status === 'petition') return !r.petition_closes_at || new Date(r.petition_closes_at).getTime() > now;
  if (r.status === 'voting') return !r.vote_closes_at || new Date(r.vote_closes_at).getTime() > now;
  return false;
}

export async function loadReplacements(groupId: string, me: string): Promise<ReplacementState> {
  const [membersRes, rowsRes, access] = await Promise.all([
    supabase.from('memberships').select('user_id, role').eq('group_id', groupId).eq('status', 'active'),
    supabase
      .from('group_admin_replacements')
      .select('*')
      .eq('group_id', groupId)
      .order('created_at', { ascending: false })
      .limit(10),
    fetchAtlastAccess(me),
  ]);
  const members = membersRes.data ?? [];
  const rows = (rowsRes.data ?? []) as Replacement[];
  const ids = rows.map((r) => r.id);

  const [talliesRes, sigRes, voteRes] = await Promise.all([
    ids.length
      ? supabase.from('group_admin_replacement_tallies').select('*').in('replacement_id', ids)
      : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    ids.length
      ? supabase.from('group_admin_replacement_signatures').select('replacement_id').in('replacement_id', ids).eq('member_id', me)
      : Promise.resolve({ data: [] as { replacement_id: string }[] }),
    ids.length
      ? supabase.from('group_admin_replacement_votes').select('replacement_id, choice').in('replacement_id', ids).eq('member_id', me)
      : Promise.resolve({ data: [] as { replacement_id: string; choice: string }[] }),
  ]);

  const names = await fetchNames([
    ...members.map((m) => m.user_id),
    ...rows.flatMap((r) => [r.candidate_id, r.previous_admin_id ?? '']),
  ]);
  const admin = members.find((m) => m.role === 'group_admin');
  const mine = members.find((m) => m.user_id === me);
  const officer = mine?.role === 'group_admin' || mine?.role === 'treasurer';
  const open = rows.find((r) => r.status === 'petition' || r.status === 'voting') ?? null;

  return {
    currentAdmin: admin ? { id: admin.user_id, name: names.get(admin.user_id) ?? '' } : null,
    candidates: members
      .filter((m) => m.role !== 'group_admin')
      .map((m) => ({ id: m.user_id, name: names.get(m.user_id) ?? '' }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    activeMembers: members.length,
    open,
    past: rows.filter((r) => r !== open),
    tallies: new Map(
      (talliesRes.data ?? []).map((t) => [
        String(t.replacement_id),
        { signatures: Number(t.signature_count ?? 0), yes: Number(t.approve_count ?? 0), no: Number(t.decline_count ?? 0) },
      ])
    ),
    names,
    mySignatures: new Set((sigRes.data ?? []).map((s) => s.replacement_id)),
    myVotes: new Map((voteRes.data ?? []).map((v) => [v.replacement_id, v.choice as 'approve' | 'decline'])),
    isMember: !!mine,
    isGroupAdmin: mine?.role === 'group_admin',
    canActForAtlast: canManageRules(access, groupId) && !officer,
  };
}

export async function replacementAction(body: Record<string, unknown>): Promise<{ error: string | null }> {
  const { data, error } = await supabase.functions.invoke('admin-replacement', { body });
  const message = (data as { error?: string } | null)?.error ?? (error ? await functionErrorMessage(error) : null);
  return { error: message };
}

/** For the Home banner: an open petition I haven't signed, or an open vote I haven't voted in. */
export async function replacementWaitingOnMe(groupId: string, me: string): Promise<'sign' | 'vote' | null> {
  const { data } = await supabase
    .from('group_admin_replacements')
    .select('id, status, petition_closes_at, vote_closes_at')
    .eq('group_id', groupId)
    .in('status', ['petition', 'voting'])
    .maybeSingle();
  if (!data || !isLive(data as Replacement)) return null;
  if (data.status === 'petition') {
    const { data: signed } = await supabase
      .from('group_admin_replacement_signatures')
      .select('replacement_id')
      .eq('replacement_id', data.id)
      .eq('member_id', me)
      .maybeSingle();
    return signed ? null : 'sign';
  }
  const { data: voted } = await supabase
    .from('group_admin_replacement_votes')
    .select('replacement_id')
    .eq('replacement_id', data.id)
    .eq('member_id', me)
    .maybeSingle();
  return voted ? null : 'vote';
}
