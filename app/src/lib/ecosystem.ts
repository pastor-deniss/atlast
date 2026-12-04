import { healthBand, loadGroupOverview, type GroupOverview } from '@/lib/group-report';
import { supabase } from '@/lib/supabase';

// The AtLast overview of all groups: each group's health score (the same
// one the group's own Reports screen shows) plus warning signs for the
// AtLast team to follow up. Everything is read with the viewer's own access
// (can_oversee_group), so a Steward sees only their groups.
//
// Worked out in the app from the group records; fine for tens of groups.
// Past that, move the counting into a SQL view.

export type FlagKey =
  | 'cash_mismatch'
  | 'defaulted'
  | 'overdue'
  | 'no_cash_count'
  | 'investigate'
  | 'complaints_escalated'
  | 'complaints_waiting'
  | 'applications_waiting'
  | 'pin_resets'
  | 'reversals';

export type Flag = { key: FlagKey; tone: 'bad' | 'warn'; text: string; vars: Record<string, string | number> };

export type GroupHealth = {
  id: string;
  name: string;
  currency: string;
  overview: GroupOverview;
  band: { label: string; tone: 'good' | 'warn' | 'bad' };
  flags: Flag[];
  lastCashCount: { at: string; difference: number } | null;
};

const DAY = 86_400_000;
const CASH_COUNT_DAYS = 45;
const COMPLAINT_DAYS = 7;
const APPLICATION_DAYS = 14;
const RECENT_DAYS = 30;
const PIN_RESETS_LIMIT = 3;
const REVERSALS_LIMIT = 2;

const money = (currency: string, n: number) => `${currency} ${Math.round(n).toLocaleString()}`;

type GroupRow = { id: string; name: string; currency: string; contribution_frequency: string };

