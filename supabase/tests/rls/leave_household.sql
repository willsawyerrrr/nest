-- Assertions for `leave_household`: a member leaves and takes their own data
-- into a new household of their own with a copy of each joint account, the
-- shared plan stays with the household they left, each household is isolated from the other afterwards, both
-- households, each left with one member, budget with plain items instead of
-- allowances, and the household's only member cannot leave it.
--
-- Any failed assertion aborts the script (psql ON_ERROR_STOP). Wrapped in a
-- transaction and rolled back.

\set ON_ERROR_STOP on
begin;

-- Every composite reference is deferrable, or a move across households would
-- break it between statements.
do $$ begin
  assert not exists (
    select 1 from pg_constraint
    where contype = 'f' and connamespace = 'public'::regnamespace
      and cardinality(conkey) > 1 and not condeferrable
  ), 'every composite foreign key in public is deferrable';
end $$;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '47000000-0000-0000-0000-000000000001', 'authenticated', 'authenticated', 'leave-alice@example.com'),
  ('00000000-0000-0000-0000-000000000000', '47000000-0000-0000-0000-000000000002', 'authenticated', 'authenticated', 'leave-bob@example.com'),
  ('00000000-0000-0000-0000-000000000000', '47000000-0000-0000-0000-000000000003', 'authenticated', 'authenticated', 'leave-carol@example.com');

-- ── Alice creates the household; Bob joins ───────────────────────────────────

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"47000000-0000-0000-0000-000000000001","email":"leave-alice@example.com"}', true);
select public.create_household('Shared', 'Alice') as hid \gset
select set_config('lv.hid', :'hid', false);
select invite_code as code from public.create_invite_code() \gset
select set_config('request.jwt.claims', '{"sub":"47000000-0000-0000-0000-000000000002","email":"leave-bob@example.com"}', true);
select public.join_household(:'code', 'Bob');
reset role;

select id as alice from public.members where user_id = '47000000-0000-0000-0000-000000000001' \gset
select id as bob from public.members where user_id = '47000000-0000-0000-0000-000000000002' \gset
select set_config('lv.alice', :'alice', false);
select set_config('lv.bob', :'bob', false);

-- ── Seed both members' data (as the owner) ───────────────────────────────────

update public.households set timezone = 'Australia/Perth' where id = :'hid';

insert into public.accounts (id, household_id, owner_member_id, name, type) values
  ('47100000-0000-0000-0000-000000000001', :'hid', :'bob', 'Bob''s Spending', 'transaction'),
  ('47100000-0000-0000-0000-000000000002', :'hid', :'bob', 'Bob''s Saver', 'savings'),
  ('47100000-0000-0000-0000-000000000003', :'hid', null, 'Joint', 'transaction'),
  ('47100000-0000-0000-0000-000000000004', :'hid', :'alice', 'Alice''s Spending', 'transaction'),
  ('47100000-0000-0000-0000-000000000005', :'hid', null, 'Bob''s Super', 'other'),
  ('47100000-0000-0000-0000-000000000006', :'hid', null, 'Joint Saver', 'savings');
update public.accounts set source = 'up', external_id = 'up-joint', exclude_from_net_worth = true
  where id = '47100000-0000-0000-0000-000000000003';
insert into public.account_balance (account_id, household_id, balance_cents)
  select id, household_id, 100_00 from public.accounts where household_id = :'hid';
update public.households set pay_account_id = '47100000-0000-0000-0000-000000000001' where id = :'hid';

insert into public.categories (id, household_id, name, kind) values
  ('47200000-0000-0000-0000-000000000001', :'hid', 'Food', 'expense');

insert into public.transactions (id, household_id, account_id, kind, amount_cents, posted_at, member_id, category_id, covered_from_account_id) values
  ('47300000-0000-0000-0000-000000000001', :'hid', '47100000-0000-0000-0000-000000000001', 'expense', -40_00, now(), :'bob', '47200000-0000-0000-0000-000000000001', '47100000-0000-0000-0000-000000000003'),
  ('47300000-0000-0000-0000-000000000002', :'hid', '47100000-0000-0000-0000-000000000003', 'expense', -25_00, now(), :'bob', null, '47100000-0000-0000-0000-000000000002'),
  ('47300000-0000-0000-0000-000000000003', :'hid', '47100000-0000-0000-0000-000000000003', 'expense', -10_00, now(), :'alice', null, null),
  ('47300000-0000-0000-0000-000000000004', :'hid', '47100000-0000-0000-0000-000000000001', 'expense', -15_00, now(), :'bob', null, null),
  ('47300000-0000-0000-0000-000000000005', :'hid', '47100000-0000-0000-0000-000000000003', 'expense', -30_00, now(), :'alice', null, null);
