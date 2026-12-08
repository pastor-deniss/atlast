import type { Href } from 'expo-router';

import { supabase } from '@/lib/supabase';

// In-app notifications, created by database triggers
// (.scratch/atlast-mvp-spec/notifications.sql). Only `kind` + `params` are
// stored; the wording lives here so it follows the app's language.

export type AppNotification = {
  id: string;
  group_id: string | null;
  kind: string;
  entity_id: string | null;
  params: Record<string, string | number | null>;
  read_at: string | null;
  created_at: string;
};

type Translate = (text: string, vars?: Record<string, string | number>) => string;

const PAGE_SIZE = 50;

export async function fetchNotifications(): Promise<AppNotification[]> {
  const { data } = await supabase
    .from('notifications')
    .select('id, group_id, kind, entity_id, params, read_at, created_at')
    .order('created_at', { ascending: false })
    .limit(PAGE_SIZE);
  return (data ?? []) as AppNotification[];
}

export async function countUnread(): Promise<number> {
  const { count } = await supabase
    .from('notifications')
    .select('id', { count: 'exact', head: true })
    .is('read_at', null);
  return count ?? 0;
}

export async function markRead(ids: string[]) {
  if (ids.length === 0) return;
  await supabase.from('notifications').update({ read_at: new Date().toISOString() }).in('id', ids).is('read_at', null);
}

function money(params: AppNotification['params']) {
  const amount = Number(params.amount ?? 0);
  return `${params.currency ?? ''} ${amount.toLocaleString()}`.trim();
}

