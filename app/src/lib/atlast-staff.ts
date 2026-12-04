import { oversightAction } from '@/lib/group-rules';
import { supabase } from '@/lib/supabase';

// The AtLast team (.scratch/atlast-mvp-spec/atlast-staff.sql):
//   owner    the Founder & Owner (profiles.is_system_admin): everything,
//            and the only one who manages the team and assigns Stewards
//   steward  looks after the groups assigned to them (rules, votes, records, codes)
//   support  reads every group and gives access codes in any group

export type AtlastRole = 'owner' | 'steward' | 'support';

export const ATLAST_ROLE_LABEL: Record<AtlastRole, string> = {
  owner: 'Founder & Owner',
  steward: 'Steward',
  support: 'Support',
};

export type AtlastAccess = {
  role: AtlastRole | null;
  /** Groups whose Steward I am. */
  stewardOf: Set<string>;
};

export async function fetchAtlastAccess(me: string): Promise<AtlastAccess> {
  const [{ data: profile }, { data: staff }] = await Promise.all([
    supabase.from('profiles').select('is_system_admin').eq('id', me).maybeSingle(),
    supabase.from('atlast_staff').select('role').eq('user_id', me).maybeSingle(),
  ]);
  const role: AtlastRole | null = profile?.is_system_admin ? 'owner' : ((staff?.role as AtlastRole | undefined) ?? null);
  let stewardOf = new Set<string>();
  if (role === 'steward') {
    const { data } = await supabase.from('atlast_steward_groups').select('group_id').eq('steward_id', me);
    stewardOf = new Set((data ?? []).map((r) => r.group_id as string));
  }
  return { role, stewardOf };
}

/** May I see this group in the Console? */
export function canOversee(a: AtlastAccess, groupId: string) {
  return a.role === 'owner' || a.role === 'support' || (a.role === 'steward' && a.stewardOf.has(groupId));
}

/** May I lock rules and run rule-change votes for this group? (The server also refuses its own officers.) */
export function canManageRules(a: AtlastAccess, groupId: string) {
  return a.role === 'owner' || (a.role === 'steward' && a.stewardOf.has(groupId));
}

export type StaffMember = {
  user_id: string;
  role: 'steward' | 'support';
  name: string;
  added_at: string;
  groups: string[];
};

/** The team, with each Steward's groups. */
export async function loadTeam(): Promise<{ staff: StaffMember[]; stewardByGroup: Map<string, string> }> {
  const [{ data: staff }, { data: assignments }] = await Promise.all([
    supabase.from('atlast_staff').select('user_id, role, added_at').order('added_at'),
    supabase.from('atlast_steward_groups').select('group_id, steward_id'),
  ]);
  const ids = (staff ?? []).map((s) => s.user_id as string);
  const { data: people } = ids.length
    ? await supabase.from('profiles_public').select('id, first_name, last_name').in('id', ids)
    : { data: [] as { id: string; first_name: string; last_name: string }[] };
  const nameOf = new Map((people ?? []).map((p) => [p.id, `${p.first_name} ${p.last_name}`.trim()]));
  const stewardByGroup = new Map((assignments ?? []).map((a) => [a.group_id as string, a.steward_id as string]));
  return {
    staff: (staff ?? []).map((s) => ({
      user_id: s.user_id,
      role: s.role,
      name: nameOf.get(s.user_id) ?? '',
      added_at: s.added_at,
      groups: [...stewardByGroup].filter(([, sid]) => sid === s.user_id).map(([gid]) => gid),
    })),
    stewardByGroup,
  };
}

export function setStaff(args: { user_id?: string; phone?: string; role: 'steward' | 'support' | null }) {
  return oversightAction({ action: 'set_staff', ...args });
}

export function assignSteward(groupId: string, stewardId: string | null) {
  return oversightAction({ action: 'assign_steward', group_id: groupId, steward_id: stewardId });
}
