import Foundation
import OpenTelemetryApi

/// The app's one `Engine`, created on first use. A failure to load the bundle is
/// reported to the screen as an unknown error.
enum ScreenEngine {
    static let shared = Task { try Engine() }

    static func summarise(_ input: SummaryInput) async throws -> BudgetSummary {
        do { return try await shared.value.summariseHousehold(input) } catch {
            throw failed(error)
        }
    }

    static func cashFlow(_ input: SummaryInput, period: PlanPeriod) async throws -> CashFlowGraphs {
        do { return try await shared.value.cashFlow(CashFlowInput(input, period: period)) } catch { throw failed(error) }
    }

    static func sankeyLayout(_ input: SankeyLayoutInput) async throws -> SankeyChartLayout {
        do { return try await shared.value.sankeyLayout(input) } catch { throw failed(error) }
    }

    static func summariseBreakdowns(_ input: BreakdownsInput) async throws -> BreakdownRollups {
        do { return try await shared.value.summariseBreakdowns(input) } catch {
            throw failed(error)
        }
    }

    static func budgetOverview(_ input: BudgetOverviewInput) async throws -> BudgetOverview {
        do { return try await shared.value.budgetOverview(input) } catch {
            throw failed(error)
        }
    }

    static func payCyclePeriod(_ input: PayCyclePeriodInput) async throws -> PayCyclePeriod {
        do { return try await shared.value.payCyclePeriod(input) } catch { throw failed(error) }
    }

    static func nextPay(_ input: NextPayInput) async throws -> NextPay {
        do { return try await shared.value.nextPay(input) } catch { throw failed(error) }
    }

    static func payCycleOffer(_ input: PayCycleOfferInput) async throws -> PayCycleOffer {
        do { return try await shared.value.payCycleOffer(input) } catch { throw failed(error) }
    }

    static func projectGoalQueue(_ input: GoalQueueInput) async throws -> GoalQueueProjection {
        do { return try await shared.value.projectGoalQueue(input) } catch {
            throw failed(error)
        }
    }

    static func taxScreen(_ input: TaxScreenInput) async throws -> TaxScreenFigures {
        do { return try await shared.value.taxScreen(input) } catch { throw failed(error) }
    }

    static func salarySacrifice(_ input: SalarySacrificeInput) async throws
        -> SalarySacrificeResult
    {
        do { return try await shared.value.salarySacrifice(input) } catch {
            throw failed(error)
        }
    }

    static func mlsWhatIf(_ input: DependentChildrenInput) async throws -> FamilyMlsFigures {
        do { return try await shared.value.mlsWhatIf(input) } catch { throw failed(error) }
    }

    static func householdYear(_ input: DependentChildrenInput) async throws
        -> HouseholdYearFigures
    {
        do { return try await shared.value.householdYear(input) } catch {
            throw failed(error)
        }
    }

    static func summariseInflows(_ input: InflowsInput) async throws -> InflowFortnightlies {
        do { return try await shared.value.summariseInflows(input) } catch {
            throw failed(error)
        }
    }

    static func previewInflowDraft(_ input: InflowDraftInput) async throws -> InflowDraftPreview {
        do { return try await shared.value.previewInflowDraft(input) } catch {
            throw failed(error)
        }
    }

    static func paySplitRoutes(_ input: PaySplitRoutesInput) async throws -> PaySplitRoutes {
        do { return try await shared.value.paySplitRoutes(input) } catch { throw failed(error) }
    }

    static func payslipsOverview(_ input: PayslipsInput) async throws -> PayslipsOverview {
        do { return try await shared.value.payslipsOverview(input) } catch {
            throw failed(error)
        }
    }
    static func deductionFigures(_ input: DeductionFiguresInput) async throws -> DeductionFigures {
        do { return try await shared.value.deductionFigures(input) } catch {
            throw failed(error)
        }
    }

    static func financialYearOptions() async throws -> FinancialYearOptions {
        do { return try await shared.value.financialYearOptions() } catch {
            throw failed(error)
        }
    }

    /// The Deductions form's figures; a failed engine call leaves them at zero.
    static func figures(_ input: DeductionFiguresInput) async -> DeductionFigures {
        (try? await deductionFigures(input)) ?? .zero
    }

    static func summariseEquity(_ input: EquityInput) async throws -> [GrantFigures] {
        do { return try await shared.value.summariseEquity(input) } catch {
            throw failed(error)
        }
    }

    static func summariseSuper(_ input: SuperInput) async throws -> SuperSummary {
        do { return try await shared.value.summariseSuper(input) } catch {
            throw failed(error)
        }
    }

    static func netWorth(_ input: NetWorthInput) async throws -> NetWorthOutcome {
        do { return try await shared.value.netWorth(input) } catch {
            throw failed(error)
        }
    }

    static func projectSuper(_ input: SuperProjectionsInput) async throws -> [SuperProjection?] {
        do { return try await shared.value.projectSuper(input) } catch {
            throw failed(error)
        }
    }

    static func portfolio(_ input: PortfolioInput) async throws -> Portfolio {
        do { return try await shared.value.portfolio(input) } catch { throw failed(error) }
    }

    static func tradeFigures(_ input: TradeFiguresInput) async throws -> TradeFigures {
        do { return try await shared.value.tradeFigures(input) } catch { throw failed(error) }
    }

    /// Logs a failed engine call by its function and failure kind (never a message, which may
    /// quote the household's figures) and maps it to the screen's unknown error.
    private static func failed(_ error: any Error, function: String = #function) -> NestError {
        let kind: String =
            switch error {
            case Engine.Failure.bundleMissing: "bundle_missing"
            case Engine.Failure.contextUnavailable: "context_unavailable"
            case Engine.Failure.scriptFailed: "script_failed"
            case Engine.Failure.entryMissing: "entry_missing"
            case Engine.Failure.callFailed: "call_failed"
            default: String(reflecting: type(of: error))
            }
        Log(category: "engine").error(
            "Engine call failed", attributes: [
                "engine.function": .string(function),
                "engine.failure": .string(kind),
            ])
        return NestError(.unknown)
    }
}
