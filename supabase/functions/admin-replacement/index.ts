// admin-replacement: replacing a Group Admin by member vote. Rules live in
// SQL (.scratch/atlast-mvp-spec/admin-replacement-and-alerts.sql); this
// checks shape and passes the signed-in user as the actor.
//
//   start   { group_id, candidate_id, reason, via: 'members' | 'atlast' }
//           members: an active member starts a petition (a third must sign);
//           atlast:  the group's Steward or the owner opens the vote at once.
//   sign    { replacement_id }  an active member signs the petition
//   vote    { replacement_id, choice: 'approve' | 'decline' }  secret ballot;
//           the candidate takes over once more than half of members vote yes
//   cancel  { replacement_id, note }  AtLast any time (note required);
//           the starter while it is still a petition
import { withSupabase } from 'jsr:@supabase/server@^1';

type Payload = {
  action?: string;
  group_id?: string;
  candidate_id?: string;
  reason?: string;
  via?: string;
  replacement_id?: string;
  choice?: string;
  note?: string | null;
};

const bad = (error: string) => Response.json({ error }, { status: 400 });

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
      case 'start':
        if (!p.group_id || !p.candidate_id) return bad('Choose the new Group Admin.');
        if (p.via !== 'members' && p.via !== 'atlast') return bad('Unknown way to start.');
        fn = 'start_admin_replacement';
        args = { p_group_id: p.group_id, p_actor_id: me, p_candidate_id: p.candidate_id, p_reason: p.reason ?? '', p_via: p.via };
        break;
      case 'sign':
        if (!p.replacement_id) return bad('replacement_id is required');
        fn = 'sign_admin_replacement';
        args = { p_id: p.replacement_id, p_member_id: me };
        break;
      case 'vote':
        if (!p.replacement_id) return bad('replacement_id is required');
        if (p.choice !== 'approve' && p.choice !== 'decline') return bad('Invalid vote.');
        fn = 'cast_admin_replacement_vote';
        args = { p_id: p.replacement_id, p_member_id: me, p_choice: p.choice };
        break;
      case 'cancel':
        if (!p.replacement_id) return bad('replacement_id is required');
        fn = 'cancel_admin_replacement';
        args = { p_id: p.replacement_id, p_actor_id: me, p_note: p.note ?? null };
        break;
      default:
        return bad('Unknown action.');
    }

    const { data, error } = await supabaseAdmin.rpc(fn, args);
    if (error) return bad(error.message);
    return Response.json({ result: data });
  }),
};
