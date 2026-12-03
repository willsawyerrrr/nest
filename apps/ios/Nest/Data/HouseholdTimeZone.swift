import SwiftUI

extension Household {
    /// The household's timezone (`households.timezone`), whose local day decides
    /// every date-only reading: which budget lines apply today, the day a spend
    /// rule applies from, a transaction's posting day. The device's when the
    /// identifier is unknown.
    var timeZone: TimeZone { TimeZone(identifier: timezone) ?? .current }

    /// The timezone of the first of `households` (RLS returns only the member's
    /// own); the device's until it loads.
    static func timeZone(of households: [Household]?) -> TimeZone {
        households?.first?.timeZone ?? .current
    }
}

extension NestData {
    /// `calendar` in the household's timezone, read from the cached household row
    /// when there is one, else the fetched row; `calendar` as given when neither
    /// is readable.
    func householdCalendar(_ calendar: Calendar) async -> Calendar {
        var calendar = calendar
        do {
            for try await snapshot in rows(Household.self) {
                if let household = snapshot.rows.first {
                    calendar.timeZone = household.timeZone
                    break
                }
            }
        } catch {}
        return calendar
    }

    /// The financial year containing `date`'s day in the household's timezone.
    func financialYear(containing date: Date) async -> Int {
        FinancialYear.containing(date, in: await householdCalendar(.current).timeZone)
    }
}

extension EnvironmentValues {
    /// The household's timezone, which dates a form's default of today; the
    /// device's until the household row loads.
    @Entry var householdTimeZone: TimeZone = .current
}

extension View {
    /// Reads the household's timezone from `data` into `householdTimeZone` for
    /// this view's subtree.
    func householdTimeZone(_ data: NestData = .live) -> some View {
        modifier(HouseholdTimeZoneReader(data: data))
    }
}

private struct HouseholdTimeZoneReader: ViewModifier {
    let data: NestData
    @State private var timeZone: TimeZone = .current

    func body(content: Content) -> some View {
        content
            .environment(\.householdTimeZone, timeZone)
            .task { timeZone = await data.householdCalendar(.current).timeZone }
    }
}