update public.transactions set notes = 'Split with Alice', reviewed_by_member_id = :'alice', reviewed_at = now()
  where id = '47300000-0000-0000-0000-000000000002';
insert into public.up_cover (external_id, household_id, account_id, from_external_account_id, amount_cents, posted_at, transaction_id) values
  ('up-cover', :'hid', '47100000-0000-0000-0000-000000000003', 'up-saver', 25_00, now(), '47300000-0000-0000-0000-000000000002');
insert into public.gift_transaction_dismissal (household_id, transaction_id) values
  (:'hid', '47300000-0000-0000-0000-000000000003');
update public.transactions set reviewed_by_member_id = :'alice', reviewed_at = now()
  where id = '47300000-0000-0000-0000-000000000001';

-- Inflows: Bob's salary, Alice's salary, and a joint inflow Bob is primary on at 60%.
insert into public.inflows (id, household_id, member_id, name, type, schedule, amount_cents, is_joint, member_split_percent) values
  ('47400000-0000-0000-0000-000000000001', :'hid', :'bob', 'Bob salary', 'salary', 'annual', 100_000_00, false, null),
  ('47400000-0000-0000-0000-000000000002', :'hid', :'alice', 'Alice salary', 'salary', 'annual', 90_000_00, false, null),
  ('47400000-0000-0000-0000-000000000003', :'hid', :'bob', 'Rental', 'other', 'annual', 10_000_00, true, 60),
  ('47400000-0000-0000-0000-000000000004', :'hid', :'alice', 'Interest', 'other', 'annual', 1_000_00, true, 100);

insert into public.tax_profile (household_id, member_id, financial_year) values
  (:'hid', :'bob', 2027), (:'hid', :'alice', 2027);
insert into public.help_debt (household_id, member_id) values (:'hid', :'bob');
insert into public.super_profile (household_id, member_id, financial_year, linked_account_id) values
  (:'hid', :'bob', 2027, '47100000-0000-0000-0000-000000000005'),
  (:'hid', :'alice', 2027, null);
insert into public.super_contribution (id, household_id, member_id, financial_year, kind, mode, frequency, amount_cents, contributor_member_id) values
  ('47500000-0000-0000-0000-000000000001', :'hid', :'bob', 2027, 'spouse', 'amount', 'annual', 1_000_00, :'alice'),
  ('47500000-0000-0000-0000-000000000002', :'hid', :'alice', 2027, 'spouse', 'amount', 'annual', 1_000_00, :'bob');

insert into public.payslip (id, household_id, member_id, financial_year, period_start, period_end, paid_on, gross_cents, tax_withheld_cents, super_cents, net_cents, file_path) values
  ('47600000-0000-0000-0000-000000000001', :'hid', :'bob', 2027, '2026-07-01', '2026-07-14', '2026-07-15', 4_000_00, 1_000_00, 400_00, 3_000_00, :'hid' || '/47600000-0000-0000-0000-000000000001/slip.pdf');
insert into public.payslip_line (household_id, payslip_id, label, amount_cents, kind, source_inflow_id, attracts_super) values
  (:'hid', '47600000-0000-0000-0000-000000000001', 'Ordinary', 3_800_00, 'earning', '47400000-0000-0000-0000-000000000001', true),
  (:'hid', '47600000-0000-0000-0000-000000000001', 'Rent share', 200_00, 'earning', '47400000-0000-0000-0000-000000000003', true);

insert into public.deduction (id, household_id, member_id, financial_year, deduction_date, description, amount_cents, full_amount_cents, transaction_id) values
  ('47700000-0000-0000-0000-000000000001', :'hid', :'bob', 2027, '2026-08-01', 'Laptop', 25_00, 25_00, '47300000-0000-0000-0000-000000000002'),
  ('47700000-0000-0000-0000-000000000002', :'hid', :'alice', 2027, '2026-08-01', 'Desk', 15_00, 15_00, '47300000-0000-0000-0000-000000000004');
