import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AWAY_LIMIT_MS, rangeNoun, trackPresence, ViewPeriodStore } from './viewPeriod'

function chosen(store = new ViewPeriodStore()) {
  store.setPeriod('monthly')
  store.setSpendingRange('calendar-month')
  return store
}

describe('ViewPeriodStore', () => {
  it('starts on the pay cycle it follows until the member picks a period', () => {
    const store = new ViewPeriodStore()
    const listener = vi.fn()
    store.subscribe(listener)
    expect(store.period()).toBe('fortnightly')
    expect(store.spendingRange()).toBe('pay-cycle')
    const stop = store.follow(() => 'weekly')
    expect(listener).toHaveBeenCalledOnce()
    expect(store.period()).toBe('weekly')
    store.setPeriod('monthly')
    expect(store.period()).toBe('monthly')
    store.reset()
    expect(store.period()).toBe('weekly')
    stop()
    expect(store.period()).toBe('fortnightly')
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

describe('rangeNoun', () => {
  it('names a span of each range on each pay cycle', () => {
    expect(rangeNoun('pay-cycle', 'weekly')).toBe('week')
    expect(rangeNoun('pay-cycle', 'fortnightly')).toBe('fortnight')
    expect(rangeNoun('pay-cycle', 'monthly')).toBe('pay month')
    expect(rangeNoun('calendar-month', 'monthly')).toBe('calendar month')
  })
})
