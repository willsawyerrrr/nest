import { FormError } from '../components/FormError'
import { LoadingScreen } from '../components/LoadingScreen'
import { PayeesScreen } from '../components/PayeesScreen'
import { usePayeeSetup } from '../hooks/usePayeeSetup'

/** `/transactions/payees`: where each payee's spending counts, sent somewhere as a rule. */
export function PayeesSection() {
  const payees = usePayeeSetup()
  if (payees.failed) {
    return <FormError>Could not load spending by payee. Please try again.</FormError>
  }
  if (payees.presentation === null) {
    return <LoadingScreen />
  }
  return (
    <PayeesScreen
      presentation={payees.presentation}
      onSend={payees.send}
      onDismiss={payees.dismiss}
    />
  )
}
