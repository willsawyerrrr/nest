import Foundation
import Observation
import SwiftUI

/// Which backfilled transactions to mark reviewed.
enum BackfillScope: String, CaseIterable, Sendable {
    case all, until, since

    var label: String {
        switch self {
        case .all: "All"
        case .until: "Up to"
        case .since: "Since"
        }
    }
}

/// The backfilled transactions a range holds, and the days they were made
/// (`backfill_review_offer`'s row; the days are null when it holds none).
struct BackfillOffer: Codable, Sendable, Equatable {
    let transactions: Int
    let firstOn: String?
    let lastOn: String?

    enum CodingKeys: String, CodingKey {
        case transactions
        case firstOn = "first_on"
        case lastOn = "last_on"
    }
}

/// The offer's wording, as the PWA's `backfillReview.ts` has it.
enum BackfillCopy {
    static let title = "Mark older transactions reviewed?"
    static let keep = "Keep them to review"
    static let failure = "That didn't save. Try again."

    private static func number(_ count: Int) -> String {
        count.formatted(.number.locale(Locale(identifier: "en_AU")))
    }

    private static func transactions(_ count: Int) -> String {
        "\(number(count)) transaction\(count == 1 ? "" : "s")"
    }

    static func summary(_ offer: BackfillOffer) -> String {
        let first = InflowsPresentation.formatIsoDate(offer.firstOn ?? "")
        let last = InflowsPresentation.formatIsoDate(offer.lastOn ?? "")
        let days = first == last ? "from \(first)" : "from \(first) to \(last)"
        return
            "Syncing your Up history brought in \(transactions(offer.transactions)) to review, \(days). You can mark them reviewed without checking each one."
    }

    static func action(_ count: Int?) -> String {
        count.map { "Mark \(number($0)) reviewed" } ?? "Mark reviewed"
    }

    static func outcome(_ marked: Int) -> String { "Marked \(transactions(marked)) reviewed." }
}

/// The offer to mark a synced history reviewed in one go, once all of it has been
/// read, and the signed-in member's answer to it.
@MainActor @Observable
final class BackfillReviewModel {
    enum Answer { case mark, keep }

    /// Everything the member can mark reviewed; nil until read, or with nothing to offer.
    private(set) var offer: BackfillOffer?
    /// How many of them the chosen range holds; nil while it is being read.
    private(set) var selected: Int?
    private(set) var scope: BackfillScope = .all
    /// The day the range runs up to or since; nil for `.all`.
    private(set) var day: String?
    private(set) var busy: Answer?
    private(set) var failed = false
    /// How many the last answer marked, until dismissed.
    private(set) var marked: Int?

    private let data: NestData
    /// Counts the range reads begun, so only the latest publishes.
    private var reads = 0

    init(data: NestData) { self.data = data }

    /// Reads the offer and the chosen range. A failed read offers nothing.
    func load() async {
        let everything = try? await read(from: nil, to: nil)
        guard !Task.isCancelled else { return }
        offer = everything.flatMap { $0.transactions > 0 ? $0 : nil }
        await readSelected()
    }

    /// Changes the scope, starting its range at everything on offer.
    func choose(_ scope: BackfillScope) async {
        self.scope = scope
        day = scope == .until ? offer?.lastOn : scope == .since ? offer?.firstOn : nil
        await readSelected()
    }

    func pick(_ day: String) async {
        self.day = day
        await readSelected()
    }

    /// Closes the offer, marking the chosen range reviewed or keeping every
    /// transaction to review. Returns whether it saved.
    func answer(_ answer: Answer) async -> Bool {
        busy = answer
        failed = false
        defer { busy = nil }
        do {
            let count = try await data.call(
                "answer_backfill_review",
                params: AnswerParams(
                    markReviewed: answer == .mark, from: answer == .mark ? from : nil,
                    to: answer == .mark ? to : nil),
                invalidating: SpendReads.functions.union(["transactions"]), as: Int.self)
            marked = answer == .mark ? count : nil
            offer = nil
            scope = .all
            day = nil
            return true
        } catch {
            failed = true
            return false
        }
    }

    func dismissOutcome() { marked = nil }

    private var from: String? { scope == .since ? day : nil }
    private var to: String? { scope == .until ? day : nil }

