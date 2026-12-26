-- The Temporary budget group.
--
-- The value is added on its own, ahead of the migration that uses it, because a
-- new enum value cannot be used until the transaction that added it has
-- committed.

alter type public.budget_group add value if not exists 'temporary' after 'discretionary';
