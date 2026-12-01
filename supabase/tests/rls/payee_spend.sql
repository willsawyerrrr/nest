-- Assertions for the payee reads: `payee_spend` grouping the caller's visible
-- spend by payee and where it counts, and `payee_spend_choices` counting member
-- choices per payee.
--
-- A payee is compared trimmed and ignoring case; refunds net off; transfers,
-- uncategorised income and unnamed transactions are left out. Privacy: a
-- co-member's private account never shows, a target private to a co-member reads
-- as their allowance with nothing named, their allowance choices are not
-- counted, and another household sees nothing.
--
-- Any failed assertion aborts the script (psql ON_ERROR_STOP). Wrapped in a
-- transaction and rolled back.

\set ON_ERROR_STOP on
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '87200000-0000-0000-0000-000000000001', 'authenticated', 'authenticated', 'payee-alice@example.com'),
  ('00000000-0000-0000-0000-000000000000', '87200000-0000-0000-0000-000000000002', 'authenticated', 'authenticated', 'payee-bob@example.com'),
  ('00000000-0000-0000-0000-000000000000', '87200000-0000-0000-0000-000000000003', 'authenticated', 'authenticated', 'payee-carol@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"87200000-0000-0000-0000-000000000001","email":"payee-alice@example.com"}', true);
select public.create_household('Payee Household', 'Alice') as hid \gset
select id as amid from public.members where household_id = :'hid'::uuid \gset
select set_config('ps.amid', :'amid', false);
select invite_code as code from public.create_invite_code() \gset

select set_config('request.jwt.claims', '{"sub":"87200000-0000-0000-0000-000000000002","email":"payee-bob@example.com"}', true);
select public.join_household(:'code', 'Bob');
select id as bmid from public.members where household_id = :'hid'::uuid and id <> :'amid'::uuid \gset
select set_config('ps.bmid', :'bmid', false);

select set_config('request.jwt.claims', '{"sub":"87200000-0000-0000-0000-000000000003","email":"payee-carol@example.com"}', true);
select public.create_household('Carol Household', 'Carol');

reset role;

insert into public.accounts (household_id, owner_member_id, name, type, source, external_id) values
  (:'hid', null, 'Joint', 'transaction', 'up', 'ps-acc-joint'),
  (:'hid', :'bmid', 'Bob''s Spending', 'transaction', 'up', 'ps-acc-bob');
select id as joint from public.accounts where external_id = 'ps-acc-joint' \gset
select id as bob_acc from public.accounts where external_id = 'ps-acc-bob' \gset

update public.member_allowance set amount_cents = 100_00, frequency = 'fortnightly' where member_id = :'amid';
insert into public.budget_line (household_id, line_group, name, amount_cents, frequency, allowance_member_id, starts_on) values
  (:'hid', 'needs', 'Groceries', 200_00, 'fortnightly', null, '2026-01-01'),
  (:'hid', 'discretionary', 'Alice''s books', 20_00, 'monthly', :'amid', '2026-01-01');
select set_config('ps.groceries', (select id::text from public.budget_line where name = 'Groceries'), false);
select set_config('ps.books', (select id::text from public.budget_line where name = 'Alice''s books'), false);

insert into public.transactions
  (household_id, account_id, posted_at, amount_cents, description, kind, status, source, external_id, external_category)
  values
  (:'hid', :'joint', '2026-10-01T01:00:00Z', -100_00, 'Woolworths 1234', 'expense', 'settled', 'up', 'ps-w1', 'groceries'),
  (:'hid', :'joint', '2026-10-02T01:00:00Z', -50_00, 'WOOLWORTHS 1234', 'expense', 'settled', 'up', 'ps-w2', 'groceries'),
  (:'hid', :'joint', '2026-10-03T01:00:00Z', -30_00, '  woolworths 1234 ', 'expense', 'pending', 'up', 'ps-w3', 'groceries'),
  (:'hid', :'joint', '2026-10-04T01:00:00Z', 20_00, 'Woolworths 1234', 'income', 'settled', 'up', 'ps-w-refund', 'groceries'),
  (:'hid', :'joint', '2026-10-05T01:00:00Z', -40_00, 'Woolworths 1234', 'expense', 'settled', 'up', 'ps-w4', 'groceries'),
  (:'hid', :'joint', '2026-10-06T01:00:00Z', -12_00, 'Kindle', 'expense', 'settled', 'up', 'ps-kindle', 'news-magazines-and-books'),
  (:'hid', :'joint', '2026-10-07T01:00:00Z', -9_00, 'Cafe Lune', 'expense', 'settled', 'up', 'ps-cafe', 'restaurants-and-cafes'),
  (:'hid', :'joint', '2026-10-08T01:00:00Z', -5_00, '   ', 'expense', 'settled', 'up', 'ps-unnamed', 'restaurants-and-cafes'),
  (:'hid', :'joint', '2026-10-09T01:00:00Z', -80_00, 'Transfer to saver', 'transfer', 'settled', 'up', 'ps-transfer', null),
  (:'hid', :'joint', '2026-10-10T01:00:00Z', 3_000_00, 'Employer', 'income', 'settled', 'up', 'ps-pay', null),
  (:'hid', :'bob_acc', '2026-10-11T01:00:00Z', -35_00, 'Pub', 'expense', 'settled', 'up', 'ps-pub', 'pubs-and-bars');

