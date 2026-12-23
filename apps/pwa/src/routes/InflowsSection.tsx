import { InflowScreen } from '../components/InflowScreen'
import { LoadingScreen } from '../components/LoadingScreen'
import { PayCycleOffer } from '../components/PayCycleModal'
import { usePlanningMode } from '../components/PlanningModeProvider'
import { useInflows } from '../hooks/useInflows'
import { useMembers } from '../hooks/useMembers'
import { usePayCycle } from '../hooks/usePayCycle'
import type { InflowChange } from '../lib/payCycle'

export function InflowsSection() {
  const { members, loading: membersLoading } = useMembers()
  const inflows = useInflows()
  const payCycle = usePayCycle()
  const { active: planning } = usePlanningMode()

  if (membersLoading || inflows.loading || !members) {
    return <LoadingScreen />
  }

  // A draft held in planning mode offers nothing until the plan is saved.
  const offerFor = (change: InflowChange) => {
    if (!planning) payCycle.offerFor([change])
  }

  return (
    <>
      <InflowScreen
        members={members}
        inflows={inflows.inflows ?? []}
        onCreateInflow={async (input) => {
          await inflows.create(input)
          offerFor({ inflow: input })
        }}
        onUpdateInflow={async (id, input) => {
          const previous = inflows.baselineInflows?.find((inflow) => inflow.id === id)
          await inflows.update(id, input)
          offerFor({ inflow: input, previous })
        }}
        onDeleteInflow={inflows.remove}
      />
      <PayCycleOffer payCycle={payCycle} />
    </>
  )
}
