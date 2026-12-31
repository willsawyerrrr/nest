-- Assertions for backfill_review_offer and answer_backfill_review, which mark
-- backfilled transactions reviewed in one go.
--
-- The offer covers the unreviewed, categorisable Up transactions the caller can
-- see that Nest first saw over 48 hours after they were made, excluding any
-- flagged with the wrong category. It is empty while a connected account the
-- caller can see still has history to read, closes for the caller alone once
-- answered, and reopens for transactions first seen since.
--
-- Any failed assertion aborts the script (psql ON_ERROR_STOP). Wrapped in a
-- transaction and rolled back.

\set ON_ERROR_STOP on
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '81300000-0000-0000-0000-000000000001', 'authenticated', 'authenticated', 'backfill-alice@example.com'),
  ('00000000-0000-0000-0000-000000000000', '81300000-0000-0000-0000-000000000002', 'authenticated', 'authenticated', 'backfill-bob@example.com'),
  ('00000000-0000-0000-0000-000000000000', '81300000-0000-0000-0000-000000000003', 'authenticated', 'authenticated', 'backfill-carol@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"81300000-0000-0000-0000-000000000001","email":"backfill-alice@example.com"}', true);
select public.create_household('Backfill Household', 'Alice') as hid \gset
select id as amid from public.members where household_id = :'hid'::uuid \gset
select set_config('bf.amid', :'amid', false);
select invite_code as code from public.create_invite_code() \gset

select set_config('request.jwt.claims', '{"sub":"81300000-0000-0000-0000-000000000002","email":"backfill-bob@example.com"}', true);
select public.join_household(:'code', 'Bob');
select id as bmid from public.members where household_id = :'hid'::uuid and id <> :'amid'::uuid \gset

select set_config('request.jwt.claims', '{"sub":"81300000-0000-0000-0000-000000000003","email":"backfill-carol@example.com"}', true);
select public.create_household('Carol Household', 'Carol');

reset role;

update public.members set up_connected_at = now() where id = :'amid'::uuid;

insert into public.accounts (household_id, owner_member_id, name, type, source, external_id, ledger_caught_up) values
  (:'hid', null, 'Joint', 'transaction', 'up', 'bf-joint', true),
  (:'hid', :'amid', 'Alice''s Spending', 'transaction', 'up', 'bf-alice', false),
  (:'hid', :'bmid', 'Bob''s Spending', 'transaction', 'up', 'bf-bob', false);

-- Payments at Sydney's midnight on 1 July 2024 and either side of it, first seen
-- an hour ago, beside ones the offer leaves out.
insert into public.transactions
  (household_id, account_id, member_id, posted_at, created_at, amount_cents, description, kind,
   source, external_id, is_categorizable, notes, reviewed_at, category_flagged_wrong_at)
select :'hid', a.id, a.owner_member_id, v.posted_at, v.created_at, -10_00, v.id, 'expense',
  'up', v.id, v.categorizable, v.note, v.reviewed_at, v.flagged_at
from (values
  ('bf-old', 'bf-alice', timestamptz '2020-03-10 12:00+10', now() - interval '1 hour', true, 'Kept', null::timestamptz, null::timestamptz),
  ('bf-june', 'bf-alice', timestamptz '2024-06-30 23:59+10', now() - interval '1 hour', true, null, null, null),
  ('bf-july', 'bf-joint', timestamptz '2024-07-01 00:00+10', now() - interval '1 hour', true, null, null, null),
  ('bf-fresh', 'bf-alice', now() - interval '49 hours', now() - interval '1 hour', true, null, null, null),
  ('bf-transfer', 'bf-alice', timestamptz '2020-03-10 12:00+10', now() - interval '1 hour', false, null, null, null),
  ('bf-reviewed', 'bf-alice', timestamptz '2020-03-10 12:00+10', now() - interval '1 hour', true, null, timestamptz '2021-01-01', null),
  ('bf-flagged', 'bf-alice', timestamptz '2020-03-10 12:00+10', now() - interval '1 hour', true, null, null, now()),
  ('bf-bobs', 'bf-bob', timestamptz '2020-03-10 12:00+10', now() - interval '1 hour', true, null, null, null)
) as v (id, account, posted_at, created_at, categorizable, note, reviewed_at, flagged_at)
join public.accounts a on a.external_id = v.account and a.household_id = :'hid'::uuid;

