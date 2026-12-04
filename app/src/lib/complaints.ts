import { functionErrorMessage } from '@/lib/function-error';
import { supabase } from '@/lib/supabase';

export type ComplaintCategory = 'missing_contribution' | 'wrong_amount' | 'loan' | 'about_officer' | 'other';
export type ComplaintStatus = 'open' | 'in_review' | 'escalated' | 'resolved' | 'rejected';

export type Complaint = {
  id: string;
  group_id: string;
  member_id: string;
  category: ComplaintCategory;
  transaction_id: string | null;
  subject: string;
  details: string;
  status: ComplaintStatus;
  admin_response: string | null;
  responded_by: string | null;
  responded_at: string | null;
  created_at: string;
  escalated_at: string | null;
  escalation_reason: string | null;
  atlast_response: string | null;
  atlast_by: string | null;
  atlast_at: string | null;
};

/** English labels; translate with t() for display. */
export const CATEGORY_LABELS: Record<ComplaintCategory, string> = {
  missing_contribution: 'Missing contribution',
  wrong_amount: 'Wrong amount',
  loan: 'Loan problem',
  about_officer: 'About a group officer',
  other: 'Other',
};

export const STATUS_LABELS: Record<ComplaintStatus, string> = {
  open: 'Open',
  in_review: 'Being reviewed',
  escalated: 'With AtLast',
  resolved: 'Resolved',
  rejected: 'Not upheld',
};

export const STATUS_TONES: Record<ComplaintStatus, 'neutral' | 'good' | 'warn' | 'bad'> = {
  open: 'warn',
  in_review: 'neutral',
  escalated: 'warn',
  resolved: 'good',
  rejected: 'bad',
};

export const COMPLAINT_COLUMNS =
  'id, group_id, member_id, category, transaction_id, subject, details, status, admin_response, responded_by, responded_at, created_at, escalated_at, escalation_reason, atlast_response, atlast_by, atlast_at';

/** Open or in-review complaints in a group that an admin still needs to close. */
export async function countActiveComplaints(groupId: string, excludeMemberId?: string) {
  let query = supabase
    .from('member_complaints')
    .select('id', { count: 'exact', head: true })
    .eq('group_id', groupId)
    .in('status', ['open', 'in_review']);
  if (excludeMemberId) query = query.neq('member_id', excludeMemberId);
  const { count } = await query;
  return count ?? 0;
}

// ------------------------------------------------------------ AtLast escalation
// Rules (escalate_member_complaint in .scratch/atlast-mvp-spec/complaints-escalation.sql):
// the member who filed it may send it to AtLast once, after 7 days without an
// answer, within 30 days of disagreeing with the answer, or at once when they
// are themselves a Group Admin.

const DAY = 86_400_000;
export const ESCALATE_AFTER_DAYS = 7;
export const DISAGREE_WINDOW_DAYS = 30;

export type EscalationState =
  | { can: true; why: 'no_answer' | 'disagree' | 'officer' }
  | { can: false; from?: Date };

export function escalationState(c: Complaint, iAmGroupAdmin: boolean, now = Date.now()): EscalationState {
  if (c.escalated_at) return { can: false };
  if (c.status === 'open' || c.status === 'in_review') {
    if (iAmGroupAdmin) return { can: true, why: 'officer' };
    const from = new Date(new Date(c.created_at).getTime() + ESCALATE_AFTER_DAYS * DAY);
    return now >= from.getTime() ? { can: true, why: 'no_answer' } : { can: false, from };
  }
  if ((c.status === 'resolved' || c.status === 'rejected') && c.responded_at) {
    return now - new Date(c.responded_at).getTime() <= DISAGREE_WINDOW_DAYS * DAY ? { can: true, why: 'disagree' } : { can: false };
  }
  return { can: false };
}

async function call(fn: string, body: Record<string, unknown>) {
  const { data, error } = await supabase.functions.invoke(fn, { body });
  return (data as { error?: string } | null)?.error ?? (error ? await functionErrorMessage(error) : null);
}

/** The member sends their complaint to the AtLast team. */
export function escalateComplaint(complaintId: string, reason: string) {
  return call('respond-to-complaint', { action: 'escalate', complaint_id: complaintId, reason });
}

/** The group's Steward or the owner gives AtLast's final answer. */
export function decideComplaint(complaintId: string, upheld: boolean, response: string) {
  return call('atlast-oversight', { action: 'decide_complaint', complaint_id: complaintId, upheld, response });
}
