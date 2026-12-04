// atlast-oversight: AtLast's control of a group's key rules. Rules live in
// SQL (.scratch/atlast-mvp-spec/atlast-oversight.sql); this checks shape and
// passes the signed-in user as the actor.
//
//   set_rules  AtLast admin enters the rules (only while unlocked), optionally locking them
//   propose    Group Admin proposes a change to locked rules, with a reason
//   cancel     Group Admin withdraws a proposal before the vote opens
//   open_vote  AtLast admin opens the member vote (days, default 7)
//   vote       any active member votes approve / decline (secret ballot)
//   decide     AtLast admin approves (needs a third of members voting yes) or rejects
//   set_staff      owner adds/changes/removes a team member: { user_id | phone, role: steward|support|null }
//   assign_steward owner sets a group's Steward: { group_id, steward_id | null }
// Staff roles: .scratch/atlast-mvp-spec/atlast-staff.sql
import { withSupabase } from 'jsr:@supabase/server@^1';

type Payload = {
  action?: string;
  group_id?: string;
  change_id?: string;
  rules?: Record<string, unknown>;
  lock?: boolean;
  reason?: string;
  days?: number;
  choice?: string;
  decision?: string;
  note?: string | null;
  user_id?: string;
  phone?: string;
  role?: string | null;
  steward_id?: string | null;
};

const RULE_KEYS = [
  'contribution_amount',
  'contribution_frequency',
  'share_value',
  'loan_interest_rate',
  'late_penalty_weekly_rate',
  'jamii_contribution_amount',
];

const bad = (error: string) => Response.json({ error }, { status: 400 });

function cleanRules(rules: Record<string, unknown> | undefined) {
  const out: Record<string, unknown> = {};
  for (const k of RULE_KEYS) if (rules && rules[k] !== undefined && rules[k] !== null && rules[k] !== '') out[k] = rules[k];
  return out;
}

export default {
  fetch: withSupabase({ auth: 'user' }, async (req, ctx) => {
    const { supabaseAdmin, userClaims } = ctx;
    const me = userClaims!.id;

    let p: Payload;
    try {
      p = await req.json();
    } catch {
      return bad('Invalid JSON body');
    }

    let fn: string;
    let args: Record<string, unknown>;
    switch (p.action) {
      case 'set_rules':
        if (!p.group_id) return bad('group_id is required');
        fn = 'atlast_set_group_rules';
        args = { p_group_id: p.group_id, p_actor_id: me, p_rules: cleanRules(p.rules), p_lock: p.lock === true };
        break;
      case 'propose': {
        if (!p.group_id) return bad('group_id is required');
        const rules = cleanRules(p.rules);
        if (Object.keys(rules).length === 0) return bad('Change at least one rule.');
        fn = 'propose_group_rule_change';
        args = { p_group_id: p.group_id, p_admin_id: me, p_rules: rules, p_reason: p.reason ?? '' };
        break;
      }
      case 'cancel':
        if (!p.change_id) return bad('change_id is required');
        fn = 'cancel_group_rule_change';
        args = { p_change_id: p.change_id, p_admin_id: me };
        break;
      case 'open_vote':
        if (!p.change_id) return bad('change_id is required');
        fn = 'open_group_rule_vote';
        args = { p_change_id: p.change_id, p_actor_id: me, p_days: Number(p.days ?? 7) };
        break;
      case 'vote':
        if (!p.change_id) return bad('change_id is required');
        if (p.choice !== 'approve' && p.choice !== 'decline') return bad('Invalid vote.');
        fn = 'cast_group_rule_vote';
        args = { p_change_id: p.change_id, p_member_id: me, p_choice: p.choice };
        break;
      case 'decide':
        if (!p.change_id) return bad('change_id is required');
        if (p.decision !== 'approve' && p.decision !== 'reject') return bad('Invalid decision.');
        fn = 'decide_group_rule_change';
        args = { p_change_id: p.change_id, p_actor_id: me, p_decision: p.decision, p_note: p.note ?? null };
        break;
      case 'set_staff': {
        let userId = p.user_id ?? null;
        if (!userId) {
          const phone = String(p.phone ?? '').replace(/\D/g, '');
          if (phone.length < 9) return bad('Enter a valid phone number.');
          const { data: found } = await supabaseAdmin.from('profiles').select('id').eq('phone', phone).maybeSingle();
          if (!found) return bad('No AtLast account has this number yet. Give them a staff invite code first.');
          userId = found.id;
        }
        if (p.role !== null && p.role !== 'steward' && p.role !== 'support') return bad('Unknown role.');
        fn = 'set_atlast_staff';
        args = { p_owner_id: me, p_user_id: userId, p_role: p.role };
        break;
      }
      case 'assign_steward':
        if (!p.group_id) return bad('group_id is required');
        fn = 'assign_group_steward';
        args = { p_owner_id: me, p_group_id: p.group_id, p_steward_id: p.steward_id ?? null };
        break;
      default:
        return bad('Unknown action.');
    }

    const { data, error } = await supabaseAdmin.rpc(fn, args);
    if (error) return bad(error.message);
    return Response.json({ result: data });
  }),
};
