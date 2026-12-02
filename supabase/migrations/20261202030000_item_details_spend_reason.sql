-- The `item_details` resolution reason: spend placed by a budget item's own
-- details (its implicit rule).
--
-- The value is added on its own, ahead of the migration that resolves with it,
-- because a new enum value cannot be used until the transaction that added it
-- has committed.

alter type public.spend_resolution_reason add value if not exists 'item_details' after 'rule';
