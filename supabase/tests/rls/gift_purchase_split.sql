-- Assertions for split gift purchases: one card payment across several gifts.
--
-- The portions of a linked payment are the purchases sharing its transaction,
-- and they add up to it (`gift_purchase_transaction_total`, checked at commit,
-- here forced with `set constraints ... immediate`). `split_gift_purchase`
-- replaces a purchase's split under the caller's RLS. Privacy holds per portion:
-- a member never reads their own portion, nor the payment behind it, while the
-- payment's other portions stay visible to them. A held payment settling at a new
-- amount re-prices its portions proportionally.
--
-- Any failed assertion aborts the script (psql ON_ERROR_STOP). Wrapped in a
-- transaction and rolled back.

\set ON_ERROR_STOP on
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '93100000-0000-0000-0000-000000000001', 'authenticated', 'authenticated', 'split-alice@example.com'),
  ('00000000-0000-0000-0000-000000000000', '93100000-0000-0000-0000-000000000002', 'authenticated', 'authenticated', 'split-bob@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"93100000-0000-0000-0000-000000000001","email":"split-alice@example.com"}', true);
select public.create_household('Split House', 'Alice') as hid \gset
select set_config('test.hid', :'hid', false);
select invite_code as code from public.create_invite_code() \gset
select set_config('request.jwt.claims', '{"sub":"93100000-0000-0000-0000-000000000002","email":"split-bob@example.com"}', true);
select public.join_household(:'code', 'Bob');

select set_config('request.jwt.claims', '{"sub":"93100000-0000-0000-0000-000000000001","email":"split-alice@example.com"}', true);
select id as bob_mid from public.members
  where household_id = :'hid' and user_id = '93100000-0000-0000-0000-000000000002' \gset
select id as bob_recipient from public.gift_recipient where member_id = :'bob_mid' \gset
select set_config('test.bob_recipient', :'bob_recipient', false);

insert into public.accounts (household_id, name, source, external_id)
  values (:'hid', 'Joint Everyday', 'up', 'split-joint') returning id as joint \gset
select set_config('test.joint', :'joint', false);

insert into public.gift_recipient (household_id, name) values (:'hid', 'Mum') returning id as mum \gset
insert into public.gift_occasion (household_id, name) values (:'hid', 'Christmas') returning id as xmas \gset
insert into public.gift_occasion (household_id, name) values (:'hid', 'Birthday') returning id as bday \gset
insert into public.gift_budget (household_id, recipient_id, occasion_id, budgeted_amount_cents)
  values (:'hid', :'mum', :'xmas', 100_00) returning id as mum_xmas \gset
select set_config('test.mum_xmas', :'mum_xmas', false);
insert into public.gift_budget (household_id, recipient_id, occasion_id, budgeted_amount_cents)
  values (:'hid', :'mum', :'bday', 100_00) returning id as mum_bday \gset
select set_config('test.mum_bday', :'mum_bday', false);
insert into public.gift_budget (household_id, recipient_id, occasion_id, budgeted_amount_cents)
  values (:'hid', :'bob_recipient', :'xmas', 100_00) returning id as bob_xmas \gset
select set_config('test.bob_xmas', :'bob_xmas', false);
insert into public.gift_discretionary_budget (household_id, budgeted_amount_cents)
  values (:'hid', 50_00) returning id as adhoc \gset
select set_config('test.adhoc', :'adhoc', false);
reset role;

-- A held $120 payment on the joint account, as up-sync lands it.
set local role service_role;
select from public.sync_up_transactions(:'hid', jsonb_build_array(jsonb_build_object(
  'account_id', :'joint', 'external_id', 'split-tx', 'external_category', 'gifts-and-charity',
  'is_categorizable', true, 'transaction_type', 'Purchase',
  'posted_at', '2026-12-01T10:00:00+11:00', 'amount_cents', -120_00,
  'description', 'Department store', 'kind', 'expense', 'status', 'pending')));
reset role;
select id as tx from public.transactions where external_id = 'split-tx' \gset
select set_config('test.tx', :'tx', false);

-- ── Linking a payment as a split ─────────────────────────────────────────────

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"93100000-0000-0000-0000-000000000001","email":"split-alice@example.com"}', true);

-- Portions that do not add up to the payment are refused at commit.
savepoint short_split;
insert into public.gift_purchase
  (household_id, gift_budget_id, amount_cents, description, purchased_on, transaction_id)
  values (:'hid', :'mum_xmas', 50_00, 'Scarf', '2026-12-01', :'tx');
do $$ begin
  set constraints public.gift_purchase_transaction_total immediate;
  raise exception 'FAIL: a split short of its payment was accepted';
exception when check_violation then
  assert sqlerrm = 'gift_split_mismatch', 'the refusal is the fixed code';
end $$;
rollback to savepoint short_split;

