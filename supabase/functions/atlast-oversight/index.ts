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
//   decide_complaint the group's Steward or the owner answers a complaint sent
//                  to AtLast: { complaint_id, upheld, response }
//   create_group   owner creates a group: { name, description, country, currency,
//                  frequency, contribution_amount, share_value, admin: {...} }
//   set_first_admin owner names a group's first Group Admin: { group_id, admin: {...} }
//                  admin = { phone, first_name, last_name }: an existing account
//                  becomes Group Admin now; a new person gets an invite code.
// Groups: .scratch/atlast-mvp-spec/group-creation.sql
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
  complaint_id?: string;
  upheld?: boolean;
  response?: string;
  name?: string;
  description?: string | null;
  country?: string;
  currency?: string;
  frequency?: string;
  contribution_amount?: number;
  share_value?: number;
  admin?: { phone?: string; first_name?: string; last_name?: string };
};

// Same one-time code format as pin-auth (no 0/O, 1/I/L).
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function newCode() {
  const out: string[] = [];
  while (out.length < 8) {
    const b = crypto.getRandomValues(new Uint8Array(1))[0];
    if (b < 248) out.push(CODE_ALPHABET[b % CODE_ALPHABET.length]); // 248 = 8 * 31: no bias
  }
  return out.join('');
}
async function sha256(text: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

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

    // The first Group Admin: an existing account now, or an invite code for a new person.
    // deno-lint-ignore no-explicit-any
    const firstAdmin = async (groupId: string): Promise<any> => {
      const phone = String(p.admin?.phone ?? '').replace(/\D/g, '');
      if (phone.length < 9) return { error: 'Enter the Group Admin\'s phone number.' };
      const { data: found } = await supabaseAdmin.from('profiles').select('id, first_name, last_name').eq('phone', phone).maybeSingle();
      if (found) {
        const { error } = await supabaseAdmin.rpc('set_first_group_admin', { p_owner_id: me, p_group_id: groupId, p_user_id: found.id });
        if (error) return { error: error.message };
        return { admin: 'existing', name: `${found.first_name} ${found.last_name}`.trim() };
      }
      const code = newCode();
      const { data, error } = await supabaseAdmin.rpc('issue_group_admin_invite', {
        p_owner_id: me,
        p_group_id: groupId,
        p_phone: phone,
        p_first_name: p.admin?.first_name ?? null,
        p_last_name: p.admin?.last_name ?? null,
        p_code_hash: await sha256(code),
      });
      if (error) return { error: error.message };
      return { admin: 'invited', ...data, code: `${code.slice(0, 4)}-${code.slice(4)}` };
    };

    if (p.action === 'create_group') {
      const { data: groupId, error } = await supabaseAdmin.rpc('create_group', {
        p_owner_id: me,
        p_name: p.name ?? '',
        p_description: p.description ?? null,
        p_country: p.country ?? '',
        p_currency: ({ TZ: 'TZS', KE: 'KES', UG: 'UGX', RW: 'RWF' } as Record<string, string>)[p.country ?? ''] ?? '',
        p_frequency: p.frequency ?? '',
        p_contribution_amount: Number(p.contribution_amount ?? 0),
        p_share_value: Number(p.share_value ?? 0),
      });
      if (error) return bad(error.message);
      const admin = await firstAdmin(groupId as string);
      // The group exists either way; if naming the Admin failed, the owner can retry from the group page.
      return Response.json({ result: { group_id: groupId, ...admin } });
    }
    if (p.action === 'set_first_admin') {
      if (!p.group_id) return bad('group_id is required');
      const admin = await firstAdmin(p.group_id);
      if (admin.error) return bad(admin.error);
      return Response.json({ result: { group_id: p.group_id, ...admin } });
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
      case 'decide_complaint':
        if (!p.complaint_id) return bad('complaint_id is required');
        fn = 'decide_escalated_complaint';
        args = { p_complaint_id: p.complaint_id, p_user_id: me, p_upheld: p.upheld === true, p_response: p.response ?? '' };
        break;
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
