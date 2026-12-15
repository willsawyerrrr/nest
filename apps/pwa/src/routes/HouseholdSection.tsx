import type { Session } from '@supabase/supabase-js'
import { HouseholdScreen } from '../components/HouseholdScreen'
import type { Household } from '../hooks/useHousehold'
import { signOut } from '../lib/nativeAuthBridge'

export function HouseholdSection({
  household,
  session,
  onCreateInviteCode,
  onRevokeInviteCode,
  onRenameHousehold,
}: {
  household: Household
  session: Session
  onCreateInviteCode: () => Promise<void>
  onRevokeInviteCode: () => Promise<void>
  onRenameHousehold: (id: string, name: string) => Promise<void>
}) {
  return (
    <HouseholdScreen
      householdName={household.name}
      email={session.user.email ?? ''}
      onSignOut={signOut}
      inviteCode={household.invite_code}
      inviteCodeExpiresAt={household.invite_code_expires_at}
      onCreateInviteCode={onCreateInviteCode}
      onRevokeInviteCode={onRevokeInviteCode}
      onRenameHousehold={(name) => onRenameHousehold(household.id, name)}
    />
  )
}