-- Alice links the payment in one insert: Mum's Christmas, Mum's birthday, Bob's
-- Christmas (her surprise for him) and an unassigned remainder.
insert into public.gift_purchase
  (household_id, gift_budget_id, amount_cents, description, purchased_on, transaction_id) values
  (:'hid', :'mum_xmas', 50_00, 'Scarf', '2026-12-01', :'tx'),
  (:'hid', :'mum_bday', 30_00, 'Book', '2026-12-01', :'tx'),
  (:'hid', :'bob_xmas', 30_00, 'Watch strap', '2026-12-01', :'tx');
insert into public.gift_purchase
  (household_id, amount_cents, description, purchased_on, transaction_id)
  values (:'hid', 10_00, 'Wrapping', '2026-12-01', :'tx');
set constraints public.gift_purchase_transaction_total immediate;
set constraints public.gift_purchase_transaction_total deferred;

do $$ begin
  assert (select count(*) from public.gift_purchase where transaction_id = current_setting('test.tx')::uuid) = 4,
    'several purchases share one transaction';
  assert (select sum(amount_cents) from public.gift_purchase where gift_budget_id = current_setting('test.mum_xmas')::uuid) = 50_00
    and (select sum(amount_cents) from public.gift_purchase where gift_budget_id = current_setting('test.mum_bday')::uuid) = 30_00,
    'each budget counts only its own portion';
  assert exists (select 1 from public.transactions where id = current_setting('test.tx')::uuid),
    'Alice, the buyer, still reads the payment';
end $$;

-- ── Privacy per portion ──────────────────────────────────────────────────────

select set_config('request.jwt.claims', '{"sub":"93100000-0000-0000-0000-000000000002","email":"split-bob@example.com"}', true);
do $$ begin
  assert (select count(*) from public.gift_purchase where transaction_id = current_setting('test.tx')::uuid) = 3,
    'Bob reads the payment''s other portions';
  assert not exists (select 1 from public.gift_purchase where gift_budget_id = current_setting('test.bob_xmas')::uuid),
    'Bob never reads the portion for his own gift';
  assert not exists (select 1 from public.transactions where id = current_setting('test.tx')::uuid),
    'Bob never reads the payment behind his own portion';
end $$;

-- Bob cannot take his own portion out by deleting a portion he can see: the
-- payment would no longer add up.
savepoint bob_delete;
delete from public.gift_purchase where gift_budget_id = current_setting('test.mum_bday')::uuid;
do $$ begin
  set constraints public.gift_purchase_transaction_total immediate;
  raise exception 'FAIL: a portion was deleted from a payment that no longer adds up';
exception when check_violation then null;
end $$;
rollback to savepoint bob_delete;

-- An ad hoc portion tagged to a member withholds the payment from them too.
savepoint tagged;
reset role;
set local role service_role;
select from public.sync_up_transactions(:'hid', jsonb_build_array(jsonb_build_object(
  'account_id', :'joint', 'external_id', 'split-tx-2', 'external_category', 'gifts-and-charity',
  'is_categorizable', true, 'transaction_type', 'Purchase',
  'posted_at', '2026-12-02T10:00:00+11:00', 'amount_cents', -20_00,
  'description', 'Gift shop', 'kind', 'expense', 'status', 'settled')));
reset role;
select id as tx2 from public.transactions where external_id = 'split-tx-2' \gset
select set_config('test.tx2', :'tx2', false);
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"93100000-0000-0000-0000-000000000001","email":"split-alice@example.com"}', true);
insert into public.gift_purchase
  (household_id, gift_discretionary_budget_id, recipient_id, amount_cents, purchased_on, transaction_id)
  values (:'hid', :'adhoc', :'bob_recipient', 20_00, '2026-12-02', :'tx2');
select set_config('request.jwt.claims', '{"sub":"93100000-0000-0000-0000-000000000002","email":"split-bob@example.com"}', true);
do $$ begin
  assert not exists (select 1 from public.transactions where id = current_setting('test.tx2')::uuid),
    'Bob never reads a payment behind an ad hoc purchase tagged to him';
end $$;
rollback to savepoint tagged;

-- ── split_gift_purchase ──────────────────────────────────────────────────────

select set_config('request.jwt.claims', '{"sub":"93100000-0000-0000-0000-000000000001","email":"split-alice@example.com"}', true);
select id as scarf from public.gift_purchase where description = 'Scarf' \gset
select id as book from public.gift_purchase where description = 'Book' \gset
select id as strap from public.gift_purchase where description = 'Watch strap' \gset
select id as wrapping from public.gift_purchase where description = 'Wrapping' \gset

-- Portions that do not add up to the split are refused.
do $$ begin
  perform public.split_gift_purchase(
    (select id from public.gift_purchase where description = 'Scarf'),
    '[{"amount_cents": 1}]'::jsonb);
  raise exception 'FAIL: a split not adding up was accepted';