export async function loadEcosystem(groupIds: string[]): Promise<GroupHealth[]> {
  if (groupIds.length === 0) return [];
  const now = Date.now();
  const recentIso = new Date(now - RECENT_DAYS * DAY).toISOString();

  const [groupsRes, checksRes, casesRes, complaintsRes, pendingRes, auditRes] = await Promise.all([
    supabase.from('groups').select('id, name, currency, contribution_frequency').in('id', groupIds),
    supabase
      .from('group_balance_checks')
      .select('group_id, difference, created_at')
      .in('group_id', groupIds)
      .order('created_at', { ascending: false }),
    supabase.from('reconciliation_cases').select('group_id').in('group_id', groupIds).eq('status', 'investigate'),
    supabase
      .from('member_complaints')
      .select('group_id, created_at, status')
      .in('group_id', groupIds)
      .in('status', ['open', 'in_review', 'escalated']),
    supabase.from('memberships').select('id, group_id, applied_at').in('group_id', groupIds).eq('status', 'pending'),
    supabase
      .from('audit_events')
      .select('group_id, action, metadata')
      .in('group_id', groupIds)
      .in('action', ['access_code.issued', 'transaction.reversed'])
      .gte('created_at', recentIso),
  ]);

  // Applications with an open vote are moving; only the ones nobody acted on count.
  const pending = pendingRes.data ?? [];
  const { data: openMotions } = pending.length
    ? await supabase.from('motions').select('subject_membership_id').in('subject_membership_id', pending.map((p) => p.id)).eq('status', 'open')
    : { data: [] as { subject_membership_id: string }[] };
  const voting = new Set((openMotions ?? []).map((m) => m.subject_membership_id));

  const groups = (groupsRes.data ?? []) as GroupRow[];
  const overviews = await Promise.all(groups.map((g) => loadGroupOverview(g.id, g.contribution_frequency)));

  return groups.map((g, i) => {
    const overview = overviews[i];
    const flags: Flag[] = [];
    const lastCheck = (checksRes.data ?? []).find((c) => c.group_id === g.id) ?? null;
    const lastCashCount = lastCheck ? { at: lastCheck.created_at as string, difference: Number(lastCheck.difference) } : null;

    if (lastCashCount && lastCashCount.difference !== 0) {
      flags.push({
        key: 'cash_mismatch',
        tone: 'bad',
        text: 'Last cash count was off by {amount}',
        vars: { amount: money(g.currency, Math.abs(lastCashCount.difference)) },
      });
    }
    if (overview.defaultedLoans > 0) {
      flags.push({ key: 'defaulted', tone: 'bad', text: overview.defaultedLoans === 1 ? '1 defaulted loan' : '{count} defaulted loans', vars: { count: overview.defaultedLoans } });
    }
    if (overview.overdueLoans > 0) {
      flags.push({ key: 'overdue', tone: 'warn', text: overview.overdueLoans === 1 ? '1 overdue loan' : '{count} overdue loans', vars: { count: overview.overdueLoans } });
    }
    if (!lastCashCount || now - new Date(lastCashCount.at).getTime() > CASH_COUNT_DAYS * DAY) {
      flags.push({
        key: 'no_cash_count',
        tone: 'warn',
        text: lastCashCount ? 'No cash count for over {days} days' : 'Cash has never been counted',
        vars: { days: CASH_COUNT_DAYS },
      });
    }
    const investigate = (casesRes.data ?? []).filter((c) => c.group_id === g.id).length;
    if (investigate > 0) {
      flags.push({ key: 'investigate', tone: 'warn', text: investigate === 1 ? '1 payment to investigate' : '{count} payments to investigate', vars: { count: investigate } });
    }
    const escalated = (complaintsRes.data ?? []).filter((c) => c.group_id === g.id && c.status === 'escalated').length;
    if (escalated > 0) {
      flags.push({
        key: 'complaints_escalated',
        tone: 'bad',
        text: escalated === 1 ? '1 complaint sent to AtLast' : '{count} complaints sent to AtLast',
        vars: { count: escalated },
      });
    }
    const oldComplaints = (complaintsRes.data ?? []).filter(
      (c) => c.group_id === g.id && c.status !== 'escalated' && now - new Date(c.created_at).getTime() > COMPLAINT_DAYS * DAY
    ).length;
    if (oldComplaints > 0) {
      flags.push({
        key: 'complaints_waiting',
        tone: 'warn',
        text: oldComplaints === 1 ? '1 complaint waiting over {days} days' : '{count} complaints waiting over {days} days',
        vars: { count: oldComplaints, days: COMPLAINT_DAYS },
      });
    }
    const stuck = pending.filter(
      (p) => p.group_id === g.id && !voting.has(p.id) && now - new Date(p.applied_at).getTime() > APPLICATION_DAYS * DAY
    ).length;
    if (stuck > 0) {
      flags.push({
        key: 'applications_waiting',
        tone: 'warn',
        text: stuck === 1 ? '1 application waiting over {days} days' : '{count} applications waiting over {days} days',
        vars: { count: stuck, days: APPLICATION_DAYS },
      });
    }
    const audit = (auditRes.data ?? []).filter((a) => a.group_id === g.id);
    const resets = audit.filter(
      (a) => a.action === 'access_code.issued' && (a.metadata as { kind?: string } | null)?.kind === 'reset'
    ).length;
    if (resets >= PIN_RESETS_LIMIT) {
      flags.push({ key: 'pin_resets', tone: 'warn', text: '{count} PIN resets in {days} days', vars: { count: resets, days: RECENT_DAYS } });
    }
    const reversals = audit.filter((a) => a.action === 'transaction.reversed').length;
    if (reversals >= REVERSALS_LIMIT) {
      flags.push({ key: 'reversals', tone: 'warn', text: '{count} reversed payments in {days} days', vars: { count: reversals, days: RECENT_DAYS } });
    }

    return { id: g.id, name: g.name, currency: g.currency, overview, band: healthBand(overview.health.score), flags, lastCashCount };
  });
}

/** Most worrying first: red flags, then amber, then lowest score. */
export function byAttention(a: GroupHealth, b: GroupHealth) {
  const weight = (g: GroupHealth) => g.flags.filter((f) => f.tone === 'bad').length * 100 + g.flags.length * 10;
  return weight(b) - weight(a) || a.overview.health.score - b.overview.health.score;
}

export function needsAttention(g: GroupHealth) {
  return g.band.tone === 'bad' || g.flags.some((f) => f.tone === 'bad');
}