insert into public.deduction_receipt (household_id, deduction_id, storage_path) values
  (:'hid', '47700000-0000-0000-0000-000000000001', :'hid' || '/47700000-0000-0000-0000-000000000001/r.pdf');

insert into public.equity_grant (id, household_id, member_id, label, instrument_type, quantity, grant_date) values
  ('47800000-0000-0000-0000-000000000001', :'hid', :'bob', 'Options', 'option', 1000, '2025-01-01');
insert into public.equity_exercise (household_id, member_id, grant_id, exercised_on, quantity)
  select :'hid', :'bob', '47800000-0000-0000-0000-000000000001', '2026-01-01', 100;

insert into public.trade_document (id, household_id, storage_path) values
  ('47900000-0000-0000-0000-000000000001', :'hid', :'hid' || '/47900000-0000-0000-0000-000000000001/note.pdf');
insert into public.trade (household_id, member_id, ticker, side, traded_on, units, price_per_unit_microdollars, document_id) values
  (:'hid', :'bob', 'VAS', 'buy', '2026-02-01', 10, 100_000_000, '47900000-0000-0000-0000-000000000001');

-- Allowances, Bob's allowance item and rule, and shared items.
update public.member_allowance set amount_cents = 500_00, destination_account_id = '47100000-0000-0000-0000-000000000003'
  where member_id = :'bob';
update public.member_allowance set amount_cents = 200_00, destination_account_id = '47100000-0000-0000-0000-000000000001'
  where member_id = :'alice';
insert into public.budget_line (id, household_id, line_group, name, amount_cents, frequency, allowance_member_id, destination_account_id) values
  ('47a00000-0000-0000-0000-000000000001', :'hid', 'discretionary', 'Bob games', 100_00, 'fortnightly', :'bob', null),
  ('47a00000-0000-0000-0000-000000000002', :'hid', 'needs', 'Groceries', 300_00, 'fortnightly', null, '47100000-0000-0000-0000-000000000001');
insert into public.savings_goal (household_id, name, target_amount_cents, linked_account_id) values
  (:'hid', 'Holiday', 5_000_00, '47100000-0000-0000-0000-000000000002'),
  (:'hid', 'House', 50_000_00, '47100000-0000-0000-0000-000000000006');
insert into public.pay_split (household_id, account_id, confirmed_fortnightly_cents) values
  (:'hid', '47100000-0000-0000-0000-000000000002', 100_00),
  (:'hid', '47100000-0000-0000-0000-000000000004', 100_00);

insert into public.spend_rule (id, household_id, target_kind, allowance_member_id) values
  ('47b00000-0000-0000-0000-000000000001', :'hid', 'allowance', :'bob');
insert into public.spend_rule_version (rule_id, household_id, sort_order, valid_from, version, description_pattern, description_match) values
  ('47b00000-0000-0000-0000-000000000001', :'hid', 0, now(), 1, 'steam', 'contains');

-- Spend placed: Bob's card toward Bob's allowance (moves), Bob's card toward
-- the shared Groceries item (discarded), the joint card toward Bob's allowance
-- (discarded), the joint card toward Groceries attributed to Bob (stays, unattributed).
insert into public.transaction_allocation (household_id, transaction_id, target_kind, allowance_member_id, budget_line_id, amount_cents, origin, member_id) values
  (:'hid', '47300000-0000-0000-0000-000000000001', 'allowance', :'bob', null, 40_00, 'member_choice', :'bob'),
  (:'hid', '47300000-0000-0000-0000-000000000004', 'budget_line', null, '47a00000-0000-0000-0000-000000000002', 15_00, 'member_choice', :'bob'),
  (:'hid', '47300000-0000-0000-0000-000000000002', 'allowance', :'bob', null, 25_00, 'member_choice', :'bob'),
  (:'hid', '47300000-0000-0000-0000-000000000003', 'budget_line', null, '47a00000-0000-0000-0000-000000000002', 10_00, 'member_choice', :'bob');

