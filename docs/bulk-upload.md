# Bulk upload

Deduction receipts, payslips, and trade documents are added from the **Add** card's
own file input, which takes one file or many (multi-select, or dropped on the
card). One file is read into the card's fields to check, as ever. Several are
handed to a queue: for deductions and payslips the card closes, leaving a review of
one draft per file above the list; for trades the review replaces the card's form.
No separate bulk input exists. No new tables, functions, or migrations: a file is stored and read as in
the single-file flows, and every draft is saved through the same RPC the single
form uses.

## Surfaces

| Surface        | Review panel             | One file becomes           | Saved by                          |
| -------------- | ------------------------ | -------------------------- | --------------------------------- |
| Deductions     | `DeductionReceiptImport` | one deduction draft        | `create_deduction_with_receipt`   |
| Payslips       | `PayslipImport`          | one payslip draft          | `upsert_payslip_with_lines`       |
| Investments    | `TradeDocumentReview`    | a draft per trade on it    | `create_trades_with_document`     |

A form opened inside a deduction group, and every edit form, takes a single file:
a payment belongs to its group and an edit targets one record, so neither hands
files to a batch. Replacing or adding the receipt of an existing deduction stays a
single-file control: it targets one record, so there is nothing to batch. Trade
documents are the only surface where one file yields several drafts.

The Add trade card holds its own `useTradeUploadQueue` and opens one file's single
trade in `TradeForm`. Several files, or one file holding several trades, hand that
same queue to `TradeDocumentReview` (`BulkUploadPanel` with the trade drafts'
`renderDraft`), in place of the form.

A deduction batch is read for one kind at a time (work expense, donation receipt,
tax agent invoice), the kind chosen on the Add deduction card before the files are
picked; it primes `deduction-extract` and is each draft's starting category, still editable per draft.
Each receipt is read for the member it was added to, so a draft other than a
donation also opens with its Group picker on the existing group the receipt
clearly belongs to, or None. To match one, the member's group names and their
payments' descriptions and dates are sent to Anthropic with the receipt.

## Receipts shared from other iOS apps

In the native iOS app, a PDF or image shared to Nest from another app (see
[`ios.md`](ios.md#share-extension)) joins the signed-in member's deduction queue
as though picked on the Add card (the native Deductions screen reads the App Group
inbox itself, and a sheet over the shell opens it when files are waiting): the member lands on Tax deductions and sees a
draft per file above the list. The kind is work expense, the Add card's default,
and each draft's category stays editable. Shared files never go to a co-member's
list, a form inside a group, or the payslip and trade queues. Files over 25 MB, or
that are neither PDF nor image, are turned away by the share sheet; files past the
20-open limit are left out with the usual message. A shared file is acknowledged
to the app once queued, so a file shared twice, or handed over twice, makes one
draft.

## Native app

The native Payslips and Investments screens run the same queue (`UploadQueue`,
`BulkUploadPanel` under `apps/ios/Nest/Screens/Uploads/`; see
[`native-screens.md`](native-screens.md#uploads)): one file is stored and read into the
Add card's form, several are handed to the queue and reviewed as drafts, each payslip
saved through `upsert_payslip_with_lines` under the id minted when the file was added,
and each trade through `create_trades_with_document` under the id minted for its draft. The limits, statuses, cleanup and retry rules are those below.

## The queue

`useUploadQueue` holds every file in a batch and drives it; `BulkUploadPanel` renders
the review. Each surface supplies its own `upload`, `discard`, `read`, and form
(`useDeductionReceiptQueue`, `usePayslipQueue`, `useTradeUploadQueue`). For
deductions and payslips the screen owns the queue, passes its `add` to the Add
card, and passes the queue to the review panel, which renders nothing until a file
is queued; the Add trade card owns its queue.

## The Add cards start on a prompt

The Add deduction and Add trade cards open on the file prompt alone (a receipt, or a
contract note), with one line saying the details are read for the member to check
and a secondary **Enter details manually**. The fields appear when the member
chooses to type, or once a file has been stored and read, prefilled for checking, or
could not be read or is an unsupported type, with the usual note. Once shown they
stay, so removing the file never hides what was typed or filled. A deduction form
opened inside a group starts on the same prompt, taking one receipt; a draft and
every edit form open on their fields.

- **Statuses**: queued, reading, ready, unsupported type, enter by hand, couldn't be
  read, saved. A file over 25 MB, or that fails to store, is "couldn't be read"
  without ever reaching the model.
- **Concurrency**: at most three files are stored and read at once; the next starts
  as one finishes. At most 20 files are open (not yet saved) per panel; the rest of
  an oversized pick is left out with a message.
- **Independence**: a file that fails, is unreadable, or is not the expected
  document never blocks the others. It can be retried (a stored file is not stored
  twice), removed, or turned into a blank draft to fill in by hand.
- **Unsupported types** (anything the model cannot read) are stored and attached
  with a blank draft, as for a single file; the model is not called.
- **Reading off**: `not_configured`, `out_of_credit`, and `key_rejected` (and their
  deduction/payslip equivalents) stop the queue. Files not yet read are marked
  couldn't-be-read with the function's fixed copy, which is shown once above the
  list. Adding files or retrying one starts the queue again.
- **Financial year**: each read sends the current financial year, so a yearless date
  resolves within it, exactly as for single files. A payslip's filing year is derived
  from its own dates.

## Review and saving

Each ready file is a card holding the surface's ordinary form, opened on what was
read. The form's own **Discard** (or **Save**) acts on that draft alone. A discarded
draft deletes its stored file unless a saved record references it.

**Save selected (n)** submits the selected cards' own forms one after another, with a
progress bar and then a summary ("Saved 4. 1 file needs another look"). Each form
validates itself: a draft that is not valid yet, or whose save fails, is not saved,
keeps its inline error, and is marked; the others still save. Saved files stay in the
list as "Saved" until **Done**. **Discard all** deletes every stored file no saved
record references.

## No duplicates on retry

Each file's id is minted when it is added and is the id of the record it becomes (the
deduction, the payslip, the trade document; each trade draft has its own). Saves are
keyed on those ids and idempotent, so a save retried after a network failure rewrites
the same row. A file already read is not read again by a retry; a file already
stored is not stored again. Trade drafts keep the existing warning for a likely
repeat of a saved trade. Deductions and payslips have no repeat warning: the same
document added twice makes two records, as adding it twice by hand would.

## Cleanup

Files are stored before they are read, so a file nobody saves would be litter. A
draft discarded, a file removed, a batch discarded, or a panel left (navigating away)
deletes its stored file unless a saved record references it. The delete is best
effort, and a closed tab runs none of it, as for a single file.