-- ── Nothing is offered until the history has all been read ────────────────────

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"81300000-0000-0000-0000-000000000001","email":"backfill-alice@example.com"}', true);
do $$ begin
  assert (select transactions = 0 and first_on is null from public.backfill_review_offer()),
    'an account still reading its history holds the offer back';
end $$;

reset role;
update public.accounts set ledger_caught_up = true, ledger_resync_pending = true where external_id = 'bf-alice';
set local role authenticated;
do $$ begin
  assert (select transactions = 0 from public.backfill_review_offer()), 'so does one awaiting a resync';
end $$;

reset role;
update public.accounts set ledger_resync_pending = false where external_id = 'bf-alice';

-- ── The offer: the caller's own and joint backfilled transactions ─────────────

set local role authenticated;
do $$ begin
  assert (select transactions = 3 and first_on = date '2020-03-10' and last_on = date '2024-07-01'
    from public.backfill_review_offer()), 'Alice is offered her own and the joint backfilled payments';
  assert (select transactions = 2 from public.backfill_review_offer(null, date '2024-06-30')),
    'the last day is inclusive, on the household''s calendar';
  assert (select transactions = 1 from public.backfill_review_offer(date '2024-07-01')),
    'so is the first day';
end $$;

select set_config('request.jwt.claims', '{"sub":"81300000-0000-0000-0000-000000000003","email":"backfill-carol@example.com"}', true);
do $$ begin
  assert (select transactions = 0 from public.backfill_review_offer()), 'another household is offered nothing';
  assert public.answer_backfill_review(true) = 0, 'and marks nothing';
end $$;

-- ── Bob keeps his; Alice marks up to a date ───────────────────────────────────

select set_config('request.jwt.claims', '{"sub":"81300000-0000-0000-0000-000000000002","email":"backfill-bob@example.com"}', true);
do $$ begin
  assert (select transactions = 2 from public.backfill_review_offer()),
    'an account whose owner is not connected holds nothing back';
  assert public.answer_backfill_review(false) = 0, 'declining marks nothing';
  assert (select transactions = 0 from public.backfill_review_offer()), 'and closes Bob''s offer';
end $$;

select set_config('request.jwt.claims', '{"sub":"81300000-0000-0000-0000-000000000001","email":"backfill-alice@example.com"}', true);
do $$ begin
  assert (select transactions = 3 from public.backfill_review_offer()), 'Alice''s stays open';
  assert public.answer_backfill_review(true, null, date '2024-06-30') = 2, 'marks the payments in range';
  assert (select transactions = 0 from public.backfill_review_offer()), 'answering closes the offer';
end $$;

reset role;
do $$ begin
  assert (select array_agg(external_id order by external_id) = array['bf-june', 'bf-old']
    from public.transactions
    where external_id like 'bf-%' and reviewed_by_member_id = current_setting('bf.amid')::uuid),
    'only the payments in range are reviewed, by Alice';
  assert (select notes = 'Kept' from public.transactions where external_id = 'bf-old'), 'keeping their notes';
  assert (select count(*) = 5 from public.transactions where external_id like 'bf-%' and reviewed_at is null),
    'the rest stay to review';
end $$;

-- ── A later backfill is offered on its own ────────────────────────────────────

update public.members set backfill_review_answered_at = now() - interval '30 minutes' where id = :'amid'::uuid;
insert into public.transactions
  (household_id, account_id, posted_at, amount_cents, description, kind, source, external_id, is_categorizable)
  select :'hid', id, timestamptz '2018-01-05 12:00+10', -10_00, 'Older', 'expense', 'up', 'bf-older', true
  from public.accounts where external_id = 'bf-joint' and household_id = :'hid'::uuid;

set local role authenticated;
do $$ begin
  assert (select transactions = 1 and first_on = date '2018-01-05' from public.backfill_review_offer()),
    'only what landed since the answer is offered';
end $$;

-- ── Access ───────────────────────────────────────────────────────────────────

do $$ begin
  update public.members set backfill_review_answered_at = null;
  raise exception 'a client must not write the answer';
exception when insufficient_privilege then null;
end $$;

reset role;
do $$ begin
  assert not has_function_privilege('anon', 'public.backfill_review_offer(date, date)', 'execute'),
    'anon must not execute backfill_review_offer';
  assert not has_function_privilege('anon', 'public.answer_backfill_review(boolean, date, date)', 'execute'),
    'anon must not execute answer_backfill_review';
  assert not has_function_privilege('authenticated', 'public.backfilled_transactions_to_review()', 'execute'),
    'clients must not execute backfilled_transactions_to_review';
end $$;

rollback;