-- Gifts: Alice planned and bought a gift for Bob; Bob bought one for Alice on his card.
insert into public.gift_occasion (id, household_id, name) values
  ('47c00000-0000-0000-0000-000000000001', :'hid', 'Birthday');
insert into public.gift_budget (id, household_id, recipient_id, occasion_id, budgeted_amount_cents)
  select '47c10000-0000-0000-0000-000000000001', :'hid', r.id, '47c00000-0000-0000-0000-000000000001', 200_00
  from public.gift_recipient r where r.member_id = :'bob';
insert into public.gift_budget (id, household_id, recipient_id, occasion_id, budgeted_amount_cents)
  select '47c10000-0000-0000-0000-000000000002', :'hid', r.id, '47c00000-0000-0000-0000-000000000001', 150_00
  from public.gift_recipient r where r.member_id = :'alice';
insert into public.gift_purchase (household_id, gift_budget_id, amount_cents, purchased_on, transaction_id) values
  (:'hid', '47c10000-0000-0000-0000-000000000001', 50_00, '2026-08-01', null),
  (:'hid', '47c10000-0000-0000-0000-000000000001', 30_00, '2026-08-01', '47300000-0000-0000-0000-000000000005'),
  (:'hid', '47c10000-0000-0000-0000-000000000002', 15_00, '2026-08-01', '47300000-0000-0000-0000-000000000004');

insert into public.wishlist_item (household_id, name, amount_cents, member_id) values
  (:'hid', 'Bike', 800_00, :'bob');
insert into public.apns_device (household_id, member_id, token, environment) values
  (:'hid', :'bob', 'bob-token', 'production');
insert into public.notification_preference (household_id, member_id, trigger, enabled) values
  (:'hid', :'bob', 'buffer_negative', false);

do $$ begin
  assert (select count(*) from public.budget_line
          where household_id = current_setting('lv.hid')::uuid
            and gift_recipient_member_id = current_setting('lv.bob')::uuid) = 1,
    'the household has a "Gifts for Bob" line before Bob leaves';
end $$;

-- ── Bob leaves ───────────────────────────────────────────────────────────────

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"47000000-0000-0000-0000-000000000002","email":"leave-bob@example.com"}', true);
select public.leave_household() as result \gset
reset role;
select (:'result'::jsonb ->> 'household_id') as nid \gset
select set_config('lv.nid', :'nid', false);
select set_config('lv.result', :'result', false);

do $$
declare
  v_old uuid := current_setting('lv.hid')::uuid;
  v_new uuid := current_setting('lv.nid')::uuid;
  v_bob uuid := current_setting('lv.bob')::uuid;
  v_alice uuid := current_setting('lv.alice')::uuid;
  v_files jsonb := current_setting('lv.result')::jsonb -> 'files';
