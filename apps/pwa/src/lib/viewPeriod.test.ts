import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AWAY_LIMIT_MS, trackPresence, ViewPeriodStore } from './viewPeriod'

function chosen(store = new ViewPeriodStore()) {
  store.setPeriod('monthly')
  store.setSpendingRange('calendar-month')
  return store
}

describe('ViewPeriodStore', () => {
  it('starts on the pay cycle and follows it until the member picks a period', () => {
    let payCycle: 'weekly' | 'fortnightly' = 'fortnightly'
    const store = new ViewPeriodStore(() => payCycle)
    expect(store.period()).toBe('fortnightly')
    expect(store.spendingRange()).toBe('pay-cycle')
    payCycle = 'weekly'
    expect(store.period()).toBe('weekly')
    expect(store.spendingPeriod()).toBe('weekly')
  })

  it('keeps the view period and the spending range apart', () => {
    const store = new ViewPeriodStore()
    store.setPeriod('weekly')
    expect(store.spendingPeriod()).toBe('fortnightly')
    store.setSpendingRange('calendar-month')
    expect(store.period()).toBe('weekly')
    expect(store.spendingPeriod()).toBe('monthly')
  })

  it('returns both choices to the pay cycle on reset, telling its listeners', () => {
    const store = chosen()
    const listener = vi.fn()
    store.subscribe(listener)
    store.reset()
    expect(store.period()).toBe('fortnightly')
    expect(store.spendingRange()).toBe('pay-cycle')
    expect(listener).toHaveBeenCalledOnce()
  })

  it('resets on returning after exactly the limit, not a moment sooner', () => {
    const store = chosen()
    store.present(0)
    store.present(AWAY_LIMIT_MS - 1)
    expect(store.period()).toBe('monthly')
    store.present(2 * AWAY_LIMIT_MS - 1)
    expect(store.period()).toBe('fortnightly')
    expect(store.spendingRange()).toBe('pay-cycle')
  })
})

describe('trackPresence', () => {
  let visibility: DocumentVisibilityState
  let clock: number
  let stop: () => void
  let store: ViewPeriodStore

  function show(state: DocumentVisibilityState) {
    visibility = state
    document.dispatchEvent(new Event('visibilitychange'))
  }

  beforeEach(() => {
    vi.useFakeTimers()
    visibility = 'visible'
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
    clock = 1_000_000
    store = chosen()
    stop = trackPresence(store, () => clock)
  })

  afterEach(() => {
    stop()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('keeps the choice through a short absence and resets it after a long one', () => {
    show('hidden')
    clock += AWAY_LIMIT_MS - 1
    show('visible')
    expect(store.period()).toBe('monthly')
    show('hidden')
    clock += AWAY_LIMIT_MS
    show('visible')
    expect(store.period()).toBe('fortnightly')
  })

  it('counts hidden time while background timers keep running', () => {
    show('hidden')
    for (let minute = 0; minute < 30; minute++) {
      clock += 60_000
      vi.advanceTimersByTime(60_000)
    }
    show('visible')
    expect(store.period()).toBe('fortnightly')
  })

  it('keeps the choice however long the page stays visible', () => {
    for (let minute = 0; minute < 90; minute++) {
      clock += 60_000
      vi.advanceTimersByTime(60_000)
    }
    window.dispatchEvent(new Event('focus'))
    expect(store.period()).toBe('monthly')
  })

  it('resets once a computer that slept with the page visible wakes', () => {
    clock += AWAY_LIMIT_MS
    vi.advanceTimersByTime(60_000)
    expect(store.period()).toBe('fortnightly')
  })

  it('resets on a back-forward cache restore after a long absence', () => {
    show('hidden')
    clock += AWAY_LIMIT_MS
    window.dispatchEvent(new Event('pageshow'))
    expect(store.period()).toBe('fortnightly')
  })
})