/** Title and body in the current language. English strings are the translation keys. */
export function describe(n: AppNotification, t: Translate): { title: string; body: string } {
  const p = n.params ?? {};
  const name = String(p.name ?? '');
  const group = String(p.group ?? '');
  const subject = String(p.subject ?? '');
  const amount = money(p);

  switch (n.kind) {
    case 'announcement.posted':
      return { title: t('New announcement'), body: String(p.title ?? '') };
    case 'announcement.important':
      return { title: t('Important announcement'), body: String(p.title ?? '') };
    case 'membership.applied':
      return { title: t('New membership application'), body: t('{name} applied to join {group}.', { name, group }) };
    case 'membership.approved':
      return { title: t('Welcome to {group}!', { group }), body: t('Your application was approved.') };
    case 'membership.declined':
      return { title: t('Application not approved'), body: t("Your application to {group} wasn't approved.", { group }) };
    case 'vote.opened':
      return { title: t('New vote'), body: t("Vote on {name}'s membership application.", { name }) };
    case 'loan.review_requested':
      return { title: t('Loan review requested'), body: t("Review {name}'s loan request of {amount}.", { name, amount }) };
    case 'loan.admin_decision_needed':
      return { title: t('A loan needs your decision'), body: t('{name} requested a loan of {amount}.', { name, amount }) };
    case 'loan.approved':
      return { title: t('Loan approved'), body: t('Your loan of {amount} was approved.', { amount }) };
    case 'loan.declined':
      return { title: t('Loan not approved'), body: t('Your loan request of {amount} was declined.', { amount }) };
    case 'loan.disbursed':
      return { title: t('Loan paid out'), body: t('Your loan of {amount} has been paid out to you.', { amount }) };
    case 'loan.repaid':
      return { title: t('Loan fully repaid'), body: t('You have repaid your loan of {amount}. Well done!', { amount }) };
    case 'loan.defaulted':
      return {
        title: t('Loan marked as defaulted'),
        body: t('Your loan of {amount} was marked as defaulted. Please talk to your Group Admin.', { amount }),
      };
    case 'transaction.reversed':
      return {
        title: t('An entry was reversed'),
        body: p.reason
          ? t('A {amount} entry on your account was reversed: {reason}', { amount, reason: String(p.reason) })
          : t('A {amount} entry on your account was reversed.', { amount }),
      };
    case 'complaint.submitted':
      return { title: t('New member complaint'), body: `${name}: ${subject}` };
    case 'complaint.in_review':
      return { title: t('Your complaint is being reviewed'), body: subject };
    case 'complaint.resolved':
      return { title: t('Your complaint was resolved'), body: subject };
    case 'complaint.rejected':
      return { title: t('Your complaint was not upheld'), body: subject };
    case 'complaint.escalated':
      return {
        title: t('Complaint sent to AtLast'),
        body: p.group ? `${String(p.group)} • ${name}: ${subject}` : `${name}: ${subject}`,
      };
    case 'complaint.escalated_admin':
      return { title: t('A complaint was sent to AtLast'), body: `${name}: ${subject}` };
    case 'complaint.atlast_decided':
      return { title: t('AtLast answered a complaint'), body: `${name}: ${subject}` };
    case 'group.loan_rates_changed':
      return {
        title: t('Loan rates changed'),
        body: t('New loans: {interest} interest, {penalty} per week late.', {
          interest: `${Number(p.interest ?? 0)}%`,
          penalty: `${Number(p.penalty ?? 0)}%`,
        }),
      };
    case 'spend.approval_requested':
      return p.kind === 'jamii'
        ? { title: t('Jamii approval needed'), body: t('Approve Jamii help of {amount} for {name}: {reason}', { amount, name, reason: String(p.reason ?? '') }) }
        : { title: t('Charge approval needed'), body: t('Approve a group charge of {amount}: {reason}', { amount, reason: String(p.reason ?? '') }) };
    case 'spend.approved':
      return { title: t('Payment approved'), body: t('All 3 approvers agreed to {amount}. Record the payout.', { amount }) };
    case 'spend.declined':
      return { title: t('Payment declined'), body: t('A request for {amount} was declined by an approver.', { amount }) };
    case 'spend.paid':
      return p.kind === 'jamii'
        ? { title: t('Jamii help paid'), body: t('{amount} from the Jamii pot has been sent to you. Get well soon.', { amount }) }
        : { title: t('Group charge paid'), body: t('{amount} was paid from the group fund: {reason}', { amount, reason: String(p.reason ?? '') }) };
    case 'group.jamii_amount_changed':
      return { title: t('Jamii amount changed'), body: t('The regular Jamii contribution is now {amount}.', { amount }) };
    case 'membership.role_changed':
      if (p.role === 'group_admin')
        return { title: t('You are now the Group Admin'), body: t('You lead {group}: members, loans, payments and announcements.', { group }) };
      return p.role === 'treasurer'
        ? { title: t('You are now the Treasurer'), body: t('You handle the money side of {group}.', { group }) }
        : { title: t('Treasurer role ended'), body: t('You are no longer the Treasurer of {group}.', { group }) };
    case 'shareout.prepared':
      return { title: t('Share-out ready for approval'), body: t('The {year} profit share-out of {amount} needs your approval.', { year: String(p.year ?? ''), amount }) };
    case 'shareout.approved':
      return { title: t('Your profit share'), body: t('Your {year} profit share is {amount}. The Treasurer will pay you.', { year: String(p.year ?? ''), amount }) };
    case 'shareout.rejected':
      return { title: t('Share-out rejected'), body: String(p.reason ?? '') };
    case 'shareout.paid':
      return { title: t('Profit share paid'), body: t('{amount} — your {year} profit share — has been paid to you.', { year: String(p.year ?? ''), amount }) };
    case 'group.rules_locked':
      return { title: t('Group rules locked'), body: t('AtLast has locked the key rules of {group}. Changes now need a member vote.', { group }) };
    case 'rule_change.proposed':
      return { title: t('Rule change proposed'), body: t('{group}: {reason}', { group, reason: String(p.reason ?? '') }) };
    case 'rule_change.vote_opened':
      return { title: t('Vote on a rule change'), body: String(p.reason ?? '') };
    case 'rule_change.support_reached':
      return { title: t('A third of members voted yes'), body: t('A rule change in {group} is ready for your decision.', { group }) };
    case 'rule_change.approved':
      return { title: t('Rule change approved'), body: t('The new rules of {group} are now in force.', { group }) };
    case 'rule_change.rejected':
      return { title: t('Rule change rejected'), body: String(p.reason ?? '') };
    case 'atlast.staff_role':
      return p.role === 'steward'
        ? { title: t('You are now an AtLast Steward'), body: t('You look after the groups the owner assigns to you. Open the AtLast Console from More.') }
        : p.role === 'support'
          ? { title: t('You are now AtLast Support'), body: t('You can read every group and give access codes. Open the AtLast Console from More.') }
          : { title: t('AtLast team role ended'), body: t('You are no longer on the AtLast team.') };
    case 'atlast.steward_assigned':
      return { title: t('New group to look after'), body: t('You are now the AtLast Steward of {group}.', { group }) };
    case 'atlast.admin_inactive':
      return {
        title: t('Group Admin inactive'),
        body: t('{group}: {name} has not signed in or done anything for {days} days.', { group, name, days: Number(p.days ?? 30) }),
      };
    case 'atlast.group_warning':
      return { title: t('Warning: {group}', { group }), body: groupWarningText(p, t) };
    case 'admin_replacement.petition':
      return {
        title: t('Petition for a new Group Admin'),
        body: t('Members propose {name} as Group Admin. {needed} signatures are needed to open a vote.', { name, needed: Number(p.needed ?? 0) }),
      };
    case 'admin_replacement.vote_opened':
      return {
        title: t('Vote on a new Group Admin'),
        body: t('Should {name} become Group Admin? {needed} yes votes are needed.', { name, needed: Number(p.needed ?? 0) }),
      };
    case 'admin_replacement.approved':
      return { title: t('New Group Admin'), body: t('{name} is now the Group Admin of {group}.', { name, group }) };
    case 'admin_replacement.rejected':
      return { title: t('Group Admin vote failed'), body: t('Not enough members voted for {name}.', { name }) };
    case 'admin_replacement.expired':
      return { title: t('Group Admin request closed'), body: t('The request to make {name} Group Admin ran out of time.', { name }) };
    case 'admin_replacement.cancelled':
      return {
        title: t('Group Admin request stopped'),
        body: p.reason ? String(p.reason) : t('The request to make {name} Group Admin was withdrawn.', { name }),
      };
    case 'access.reset_issued':
      return {
        title: t('PIN reset code made for you'),
        body: t("{by} made a PIN reset code for your account. If you didn't ask for one, tell your group straight away.", { by: String(p.by ?? '') }),
      };
    case 'access.reset_issued_officer':
      return {
        title: t('PIN reset code made'),
        body: t('{by} made a PIN reset code for {member}.', { by: String(p.by ?? ''), member: String(p.member ?? '') }),
      };
    default:
      return { title: t('Notification'), body: '' };
  }
}