begin
  -- The new household and the member.
  assert v_new <> v_old, 'Bob is in a new household';
  assert (select name from public.households where id = v_new) = 'Bob''s household', 'it is named for Bob';
  assert (select timezone from public.households where id = v_new) = 'Australia/Perth', 'it keeps the timezone';
  assert (select household_id from public.members where id = v_bob) = v_new, 'Bob keeps his member id';
  assert (select count(*) from public.members where household_id = v_old) = 1, 'Alice remains alone';
  assert (select count(*) from public.members where household_id = v_new) = 1, 'Bob is alone';

  -- Own accounts and their ledger move; the joint accounts stay and are copied.
  assert (select count(*) from public.accounts where household_id = v_new) = 5,
    'Bob''s spending, saver, and the super account only he links move, with a copy of each joint account';
  assert (select household_id from public.accounts where id = '47100000-0000-0000-0000-000000000003') = v_old,
    'the joint account stays';
  assert (select count(*) from public.account_balance where household_id = v_new) = 5, 'their balances come too';
  assert (select household_id from public.transactions where id = '47300000-0000-0000-0000-000000000001') = v_new,
    'a transaction on Bob''s account moves';
  assert (select category_id is null and reviewed_by_member_id is null and covered_from_account_id = (select id from public.accounts where household_id = v_new and external_id = 'up-joint')
          and member_id = v_bob
          from public.transactions where id = '47300000-0000-0000-0000-000000000001'),
    'a moved transaction drops the household''s category and Alice''s review, and is covered from his copy of the joint account';
  assert (select household_id = v_old and member_id is null and covered_from_account_id is null
          from public.transactions where id = '47300000-0000-0000-0000-000000000002'),
    'a joint transaction stays, no longer attributed to Bob or covered from his saver';
  assert (select a.owner_member_id is null and a.source = 'up' and a.exclude_from_net_worth and b.balance_cents = 100_00
          from public.accounts a join public.account_balance b on b.account_id = a.id
          where a.household_id = v_new and a.external_id = 'up-joint'),
    'the copy keeps the joint account''s source, settings, and balance';
  assert (select count(*) from public.transactions where account_id = '47100000-0000-0000-0000-000000000003') = 3,
    'the household keeps every joint transaction';
  assert (select array_agg(t.amount_cents order by t.amount_cents) from public.transactions t
          where t.account_id = (select id from public.accounts where household_id = v_new and external_id = 'up-joint')) = array[-25_00, -10_00]::bigint[],
    'the joint transactions are copied, without the one claimed as a gift for Bob';
  assert (select t.household_id = v_new and t.notes = 'Split with Alice' and t.reviewed_at is not null
            and t.reviewed_by_member_id is null and t.member_id = v_bob
            and t.covered_from_account_id = '47100000-0000-0000-0000-000000000002'
          from public.transactions t where t.household_id = v_new and t.amount_cents = -25_00),
    'a copied transaction keeps its note, review, and cover, naming no co-member';
  assert (select count(*) from public.up_cover) = 2
         and (select t.amount_cents = -25_00 and c.account_id = t.account_id
              from public.up_cover c join public.transactions t on t.id = c.transaction_id and t.household_id = v_new
              where c.household_id = v_new), 'its cover is copied';
  assert (select count(*) from public.gift_transaction_dismissal where household_id = v_old) = 1
         and (select t.amount_cents = -10_00 from public.gift_transaction_dismissal d
              join public.transactions t on t.id = d.transaction_id where d.household_id = v_new),
    'a gift dismissal is copied';
  assert (select a.household_id = v_new and a.name = 'Joint Saver' from public.savings_goal g
          join public.accounts a on a.id = g.linked_account_id where g.household_id = v_new and g.name = 'House')
         and (select linked_account_id from public.savings_goal where household_id = v_old and name = 'House')
           = '47100000-0000-0000-0000-000000000006', 'a joint saver''s goal is copied';
  assert (select pay_account_id from public.households where id = v_new) = '47100000-0000-0000-0000-000000000001',
    'Bob''s pay account comes with him';
  assert (select pay_account_id from public.households where id = v_old) is null, 'and leaves the household';
  assert (select count(*) from public.pay_split where household_id = v_old) = 1, 'the split to Bob''s saver is dropped';
  assert (select linked_account_id from public.savings_goal where household_id = v_old and name = 'Holiday') is null,
    'the shared goal stays, unlinked from Bob''s saver';
  assert (select destination_account_id from public.budget_line where id = '47a00000-0000-0000-0000-000000000002') is null,
    'the shared item stays, no longer routed to Bob''s account';

  -- Income: Bob's salary moves; the joint inflow splits 60/40; Alice keeps hers whole.
  assert (select household_id from public.inflows where id = '47400000-0000-0000-0000-000000000001') = v_new,
    'Bob''s salary moves';
  assert (select household_id = v_old and member_id = v_alice and not is_joint and amount_cents = 4_000_00
          from public.inflows where id = '47400000-0000-0000-0000-000000000003'),
    'Alice keeps her 40% of the joint rental as her own';
  assert (select count(*) from public.inflows
          where household_id = v_new and name = 'Rental' and member_id = v_bob
            and not is_joint and member_split_percent is null and amount_cents = 6_000_00) = 1,
    'Bob takes his 60% as his own';
  assert (select household_id = v_old and member_id = v_alice and not is_joint and amount_cents = 1_000_00
          from public.inflows where id = '47400000-0000-0000-0000-000000000004'),
    'a joint inflow assessed wholly to Alice stays hers';
  assert (select count(*) from public.inflows where household_id = v_new) = 2, 'Bob has two inflows';

  -- Tax, super, payslips, deductions, equity, trades.
  assert (select count(*) from public.tax_profile where household_id = v_new and member_id = v_bob) = 1, 'tax profile moves';
  assert (select count(*) from public.help_debt where household_id = v_new) = 1, 'HELP debt moves';
  assert (select linked_account_id from public.super_profile where member_id = v_bob)
           = '47100000-0000-0000-0000-000000000005', 'super profile moves with its account';
  assert (select household_id = v_new and contributor_member_id is null
          from public.super_contribution where id = '47500000-0000-0000-0000-000000000001'),
    'Bob''s contribution moves without Alice as contributor';
  assert (select household_id = v_old and contributor_member_id is null
          from public.super_contribution where id = '47500000-0000-0000-0000-000000000002'),
    'Alice''s contribution stays without Bob as contributor';
  assert (select household_id = v_new and file_path = v_new || '/47600000-0000-0000-0000-000000000001/slip.pdf'
          from public.payslip where id = '47600000-0000-0000-0000-000000000001'),
    'the payslip moves under the new household''s prefix';
  assert (select count(*) from public.payslip_line where household_id = v_new) = 2, 'its lines move';
  assert (select source_inflow_id from public.payslip_line where label = 'Rent share') is null,
    'a line drawing on the inflow Alice keeps is unmapped';
  assert (select source_inflow_id from public.payslip_line where label = 'Ordinary') = '47400000-0000-0000-0000-000000000001',
    'a line drawing on Bob''s salary keeps it';
  assert (select d.household_id = v_new and t.household_id = v_new and t.amount_cents = -25_00
          from public.deduction d join public.transactions t on t.id = d.transaction_id
          where d.id = '47700000-0000-0000-0000-000000000001'),
    'Bob''s deduction moves, linked to his copy of the joint transaction';
  assert (select transaction_id from public.deduction where id = '47700000-0000-0000-0000-000000000002') is null,
    'Alice''s deduction is unlinked from Bob''s transaction';
  assert (select storage_path from public.deduction_receipt) = v_new || '/47700000-0000-0000-0000-000000000001/r.pdf',
    'the receipt moves under the new prefix';
  assert (select count(*) from public.equity_grant where household_id = v_new) = 1, 'equity grant moves';
  assert (select count(*) from public.equity_exercise where household_id = v_new) = 1, 'its exercise moves';
  assert (select document_id from public.trade where member_id = v_bob) = '47900000-0000-0000-0000-000000000001'
         and (select household_id from public.trade_document) = v_new, 'trade and its document move';
  assert jsonb_array_length(v_files) = 3, 'three stored files are reported to relocate';

  -- Allowance, its item, rule, and placed spend move, and become plain items:
  -- the $500 allowance less the $100 item drawn from it leaves a $400 item.
  assert (select household_id = v_new and amount_cents = 0
            and destination_account_id = (select id from public.accounts where household_id = v_new and external_id = 'up-joint')
          from public.member_allowance where member_id = v_bob),
    'Bob''s allowance moves, routed to his copy of the joint account, and drops to zero';
  assert (select household_id = v_new and allowance_member_id is null
            and destination_account_id = (select id from public.accounts where household_id = v_new and external_id = 'up-joint')
          from public.budget_line where id = '47a00000-0000-0000-0000-000000000001'),
    'Bob''s allowance item moves and becomes an ordinary item';
  assert (select b.household_id = v_new and b.line_group = 'discretionary' and b.name = 'Bob’s allowance'
            and b.amount_cents = 400_00 and b.frequency = 'fortnightly' and b.allowance_member_id is null
          from public.member_allowance a join public.budget_line b on b.id = a.remainder_budget_line_id
          where a.member_id = v_bob),
    'what Bob''s allowance left undrawn becomes an item named after it';
  assert (select r.household_id = v_new and r.target_kind = 'budget_line'
            and r.budget_line_id = a.remainder_budget_line_id and r.allowance_member_id is null
          from public.spend_rule r, public.member_allowance a
          where r.id = '47b00000-0000-0000-0000-000000000001' and a.member_id = v_bob)
         and (select household_id from public.spend_rule_version) = v_new,
    'his rule and its versions move, aimed at the item';
  assert (select al.household_id = v_new and al.member_id = v_bob and al.target_kind = 'budget_line'
            and al.budget_line_id = a.remainder_budget_line_id
          from public.transaction_allocation al, public.member_allowance a
          where al.transaction_id = '47300000-0000-0000-0000-000000000001' and a.member_id = v_bob),
    'spend on his card toward his allowance moves, toward the item';
  assert (select al.member_id = v_bob and al.target_kind = 'budget_line'
            and al.budget_line_id = a.remainder_budget_line_id
          from public.transaction_allocation al
          join public.transactions t on t.id = al.transaction_id and t.amount_cents = -25_00
          join public.member_allowance a on a.member_id = v_bob
          where al.household_id = v_new),
    'joint spend toward his allowance is copied, toward the item';
  assert (select count(*) from public.transaction_allocation where household_id = v_new) = 2,
    'joint spend toward a shared item is not placed in the new household';
  assert (select destination_account_id is null and amount_cents = 0
          from public.member_allowance where member_id = v_alice),
    'Alice''s allowance is unrouted from Bob''s account and drops to zero';
  assert (select b.household_id = v_old and b.name = 'Alice’s allowance' and b.amount_cents = 200_00
            and b.destination_account_id is null
          from public.member_allowance a join public.budget_line b on b.id = a.remainder_budget_line_id
          where a.member_id = v_alice),
    'Alice''s allowance becomes an item in the household she stays in';
  assert not exists (select 1 from public.transaction_allocation
                     where transaction_id in ('47300000-0000-0000-0000-000000000004', '47300000-0000-0000-0000-000000000002')),
    'spend placed across the boundary is discarded';
  assert (select household_id = v_old and member_id is null from public.transaction_allocation
          where transaction_id = '47300000-0000-0000-0000-000000000003'),
    'joint spend toward a shared item stays, unattributed';

  -- Gifts: the household keeps its plan for Bob under an ordinary recipient.
  assert not exists (select 1 from public.gift_recipient where household_id = v_old and member_id = v_bob),
    'Bob is no longer a member recipient of the household';
  assert (select r.member_id is null and r.name = 'Bob' from public.gift_budget b
          join public.gift_recipient r on r.id = b.recipient_id
          where b.id = '47c10000-0000-0000-0000-000000000001'),
    'Alice''s gift budget for Bob is kept under an external recipient named Bob';
  assert not exists (select 1 from public.budget_line where gift_recipient_member_id = v_bob),
    'the "Gifts for Bob" line is gone';
  assert (select count(*) from public.budget_line
          where household_id = v_old and is_gift_line and gift_recipient_member_id is null) = 1,
    'its budget rolls into the household''s external gift line';
  assert (select transaction_id from public.gift_purchase where gift_budget_id = '47c10000-0000-0000-0000-000000000002') is null,
    'Bob''s purchase for Alice stays, unlinked from his card';
  assert (select count(*) from public.gift_recipient where household_id = v_new and member_id = v_bob) = 1,
    'Bob is his new household''s member recipient';

  -- Shared rows stay and stop naming Bob; devices and settings move.
  assert (select household_id = v_old and member_id is null from public.wishlist_item), 'the wishlist item stays, untagged';
  assert (select household_id from public.apns_device) = v_new, 'Bob''s device moves';
  assert (select household_id from public.notification_preference) = v_new, 'his notification settings move';
  assert (select count(*) from public.categories where household_id = v_old) = 1, 'categories stay';
  assert (select count(*) from public.gift_occasion where household_id = v_old) = 1, 'occasions stay';
