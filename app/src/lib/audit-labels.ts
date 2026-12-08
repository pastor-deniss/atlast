// Plain-language labels for audit_events.action. The database stores short
// machine names (e.g. 'membership.role_changed'); people should read
// "Member role changed". Each label is an English i18n key (see sw.ts).
// Unknown actions fall back to a tidied-up version of the raw name.
const ACTION_LABELS: Record<string, string> = {
  'access_code.issued': 'Access code issued',
  'access_code.used': 'Access code used',

  'announcement.posted': 'Announcement posted',
  'announcement.drafted': 'Announcement saved as draft',
  'announcement.edited': 'Announcement edited',
  'announcement.activated': 'Announcement published',
  'announcement.archived': 'Announcement archived',
  'announcement.deleted': 'Announcement deleted',

  'admin_replacement.started': 'Group Admin change started',
  'admin_replacement.signed': 'Petition for a new Group Admin signed',
  'admin_replacement.vote_opened': 'Vote on a new Group Admin opened',
  'admin_replacement.voted': 'Vote cast on a new Group Admin',
  'admin_replacement.approved': 'New Group Admin chosen by vote',
  'admin_replacement.rejected': 'Vote for a new Group Admin failed',
  'admin_replacement.cancelled': 'Group Admin change stopped',
  'admin_replacement.expired': 'Group Admin change ran out of time',

  'atlast.staff_changed': 'AtLast team role changed',
  'atlast.steward_assigned': 'AtLast Steward assigned',
  'profile.made_atlast_admin': 'Made AtLast admin',

  'balance_check.recorded': 'Cash count recorded',

  'complaint.in_review': 'Complaint taken into review',
  'complaint.resolved': 'Complaint resolved',
  'complaint.rejected': 'Complaint rejected',
  'complaint.escalated': 'Complaint escalated to AtLast',
  'complaint.atlast_decided': 'AtLast decided a complaint',

  'group.created': 'Group created',
  'group.first_admin_set': 'First Group Admin set',
  'group.jamii_amount_changed': 'Jamii contribution amount changed',
  'group.loan_rates_changed': 'Loan interest and penalty rates changed',
  'group.rules_entered': 'Group rules entered',
  'group.rules_locked': 'Group rules locked',

  'loan.approved': 'Loan approved',
  'loan.declined': 'Loan declined',
  'loan.disbursed': 'Loan paid out',
  'loan.defaulted': 'Loan marked as defaulted',

  'membership.rejected': 'Membership application rejected',
  'membership.role_changed': 'Member role changed',

  'reconciliation.resolved': 'Reconciliation case resolved',

  'rule_change.proposed': 'Rule change proposed',
  'rule_change.vote_opened': 'Vote opened on a rule change',
  'rule_change.voted': 'Vote cast on a rule change',
  'rule_change.approved': 'Rule change approved',
  'rule_change.rejected': 'Rule change rejected',
  'rule_change.cancelled': 'Rule change cancelled',

  'shareout.prepared': 'Year-end share-out prepared',
  'shareout.approved': 'Year-end share-out approved',
  'shareout.rejected': 'Year-end share-out rejected',
  'shareout.paid': 'Year-end share-out paid',

  'spend.requested': 'Spending request made',
  'spend.approved': 'Spending request approved',
  'spend.declined': 'Spending request declined',
  'spend.cancelled': 'Spending request cancelled',
  'spend.paid': 'Spending request paid',

  'transaction.reversed': 'Transaction reversed',

  'vote.approved': 'Membership vote approved',
  'vote.declined': 'Membership vote declined',
};

export function humanizeCode(value: string): string {
  const s = value.replace(/[._]/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** English label (an i18n key) for an audit action; pass it through t(). */
export function auditActionLabel(action: string): string {
  return ACTION_LABELS[action] ?? humanizeCode(action);
}