// Same wording as the AtLast Console's warning flags (src/lib/ecosystem.ts).
function groupWarningText(p: AppNotification['params'], t: Translate): string {
  const count = Number(p.count ?? 0);
  const days = Number(p.days ?? 0);
  switch (p.flag) {
    case 'cash_mismatch':
      return t('Last cash count was off by {amount}', { amount: money(p) });
    case 'no_cash_count':
      return t('No cash count for over {days} days', { days });
    case 'defaulted':
      return count === 1 ? t('1 defaulted loan') : t('{count} defaulted loans', { count });
    case 'overdue':
      return count === 1 ? t('1 overdue loan') : t('{count} overdue loans', { count });
    case 'investigate':
      return count === 1 ? t('1 payment to investigate') : t('{count} payments to investigate', { count });
    case 'complaints_waiting':
      return count === 1
        ? t('1 complaint waiting over {days} days', { days })
        : t('{count} complaints waiting over {days} days', { count, days });
    case 'applications_waiting':
      return count === 1
        ? t('1 application waiting over {days} days', { days })
        : t('{count} applications waiting over {days} days', { count, days });
    case 'pin_resets':
      return t('{count} PIN resets in {days} days', { count, days });
    case 'reversals':
      return t('{count} reversed payments in {days} days', { count, days });
    default:
      return '';
  }
}