end $$;

-- ── Isolation afterwards ─────────────────────────────────────────────────────

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"47000000-0000-0000-0000-000000000002","email":"leave-bob@example.com"}', true);
do $$ begin
  assert (select count(*) from public.households) = 1
         and (select id from public.households) = current_setting('lv.nid')::uuid, 'Bob sees only his household';
  assert (select count(*) from public.members) = 1, 'Bob sees only himself';
  assert (select count(*) from public.inflows) = 2, 'Bob sees his own inflows';
  assert (select count(*) from public.transactions) = 4, 'Bob sees his own transactions and his copies of the joint ones';
  assert (select count(*) from public.budget_line) = 2, 'Bob sees his two items, plain now';
  assert (select count(*) from public.gift_budget) = 0, 'Bob sees none of the household''s gift plans';
end $$;

select set_config('request.jwt.claims', '{"sub":"47000000-0000-0000-0000-000000000001","email":"leave-alice@example.com"}', true);
do $$ begin
  assert (select count(*) from public.members) = 1, 'Alice sees only herself';
  assert (select count(*) from public.payslip) = 0, 'Alice sees none of Bob''s payslips';
  assert (select count(*) from public.accounts) = 3, 'Alice sees her account and the joint ones';
  assert (select count(*) from public.inflows) = 3, 'Alice sees the household''s inflows';
  assert (select count(*) from public.gift_budget) = 2, 'the household keeps both gift budgets';
