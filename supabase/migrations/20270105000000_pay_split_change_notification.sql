-- Notify members when a dated budget change alters their pay splits.
--
-- notify-eval compares the splits recommended for the household's next pay with
-- the last pay's, and leaves out an account already confirmed at its new amount.

alter type public.notification_trigger add value 'pay_split_change';

comment on column public.notification_log.dedupe_key is 'What makes a notification "the same one" for its trigger: buffer -> financial year (re-notify after 14 days); goal -> `<goal_id>:<target_date>`; temporary item -> `<item_id>`; FY boundary -> `<financial_year>`; gift purchase and gift candidate -> the purchase or transaction id; Up disconnection -> `<member_id>:<failed_at>`; transaction review -> the transaction id; low balance -> the account id, the row being deleted once the balance is back at the member''s threshold; pay split change -> `<next payday>:<dated changes>`.';

-- The evaluator reads which splits are already confirmed.
grant select on public.pay_split to service_role;
