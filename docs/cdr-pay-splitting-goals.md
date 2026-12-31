# CDR-sourced accounts in pay splits and savings goals

Once a non-Up bank account exists in `accounts`/`account_balance`, it is
usable everywhere the **Splits** tab and **Savings goals** already read those
tables, with no schema change. The same holds for an account synced
through [openfeed](openfeed-ingestion.md).

## The ledger is source-blind end to end

`docs/pay-splits.md` and `docs/budget-and-savings.md` both describe
`budget_line.destination_account_id`, `pay_split`, and
`savings_goal.linked_account_id` as referencing `accounts (id, household_id)`
with no source predicate anywhere — the composite FKs, RLS, and the pure
`@nest/plan` functions (`resolveDestinationAccountId`, `assignmentsByAccount`,
`paySplitNeedsUpdate`) are all keyed on an account id, not on `source`. The
frontend matches this: `apps/pwa/src/hooks/useSavers.ts` and
`apps/pwa/src/components/SplitsScreen.tsx`'s `isSaver()` both key on `type =
'savings'` and exclude only `source = 'manual'` (`.neq('source', 'manual')`),
so a synced savings account from any source is a saver, and a new source needs no further edit at either call site.

`GoalForm`'s saver picker, `GoalList`'s "From synced saver …" caption, and
`SplitsScreen`'s recommendation grouping all read from that one filter, so any
synced savings account appears everywhere an Up saver does. UI
copy throughout — "Synced saver" / "From synced saver …" / "Deleted at
source" in `GoalForm.tsx`, `GoalList.tsx`, `BudgetLineForm.tsx`,
`DerivedBudgetLineForm.tsx`, and `SplitsScreen.tsx` — names the source
generically rather than naming Up.

## Pay-split destinations and goal linking need no source-specific code

The budget-line "Funded from" picker reads `account_directory` with no source
filter (`docs/pay-splits.md`), and `set_household_pay_account` checks only
`type = 'transaction'`, not source. A synced everyday account at
another bank is a selectable destination — and a selectable pay account — the
moment its row lands in `accounts`, exactly as a second Up account is.

`savings_goal.linked_account_id` is source-blind at the DB layer, so
`GoalForm`'s saver field offers any synced saver with no
schema change. A goal linked to one is only as fresh as its source's last sync.

## What CDR does not unlock: pushing the split

CDR's banking designation is read access to account/balance/transaction data;
it does not include payment or standing-instruction initiation. Confirming a pay split into a CDR-sourced account
stays exactly the manual step it already is for Up: the household types the
recommended amount into that bank's own app, then hits Confirm here.
`pay_split`'s "source-agnostic, no API can push it" framing in
`docs/pay-splits.md` was written for Up's read-only API and holds unchanged
for every bank a CDR aggregator reaches.
