import { AdminReplacementView } from '@/components/admin-replacement-view';
import { ThemedView } from '@/components/themed-view';
import { useMembership } from '@/lib/membership-context';

/** More → Group leadership: the member's own group. */
export default function GroupLeadershipScreen() {
  const { group } = useMembership();
  if (!group) return <ThemedView style={{ flex: 1 }} />;
  return <AdminReplacementView groupId={group.id} />;
}
