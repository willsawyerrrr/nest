import { useLayoutEffect, useState } from 'react'
import { localIsoDate, nextPay, type NextPay, type PayCycle, type PlanPeriod } from '@nest/plan'
import { useHouseholdId, useHouseholdTimeZone } from '../components/HouseholdProvider'
import {
  cadenceOn,
  cycleOn,
  nextPayday,
  pendingCycle,
  switchFor,
  type InflowChange,
  type PayCycleSwitch,
} from '../lib/payCycle'
import { supabase } from '../lib/supabase'
import { viewPeriod } from '../lib/viewPeriod'
import { useHouseholdQuery } from './useCollection'
import { useInflows } from './useInflows'
import { useNow } from './useNow'

/** The household's stored pay cycles, in force and to come. */
export function usePayCycles() {
  const householdId = useHouseholdId()
  return useHouseholdQuery(['household_pay_cycle', householdId], async () => {
    const { data, error } = await supabase
      .from('household_pay_cycle')
      .select('valid_from, cadence, payday_anchor')
    if (error) throw error
    // The table holds only weekly, fortnightly and monthly.
    return data as PayCycle[]
  })
}

/** The household's pay cycle, and the ways to change it. */
export interface UsePayCycleResult {
  /** Whether the stored cycle has loaded. */
  loaded: boolean
  /** The household's local day. */
  today: string
  /** The cadence in force; fortnightly until it loads. */
  cadence: PlanPeriod
  /** The first payday after today; null while the household has confirmed none. */
  nextPayday: string | null
  /** The next pay, today included, whose plan the pay splits are for; null until the cycle and inflows load. */
  nextPay: NextPay | null
  /** The change still to come. */
  pending: PayCycle | null
  /** Moves the household to `cadence`, stepping from `payday`: from that day when it is still to come, else from today. */
  change: (cadence: PlanPeriod, payday: string) => Promise<void>
  /** Cancels the change still to come, keeping the cycle in force. */
  cancelPending: () => Promise<void>
  /** The switch of pay cycle the last saved inflows call for. */
  offer: PayCycleSwitch | null
  /** Works out the one switch, if any, to offer for inflows just saved. */
  offerFor: (changes: InflowChange[]) => void
  dismissOffer: () => void
}

export function usePayCycle(): UsePayCycleResult {
  const today = localIsoDate(useNow(), useHouseholdTimeZone())
  const { data, reload } = usePayCycles()
  const { baselineInflows } = useInflows()
  const cycles = data ?? []
  const [changes, setChanges] = useState<InflowChange[] | null>(null)
  const [offer, setOffer] = useState<PayCycleSwitch | null>(null)
  // Settled once, when the cycle is known, so accepting it cannot raise another.
  if (changes && data) {
    setChanges(null)
    setOffer(switchFor(changes, data, today))
  }

  /** Sets the cycle from local day `from`, or today without one. */
  const set = async (cadence: PlanPeriod, payday: string | null, from: string | null) => {
    const { error } = await supabase.rpc('set_household_pay_cycle', {
      p_cadence: cadence,
      ...(payday !== null && { p_payday_anchor: payday }),
      ...(from !== null && { p_from: from }),
    })
    if (error) throw error
    await reload()
  }

  return {
    loaded: data !== undefined,
    today,
    cadence: cadenceOn(cycles, today),
    nextPayday: nextPayday(cycles, baselineInflows ?? [], today),
    nextPay: data && baselineInflows ? nextPay(data, baselineInflows, today) : null,
    pending: pendingCycle(cycles, today),
    change: (cadence, payday) => set(cadence, payday, payday > today ? payday : null),
    cancelPending: () =>
      set(cadenceOn(cycles, today), cycleOn(cycles, today)?.payday_anchor ?? null, null),
    offer,
    offerFor: setChanges,
    dismissOffer: () => setOffer(null),
  }
}

/** Starts the plan's view period on the household's pay cycle while mounted. */
export function useViewPeriodFollowsPayCycle(): void {
  const timeZone = useHouseholdTimeZone()
  const { data: cycles } = usePayCycles()
  useLayoutEffect(() => {
    if (!cycles) return
    return viewPeriod.follow(() => cadenceOn(cycles, localIsoDate(new Date(), timeZone)))
  }, [cycles, timeZone])
}