end $$;

-- ── The household's only member cannot leave ─────────────────────────────────

do $$ begin
  perform public.leave_household();
  raise exception 'FAIL: the only member left their household';
exception when check_violation then
  assert sqlerrm = 'household_sole_member', 'refused as household_sole_member';
  raise notice 'PASS: the household''s only member cannot leave';
end $$;

select set_config('request.jwt.claims', '{"sub":"47000000-0000-0000-0000-000000000003","email":"leave-carol@example.com"}', true);
do $$ begin
  perform public.leave_household();
  raise exception 'FAIL: a user with no household left one';
exception when check_violation then
  assert sqlerrm = 'not_a_member', 'refused as not_a_member';
end $$;

-- ── Each household keeps its own copy of a joint synced account ──────────────

reset role;
select public.upsert_accounts(jsonb_build_array(jsonb_build_object(
  'household_id', current_setting('lv.nid'), 'owner_member_id', '', 'name', 'Joint',
  'type', 'transaction', 'source', 'up', 'external_id', 'up-joint', 'balance_cents', 1)));
do $$ begin
  assert (select household_id from public.accounts where id = '47100000-0000-0000-0000-000000000003') = current_setting('lv.hid')::uuid,
    'the joint account stays with the household that holds it';
  assert (select balance_cents from public.account_balance
          where account_id = '47100000-0000-0000-0000-000000000003') = 100_00,
    'its balance is untouched';
  assert (select b.balance_cents from public.accounts a
          join public.account_balance b on b.account_id = a.id
          where a.external_id = 'up-joint' and a.household_id = current_setting('lv.nid')::uuid) = 1,
    'the member who left has their own copy synced, not a second one';