-- ── Choices: Alice sends Woolworths to Groceries three times and Kindle to her
-- drawn line; Bob sends the cafe to his own allowance. ─────────────────────────

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"87200000-0000-0000-0000-000000000001","email":"payee-alice@example.com"}', true);
do $$ begin
  perform public.set_transaction_spend_target((select id from public.transactions where external_id = x), 'budget_line',
    current_setting('ps.groceries')::uuid)
    from unnest(array['ps-w1', 'ps-w2', 'ps-w3']) as x;
  perform public.set_transaction_spend_target((select id from public.transactions where external_id = 'ps-kindle'),
    'budget_line', current_setting('ps.books')::uuid);
end $$;

select set_config('request.jwt.claims', '{"sub":"87200000-0000-0000-0000-000000000002","email":"payee-bob@example.com"}', true);
do $$ begin
  perform public.set_transaction_spend_target((select id from public.transactions where external_id = 'ps-cafe'),
    'allowance', p_allowance_member_id => current_setting('ps.bmid')::uuid);
end $$;

-- ── Alice ────────────────────────────────────────────────────────────────────

select set_config('request.jwt.claims', '{"sub":"87200000-0000-0000-0000-000000000001","email":"payee-alice@example.com"}', true);
do $$
declare
  v_row record;
begin
  -- Woolworths: three member choices toward Groceries, and the refund and a
  -- fourth purchase falling to the default (no default item: Not budgeted).
  select * into strict v_row from public.payee_spend('2026-10-01')
    where payee = 'woolworths 1234' and reason = 'member_choice';
  assert v_row.target_kind = 'budget_line' and v_row.budget_line_id = current_setting('ps.groceries')::uuid, 'chosen toward groceries';
  assert v_row.spent_cents = 180_00 and v_row.transaction_count = 3, 'casing and spacing group as one payee, pending included';
  assert v_row.description = 'woolworths 1234', 'the payee as most recently shown, trimmed';

  select * into strict v_row from public.payee_spend('2026-10-01')
    where payee = 'woolworths 1234' and reason = 'default';
  assert v_row.target_kind = 'not_budgeted' and v_row.spent_cents = 20_00 and v_row.transaction_count = 2,
    'a refund nets off the payee''s spend';

  assert (select count(*) from public.payee_spend('2026-10-01') where payee in ('', 'pub', 'transfer to saver', 'employer')) = 0,
    'unnamed, a co-member''s private account, transfers and uncategorised income are left out';
  assert (select count(*) from public.payee_spend('2026-10-03', '2026-10-03')) = 1, 'narrowed to local posting days';

  assert (select choice_count from public.payee_spend_choices(array['  WOOLWORTHS 1234'])
    where budget_line_id = current_setting('ps.groceries')::uuid) = 3, 'choices count per payee and target';
  assert (select count(*) from public.payee_spend_choices(array['Cafe Lune'])) = 0,
    'a co-member''s allowance choice is not counted';
  assert (select budget_line_id from public.payee_spend_choices(array['kindle'])) = current_setting('ps.books')::uuid,
    'her own drawn-line choice is hers to read';
end $$;

-- A rule written from the payee catches exactly that payee's unchosen spend.
do $$
declare
  v_row record;
begin
  perform public.create_spend_rule('budget_line', current_setting('ps.groceries')::uuid,
    p_description_pattern => 'Woolworths 1234', p_description_match => 'equals', p_apply_from => '2026-10-01');
  select * into strict v_row from public.payee_spend('2026-10-01') where payee = 'woolworths 1234' and reason = 'rule';
  assert v_row.budget_line_id = current_setting('ps.groceries')::uuid and v_row.spent_cents = 20_00,
    'the backdated payee rule takes the unchosen purchases';
end $$;

-- ── Bob ──────────────────────────────────────────────────────────────────────

select set_config('request.jwt.claims', '{"sub":"87200000-0000-0000-0000-000000000002","email":"payee-bob@example.com"}', true);
do $$
declare
  v_row record;
begin
  select * into strict v_row from public.payee_spend('2026-10-01') where payee = 'kindle';
  assert v_row.target_kind = 'allowance' and v_row.allowance_member_id = current_setting('ps.amid')::uuid
    and v_row.budget_line_id is null, 'a co-member''s drawn line reads as their allowance, unnamed';
  assert (select count(*) from public.payee_spend_choices(array['Kindle'])) = 0,
    'a co-member''s drawn-line choice is not counted';
  assert (select choice_count from public.payee_spend_choices(array['Woolworths 1234'])) = 3,
    'a shared item''s choices count for both members';
  assert (select spent_cents from public.payee_spend('2026-10-01') where payee = 'pub') = 35_00,
    'his own account''s spend is his to read';
end $$;

-- ── Another household ────────────────────────────────────────────────────────

select set_config('request.jwt.claims', '{"sub":"87200000-0000-0000-0000-000000000003","email":"payee-carol@example.com"}', true);
do $$ begin
  assert (select count(*) from public.payee_spend('2026-01-01')) = 0, 'another household sees no payees';
  assert (select count(*) from public.payee_spend_choices(array['Woolworths 1234'])) = 0, 'nor their choices';
end $$;

rollback;