/** Where tapping a notification goes. */
export function destination(n: AppNotification): Href | null {
  const id = n.entity_id ?? '';
  const [area] = n.kind.split('.');
  switch (area) {
    case 'announcement':
      return '/(app)/announcements';
    case 'shareout':
      return '/(app)/treasury/shareout';
    case 'rule_change':
      return '/(app)/group-rules';
    case 'membership':
      return n.kind === 'membership.role_changed'
        ? n.params?.role === 'treasurer'
          ? '/(app)/treasury'
          : '/'
        : n.kind === 'membership.applied'
        ? { pathname: '/(app)/governance/application/[id]', params: { id } }
        : '/';
    case 'vote':
      return { pathname: '/(app)/governance/[id]', params: { id } };
    case 'loan':
      return { pathname: '/(app)/loan/[id]', params: { id } };
    case 'transaction':
      return '/(app)/statement';
    case 'complaint':
      return { pathname: '/(app)/complaints/[id]', params: { id } };
    case 'group':
      if (n.kind === 'group.rules_locked') return '/(app)/group-rules';
      return n.kind === 'group.jamii_amount_changed'
        ? { pathname: '/(app)/spending', params: { kind: 'jamii' } }
        : '/(app)/group-dashboard';
    case 'spend':
      return { pathname: '/(app)/spending/[id]', params: { id } };
    case 'admin_replacement':
      return '/(app)/group-leadership';
    case 'atlast':
      return n.kind === 'atlast.steward_assigned' || n.kind === 'atlast.group_warning' || n.kind === 'atlast.admin_inactive'
        ? { pathname: '/(app)/atlast/group/[id]', params: { id } }
        : n.params?.role
          ? '/(app)/atlast'
          : null;
    default:
      return null;
  }
}

/** English icon names per area: SF Symbol, Material Symbol. */
export function iconFor(kind: string): [string, string] {
  const [area] = kind.split('.');
  switch (area) {
    case 'announcement':
      return ['megaphone', 'campaign'];
    case 'membership':
      return ['person.badge.plus', 'person_add'];
    case 'vote':
      return ['checkmark.square', 'how_to_vote'];
    case 'loan':
      return ['building.columns', 'account_balance'];
    case 'transaction':
      return ['arrow.uturn.backward', 'undo'];
    case 'complaint':
      return ['exclamationmark.bubble', 'report'];
    case 'group':
      return kind === 'group.jamii_amount_changed' ? ['heart.fill', 'volunteer_activism'] : ['percent', 'percent'];
    case 'spend':
      return ['heart.text.square', 'volunteer_activism'];
    case 'shareout':
      return ['chart.pie', 'pie_chart'];
    case 'rule_change':
      return ['lock.shield', 'gpp_good'];
    case 'admin_replacement':
      return ['person.2.badge.gearshape', 'manage_accounts'];
    case 'atlast':
      return kind === 'atlast.group_warning' || kind === 'atlast.admin_inactive'
        ? ['exclamationmark.triangle', 'warning']
        : ['globe', 'public'];
    default:
      return ['bell', 'notifications'];
  }
}

export function timeAgo(iso: string, t: Translate) {
  const minutes = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 1) return t('Just now');
  if (minutes < 60) return t('{count}m ago', { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('{count}h ago', { count: hours });
  const days = Math.floor(hours / 24);
  if (days < 7) return t('{count}d ago', { count: days });
  return new Date(iso).toLocaleDateString();
}