end $$;

-- ── The new household's name always fits `households_name_valid` ─────────────

reset role;
insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '47000000-0000-0000-0000-000000000004', 'authenticated', 'authenticated', 'leave-dana@example.com'),
  ('00000000-0000-0000-0000-000000000000', '47000000-0000-0000-0000-000000000005', 'authenticated', 'authenticated', 'leave-erin@example.com'),
  ('00000000-0000-0000-0000-000000000000', '47000000-0000-0000-0000-000000000006', 'authenticated', 'authenticated', 'leave-finn@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"47000000-0000-0000-0000-000000000004","email":"leave-dana@example.com"}', true);
select public.create_household('Long names', 'Dana');
select invite_code as code2 from public.create_invite_code() \gset
select set_config('request.jwt.claims', '{"sub":"47000000-0000-0000-0000-000000000005","email":"leave-erin@example.com"}', true);
select public.join_household(:'code2', '  ' || repeat('e', 150) || '  ');
select public.leave_household() ->> 'household_id' as long_nid \gset
select set_config('request.jwt.claims', '{"sub":"47000000-0000-0000-0000-000000000004","email":"leave-dana@example.com"}', true);
select invite_code as code3 from public.create_invite_code() \gset
select set_config('request.jwt.claims', '{"sub":"47000000-0000-0000-0000-000000000006","email":"leave-finn@example.com"}', true);
select public.join_household(:'code3', '   ');
select public.leave_household() ->> 'household_id' as blank_nid \gset
reset role;
select set_config('lv.long_nid', :'long_nid', false);
select set_config('lv.blank_nid', :'blank_nid', false);
do $$ begin
  assert (select name from public.households where id = current_setting('lv.long_nid')::uuid)
    = repeat('e', 88) || '''s household',
    'a long member name is cut so the new household''s name is at most 100 characters';
  assert (select name from public.households where id = current_setting('lv.blank_nid')::uuid)
    = 'Household',
    'a blank member name names the new household "Household"';
end $$;

rollback;