    private func readSelected() async {
        reads += 1
        let current = reads
        guard let offer else {
            selected = nil
            return
        }
        guard scope != .all else {
            selected = offer.transactions
            return
        }
        selected = nil
        let count = try? await read(from: from, to: to)?.transactions
        if current == reads { selected = count }
    }

    private func read(from: String?, to: String?) async throws -> BackfillOffer? {
        var offer: BackfillOffer?
        for try await snapshot in data.rpcRows(
            "backfill_review_offer", params: RangeParams(from: from, to: to),
            as: BackfillOffer.self, cached: false)
        {
            offer = snapshot.rows.first
        }
        return offer
    }

    private struct RangeParams: Encodable, Sendable {
        let from: String?
        let to: String?

        enum CodingKeys: String, CodingKey {
            case from = "p_from"
            case to = "p_to"
        }
    }

    private struct AnswerParams: Encodable, Sendable {
        let markReviewed: Bool
        let from: String?
        let to: String?

        enum CodingKeys: String, CodingKey {
            case markReviewed = "p_mark_reviewed"
            case from = "p_from"
            case to = "p_to"
        }
    }
}

/// Offers to mark the transactions a synced Up history brought in reviewed: all
/// of them, or those made up to or since a day. Marking or keeping them closes
/// the offer until a later sync brings in more. Empty when there is nothing to
/// offer.
struct BackfillReviewOffer: View {
    let model: BackfillReviewModel
    /// Called once an answer has saved.
    let onAnswered: () async -> Void

    var body: some View {
        if let offer = model.offer {
            card(offer)
        } else if let marked = model.marked {
            outcome(marked)
        }
    }

    private func card(_ offer: BackfillOffer) -> some View {
        NestCard(padding: NestSpacing.md) {
            VStack(alignment: .leading, spacing: NestSpacing.sm) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(BackfillCopy.title).font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(NestColor.text)
                    Text(BackfillCopy.summary(offer)).font(.system(size: 14))
                        .foregroundStyle(NestColor.dimmedText)
                        .fixedSize(horizontal: false, vertical: true)
                }
                VStack(alignment: .leading, spacing: NestSpacing.sm) {
                    SegmentedInput(
                        options: BackfillScope.allCases.map { ($0, $0.label) },
                        selection: Binding(
                            get: { model.scope }, set: { choose($0) }))
                    if model.scope != .all {
                        IsoDateField(
                            label: model.scope == .until ? "Last day to mark" : "First day to mark",
                            clearable: false,
                            iso: Binding(
                                get: { model.day },
                                set: { pick($0) }))
                    }
                }
                .frame(maxWidth: 360, alignment: .leading)
                .disabled(model.busy != nil)
                if model.failed { FormError(message: BackfillCopy.failure) }
                HStack(spacing: FormMetric.xs) {
                    button(BackfillCopy.action(model.selected), for: .mark, style: .primary)
                        .disabled(model.busy != nil || (model.selected ?? 0) == 0)
                    button(BackfillCopy.keep, for: .keep, style: .outline)
                        .disabled(model.busy != nil)
                }
            }
        }
    }

    private func button(
        _ title: String, for answer: BackfillReviewModel.Answer, style: ReviewButtonStyle.Kind
    ) -> some View {
        Button {
            Task { await submit(answer) }
        } label: {
            HStack(spacing: 4) {
                if model.busy == answer { ProgressView().controlSize(.small) }
                Text(title)
            }
        }
        .buttonStyle(ReviewButtonStyle(kind: style))
    }

    private func choose(_ scope: BackfillScope) {
        Task { await model.choose(scope) }
    }

    private func pick(_ day: String?) {
        guard let day else { return }
        Task { await model.pick(day) }
    }

    private func submit(_ answer: BackfillReviewModel.Answer) async {
        guard await model.answer(answer) else { return }
        await onAnswered()
    }

    private func outcome(_ marked: Int) -> some View {
        HStack(spacing: NestSpacing.xs) {
            Text(BackfillCopy.outcome(marked)).font(.system(size: 14))
                .foregroundStyle(NestColor.positive)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button {
                model.dismissOutcome()
            } label: {
                Image(systemName: "xmark").font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(NestColor.positive).frame(width: 24, height: 24)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Close")
        }
        .padding(FormMetric.xs)
        .background(
            NestColor.positive.opacity(0.12),
            in: RoundedRectangle(cornerRadius: NestRadius.md, style: .continuous))
    }
}
