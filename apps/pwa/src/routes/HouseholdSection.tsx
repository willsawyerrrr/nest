import type { Session } from '@supabase/supabase-js'
import { HouseholdScreen } from '../components/HouseholdScreen'
import type { Household } from '../hooks/useHousehold'
import { useMembers } from '../hooks/useMembers'
import { usePayCycle } from '../hooks/usePayCycle'
import { signOut } from '../lib/nativeAuthBridge'

export function HouseholdSection({
  household,
  session,
  onCreateInviteCode,
  onRevokeInviteCode,
  onLeaveHousehold,
  onRenameHousehold,
}: {
  household: Household
  session: Session
  onCreateInviteCode: () => Promise<void>
  onRevokeInviteCode: () => Promise<void>
  onLeaveHousehold: () => Promise<void>
  onRenameHousehold: (id: string, name: string) => Promise<void>
}) {
  const { members } = useMembers()
  const payCycle = usePayCycle()
  return (
    <HouseholdScreen
      householdName={household.name}
      email={session.user.email ?? ''}
      onSignOut={signOut}
      payCycle={payCycle}
      inviteCode={household.invite_code}
      inviteCodeExpiresAt={household.invite_code_expires_at}
      onCreateInviteCode={onCreateInviteCode}
      onRevokeInviteCode={onRevokeInviteCode}
      canLeave={(members?.length ?? 0) > 1}
      onLeave={onLeaveHousehold}
      onRenameHousehold={(name) => onRenameHousehold(household.id, name)}
    />
  )
}