exception when check_violation then
  assert sqlerrm = 'gift_split_mismatch', 'the refusal is the fixed code';
end $$;

-- Re-split: the wrapping becomes ad hoc, the book grows, the strap stays, the
-- scarf is replaced by a new portion; the scarf's row goes.
select count(*) as kept from public.split_gift_purchase(:'scarf', jsonb_build_array(
  jsonb_build_object('id', :'book', 'gift_budget_id', :'mum_bday', 'amount_cents', 40_00),
  jsonb_build_object('id', :'strap', 'gift_budget_id', :'bob_xmas', 'amount_cents', 30_00),
  jsonb_build_object('id', :'wrapping', 'gift_discretionary_budget_id', :'adhoc', 'amount_cents', 10_00),
  jsonb_build_object('gift_budget_id', :'mum_xmas', 'amount_cents', 40_00, 'description', 'Gloves'))) \gset
set constraints public.gift_purchase_transaction_total immediate;
set constraints public.gift_purchase_transaction_total deferred;
do $$ begin
  assert (select count(*) from public.gift_purchase where transaction_id = current_setting('test.tx')::uuid) = 4,
    'the split holds the four portions given';
  assert (select amount_cents from public.gift_purchase where description = 'Book') = 40_00,
    'a named portion is updated in place';
  assert (select gift_discretionary_budget_id from public.gift_purchase where description = 'Wrapping')
    = current_setting('test.adhoc')::uuid, 'a portion moves to the ad hoc buffer';
  assert (select purchased_on = '2026-12-01' and transaction_id = current_setting('test.tx')::uuid
    from public.gift_purchase where description = 'Gloves'), 'a new portion joins the same payment and date';
  assert not exists (select 1 from public.gift_purchase where description = 'Scarf'),
    'a portion left out is deleted';
end $$;

-- A portion for the caller's own gift is refused, as logging one is.
select set_config('request.jwt.claims', '{"sub":"93100000-0000-0000-0000-000000000002","email":"split-bob@example.com"}', true);
insert into public.gift_purchase (household_id, gift_budget_id, amount_cents, description, purchased_on)
  values (:'hid', :'mum_xmas', 20_00, 'Handmade', '2026-12-03') returning id as handmade \gset
select set_config('test.handmade', :'handmade', false);
do $$ begin
  perform public.split_gift_purchase(current_setting('test.handmade')::uuid, jsonb_build_array(
    jsonb_build_object('id', current_setting('test.handmade'), 'gift_budget_id', current_setting('test.mum_xmas'), 'amount_cents', 10_00),
    jsonb_build_object('gift_budget_id', current_setting('test.bob_xmas'), 'amount_cents', 10_00)));
  raise exception 'FAIL: Bob split a portion onto his own gift';
exception when insufficient_privilege then null;
end $$;

-- A hand-entered purchase splits into independent purchases summing to it.
select count(*) from public.split_gift_purchase(:'handmade', jsonb_build_array(
  jsonb_build_object('id', :'handmade', 'gift_budget_id', :'mum_xmas', 'amount_cents', 12_00),
  jsonb_build_object('gift_budget_id', :'mum_bday', 'amount_cents', 8_00)));
do $$ begin
  assert (select count(*) from public.gift_purchase where description = 'Handmade' and transaction_id is null) = 2,
    'a hand-entered split is two purchases with the original''s description';
end $$;

-- ── A held payment settling at a new amount re-prices its portions ───────────

reset role;
set local role service_role;
select from public.sync_up_transactions(:'hid', jsonb_build_array(jsonb_build_object(
  'account_id', :'joint', 'external_id', 'split-tx', 'external_category', 'gifts-and-charity',
  'is_categorizable', true, 'transaction_type', 'Purchase',
  'posted_at', '2026-12-01T10:00:00+11:00', 'amount_cents', -121_00,
  'description', 'Department store', 'kind', 'expense', 'status', 'settled')));
reset role;
set constraints public.gift_purchase_transaction_total immediate;
set constraints public.gift_purchase_transaction_total deferred;
do $$ begin
  -- 40/30/10/40 of 120 scaled to 121: 40.33, 30.25, 10.08, 40.33 rounded down,
  -- the 1c left over on the largest (Book or Gloves, by id).
  assert (select sum(amount_cents) from public.gift_purchase where transaction_id = current_setting('test.tx')::uuid) = 121_00,
    'the portions add up to the settled amount';
  assert (select amount_cents from public.gift_purchase where description = 'Watch strap') = 30_25,
    'a portion keeps its proportion';
  assert (select amount_cents from public.gift_purchase where description = 'Wrapping') = 10_08,
    'a portion rounds down';
  assert (select array_agg(amount_cents order by amount_cents) from public.gift_purchase
    where description in ('Book', 'Gloves')) = array[40_33::bigint, 40_34::bigint],
    'the leftover cent goes to one largest portion';
end $$;

rollback;
