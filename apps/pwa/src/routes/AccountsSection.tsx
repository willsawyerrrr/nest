import { AccountsScreen } from '../components/AccountsScreen'
import { LoadingScreen } from '../components/LoadingScreen'
import { useAccounts } from '../hooks/useAccounts'
import { useCurrentMember } from '../hooks/useCurrentMember'
import { useMembers } from '../hooks/useMembers'

export function AccountsSection() {
  const { accounts, loading, update } = useAccounts()
  const { member, loading: memberLoading } = useCurrentMember()
  const { members, loading: membersLoading } = useMembers()

  if (loading || membersLoading || memberLoading || !accounts || !members) {
    return <LoadingScreen />
  }

  return (
    <AccountsScreen
      accounts={accounts}
      members={members}
      currentMemberId={member?.id ?? null}
      onRename={(id, name) => update(id, { name })}
    />
  )
}
