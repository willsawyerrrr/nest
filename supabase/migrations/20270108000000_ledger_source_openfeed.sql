-- openfeed syncs bank accounts and balances as a ledger source, alongside Up
-- and Redbark. A newly added enum value cannot be referenced in the transaction
-- that adds it, so every migration naming 'openfeed' is its own, later file.

alter type public.ledger_source add value if not exists 'openfeed';
