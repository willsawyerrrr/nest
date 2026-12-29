-- Notify a member when a spending account's balance is low.
--
-- up-webhook checks the account's balance as each Up transaction lands, and
-- up-sync checks every Up spending account after its hourly poll. An individual
-- account notifies its owner and a joint account every member, each against
-- their own threshold.

-- `add value` cannot be used in the transaction that adds it; the check below
-- compares the trigger as text.
alter type public.notification_trigger add value 'account_balance_low';

comment on type public.notification_trigger is 'The conditions notifications are sent for: notify-eval checks the daily ones; up-sync and up-webhook send transaction_review as each Up transaction lands (notify-eval retrying it for two days) and account_balance_low as each one leaves a spending account low. transaction_review is opt-in; every other trigger is on until a member turns it off.';

alter table public.notification_preference
  add column threshold_cents bigint,
  add constraint notification_preference_threshold check (
    threshold_cents is null
    or (trigger::text = 'account_balance_low' and threshold_cents > 0)
  );

comment on column public.notification_preference.threshold_cents is 'For account_balance_low only: the balance, in cents, an account must fall below to notify the member. Null means the default of $100.00.';

comment on column public.notification_log.dedupe_key is 'What makes a notification "the same one" for its trigger: buffer -> financial year (re-notify after 14 days); goal -> `<goal_id>:<target_date>`; temporary item -> `<item_id>`; FY boundary -> `<financial_year>`; gift purchase and gift candidate -> the purchase or transaction id; Up disconnection -> `<member_id>:<failed_at>`; transaction review -> the transaction id; low balance -> the account id, the row being deleted once the balance is back at the member''s threshold.';

-- A recovered balance clears its log row, so the next fall notifies again.
grant delete on public.notification_log to service_role;
