-- Assertions for a household with one member, which budgets with plain items
-- instead of an allowance.
--
-- Alice and Bob share a household; Alice's allowance is $300 every 3 weeks
-- ($5,200 a year) on her spending account, with a live $100-a-month item and a
-- retired item drawn from it, a rule and a choice aimed at it, and spend on her
-- own account no rule catches. Bob is removed and the conversion runs: the
-- drawn items become ordinary, the $4,000 a year left undrawn becomes "Alice’s
-- allowance" at $230.77 every 3 weeks from the household's first day of spend,
-- the rule and choice follow it, uncaught spend on her account counts toward it,
-- and the allowance drops to zero. Running it again changes nothing. While the
-- household has one member every use of an allowance is refused as
-- `allowance_sole_member`. When Carol joins nothing converts back: allowances
-- work again, Alice's spend from before Carol joined stays on the item, and her
-- spend after counts toward her allowance. A fully drawn allowance leaves no
-- item, and what was aimed at it counts as Not budgeted.
--
-- Any failed assertion aborts the script (psql ON_ERROR_STOP). Wrapped in a
-- transaction and rolled back.

\set ON_ERROR_STOP on
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '95000000-0000-0000-0000-000000000001', 'authenticated', 'authenticated', 'sole-alice@example.com'),
  ('00000000-0000-0000-0000-000000000000', '95000000-0000-0000-0000-000000000002', 'authenticated', 'authenticated', 'sole-bob@example.com'),
  ('00000000-0000-0000-0000-000000000000', '95000000-0000-0000-0000-000000000003', 'authenticated', 'authenticated', 'sole-carol@example.com'),
  ('00000000-0000-0000-0000-000000000000', '95000000-0000-0000-0000-000000000004', 'authenticated', 'authenticated', 'sole-dan@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"95000000-0000-0000-0000-000000000001","email":"sole-alice@example.com"}', true);
select public.create_household('Sole Household', 'Alice') as hid \gset
select set_config('sm.hid', :'hid', false);
select id as amid from public.members where household_id = :'hid'::uuid \gset
select set_config('sm.amid', :'amid', false);
select invite_code as code from public.create_invite_code() \gset
select set_config('request.jwt.claims', '{"sub":"95000000-0000-0000-0000-000000000002","email":"sole-bob@example.com"}', true);
select public.join_household(:'code', 'Bob');
select id as bmid from public.members where household_id = :'hid'::uuid and id <> :'amid'::uuid \gset
select set_config('sm.bmid', :'bmid', false);
reset role;

-- ── Neither function is the client's to call ─────────────────────────────────

do $$ begin
  assert not has_function_privilege('authenticated', 'public.convert_sole_member_allowance(uuid)', 'execute'),
    'authenticated cannot run the conversion';
  assert not has_function_privilege('anon', 'public.convert_sole_member_allowance(uuid)', 'execute'),
    'anon cannot run the conversion';
  assert not has_function_privilege('authenticated', 'public.household_has_one_member(uuid)', 'execute'),
    'authenticated cannot call the member-count helper';
end $$;

-- ── Seed: two members, Alice's allowance in use ──────────────────────────────

insert into public.accounts (household_id, owner_member_id, name, type, source, external_id) values
  (:'hid', null, 'Joint', 'transaction', 'up', 'sm-acc-joint'),
  (:'hid', :'amid', 'Alice''s Spending', 'transaction', 'up', 'sm-acc-alice');
select set_config('sm.joint', (select id::text from public.accounts where external_id = 'sm-acc-joint'), false);
select set_config('sm.alice_acc', (select id::text from public.accounts where external_id = 'sm-acc-alice'), false);

update public.member_allowance
  set amount_cents = 300_00, frequency = 'every_n_weeks', interval_count = 3,
      destination_account_id = current_setting('sm.alice_acc')::uuid
  where member_id = :'amid';
insert into public.budget_line (household_id, line_group, name, amount_cents, frequency, allowance_member_id, starts_on) values
  (:'hid', 'discretionary', 'Books', 100_00, 'monthly', :'amid', '2026-03-01'),
  (:'hid', 'discretionary', 'Old hobby', 50_00, 'monthly', :'amid', '2026-02-01'),
  (:'hid', 'needs', 'Groceries', 200_00, 'fortnightly', null, '2026-01-01');
select set_config('sm.books', (select id::text from public.budget_line where name = 'Books'), false);
select set_config('sm.hobby', (select id::text from public.budget_line where name = 'Old hobby'), false);

-- Spend from 1 February 2026 (Australia/Sydney, UTC+11).
insert into public.transactions
  (household_id, account_id, posted_at, amount_cents, description, kind, status, source, external_id, external_category)
  values
  (:'hid', current_setting('sm.alice_acc')::uuid, '2026-02-01T01:00:00Z', -9_00, 'Cafe', 'expense', 'settled', 'up', 'sm-cafe', 'restaurants-and-cafes'),
  (:'hid', current_setting('sm.alice_acc')::uuid, '2026-10-02T01:00:00Z', -20_00, 'Steam', 'expense', 'settled', 'up', 'sm-steam', 'games-and-software'),
  (:'hid', current_setting('sm.joint')::uuid, '2026-10-03T01:00:00Z', -30_00, 'Market', 'expense', 'settled', 'up', 'sm-market', 'groceries'),
  (:'hid', current_setting('sm.joint')::uuid, '2026-10-04T01:00:00Z', -15_00, 'Florist', 'expense', 'settled', 'up', 'sm-florist', 'gifts-and-charity');
select set_config('sm.cafe', (select id::text from public.transactions where external_id = 'sm-cafe'), false);
select set_config('sm.steam', (select id::text from public.transactions where external_id = 'sm-steam'), false);
select set_config('sm.market', (select id::text from public.transactions where external_id = 'sm-market'), false);
select set_config('sm.florist', (select id::text from public.transactions where external_id = 'sm-florist'), false);

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"95000000-0000-0000-0000-000000000001","email":"sole-alice@example.com"}', true);
select public.retire_budget_line(current_setting('sm.hobby')::uuid, '2026-06-01');
select public.create_spend_rule('allowance', null, :'amid'::uuid, 'Steam', 'contains', p_apply_from => '2026-01-01') as rule_id \gset
select set_config('sm.rule', :'rule_id', false);
select public.set_transaction_spend_target(current_setting('sm.market')::uuid, 'allowance', null, :'amid'::uuid);

do $$ begin
  assert (select target_kind = 'allowance' from public.spend_resolution(null, null, array[current_setting('sm.cafe')::uuid])),
    'with two members, uncaught spend on Alice''s account counts toward her allowance';
end $$;

-- ── Bob is removed; the conversion runs ──────────────────────────────────────

reset role;
delete from public.members where id = :'bmid';
select public.convert_sole_member_allowance(:'hid') as item \gset
select set_config('sm.item', :'item', false);

do $$
declare
  v_item public.budget_line;
begin
  select * into v_item from public.budget_line where id = current_setting('sm.item')::uuid;
  -- $5,200 a year less $1,200 drawn by the live item: $4,000 a year, every 3 weeks.
  assert v_item.name = 'Alice’s allowance' and v_item.line_group = 'discretionary'
    and v_item.amount_cents = 230_77 and v_item.frequency = 'every_n_weeks' and v_item.interval_count = 3,
    'the undrawn remainder becomes an item named after the allowance, on its cadence';
  assert v_item.destination_account_id = current_setting('sm.alice_acc')::uuid,
    'the item is funded from the allowance''s account';
  assert v_item.allowance_member_id is null and v_item.breakdown_id is null and not v_item.is_gift_line,
    'the item is an ordinary manual item';
  assert v_item.starts_on = '2026-02-01' and v_item.retired_on is null,
    'the item starts on the household''s first day of spend';

  assert (select allowance_member_id is null and destination_account_id = current_setting('sm.alice_acc')::uuid
          from public.budget_line where id = current_setting('sm.books')::uuid),
    'a live drawn item becomes ordinary, funded from the allowance''s account';
  assert (select allowance_member_id is null and destination_account_id is null and retired_on = '2026-06-01'
          from public.budget_line where id = current_setting('sm.hobby')::uuid),
    'a retired drawn item becomes ordinary and stays retired';

  assert (select amount_cents = 0 and remainder_budget_line_id = v_item.id
          from public.member_allowance where member_id = current_setting('sm.amid')::uuid),
    'the allowance drops to zero and remembers the item';
  assert (select target_kind = 'budget_line' and budget_line_id = v_item.id and allowance_member_id is null
          from public.spend_rule where id = current_setting('sm.rule')::uuid),
    'a rule aimed at the allowance is aimed at the item';
  assert (select target_kind = 'budget_line' and budget_line_id = v_item.id and allowance_member_id is null
            and origin = 'member_choice'
          from public.transaction_allocation where transaction_id = current_setting('sm.market')::uuid),
    'a choice aimed at the allowance is aimed at the item';
end $$;

-- Running it again changes nothing.
do $$
declare
  v_lines integer := (select count(*) from public.budget_line where household_id = current_setting('sm.hid')::uuid);
begin
  assert public.convert_sole_member_allowance(current_setting('sm.hid')::uuid) is null, 'no second item';
  assert (select count(*) from public.budget_line where household_id = current_setting('sm.hid')::uuid) = v_lines,
    'the household''s items are unchanged';
  assert (select remainder_budget_line_id from public.member_allowance where member_id = current_setting('sm.amid')::uuid)
    = current_setting('sm.item')::uuid, 'the allowance still remembers its item';
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"95000000-0000-0000-0000-000000000001","email":"sole-alice@example.com"}', true);

do $$
declare
  v_item uuid := current_setting('sm.item')::uuid;
begin
  assert (select target_kind = 'budget_line' and budget_line_id = v_item and reason = 'default'
          from public.spend_resolution(null, null, array[current_setting('sm.cafe')::uuid])),
    'uncaught spend on Alice''s account counts toward the item, even from its first day';
  assert (select target_kind = 'budget_line' and budget_line_id = v_item and reason = 'rule'
          from public.spend_resolution(null, null, array[current_setting('sm.steam')::uuid])),
    'the rule sends its spend to the item';
  assert (select target_kind = 'not_budgeted' and reason = 'default'
          from public.spend_resolution(null, null, array[current_setting('sm.florist')::uuid])),
    'uncaught joint spend counts where it did';
  assert not exists (select 1 from public.actual_spend_by_target('2026-01-01', '2026-12-31') where target_kind = 'allowance'),
    'no spend counts toward an allowance';
end $$;

-- ── Every use of an allowance is refused while Alice is alone ────────────────

do $$ begin
  begin
    insert into public.budget_line (household_id, line_group, name, amount_cents, frequency, allowance_member_id)
      values (current_setting('sm.hid')::uuid, 'discretionary', 'Comics', 10_00, 'monthly', current_setting('sm.amid')::uuid);
    raise exception 'FAIL: a line was drawn from the allowance';
  exception when check_violation then
    assert sqlerrm = 'allowance_sole_member', sqlerrm;
  end;

  begin
    update public.budget_line set allowance_member_id = current_setting('sm.amid')::uuid
      where id = current_setting('sm.books')::uuid;
    raise exception 'FAIL: an item was moved onto the allowance';
  exception when check_violation then
    assert sqlerrm = 'allowance_sole_member', sqlerrm;
  end;

  begin
    perform public.commit_planning_changes(
      p_budget_line_updates := jsonb_build_object(
        current_setting('sm.books'), jsonb_build_object('allowance_member_id', current_setting('sm.amid'))));
    raise exception 'FAIL: a planning commit drew from the allowance';
  exception when check_violation then
    assert sqlerrm = 'allowance_sole_member', sqlerrm;
  end;

  begin
    update public.member_allowance set amount_cents = 50_00 where member_id = current_setting('sm.amid')::uuid;
    raise exception 'FAIL: the allowance was set';
  exception when check_violation then
    assert sqlerrm = 'allowance_sole_member', sqlerrm;
  end;

  begin
    perform public.create_spend_rule('allowance', null, current_setting('sm.amid')::uuid, 'Kindle', 'contains');
    raise exception 'FAIL: a rule was aimed at the allowance';
  exception when check_violation then
    assert sqlerrm = 'allowance_sole_member', sqlerrm;
  end;

  begin
    perform public.preview_spend_rule(
      p_target_kind => 'allowance', p_allowance_member_id => current_setting('sm.amid')::uuid,
      p_description_pattern => 'Kindle', p_description_match => 'contains');
    raise exception 'FAIL: a rule aimed at the allowance was previewed';
  exception when check_violation then
    assert sqlerrm = 'allowance_sole_member', sqlerrm;
  end;

  begin
    perform public.set_transaction_spend_target(current_setting('sm.florist')::uuid, 'allowance', null, current_setting('sm.amid')::uuid);
    raise exception 'FAIL: spend was sent to the allowance';
  exception when check_violation then
    assert sqlerrm = 'allowance_sole_member', sqlerrm;
  end;
end $$;

-- A zero allowance, and its cadence and account, stay editable.
update public.member_allowance set amount_cents = 0, frequency = 'monthly', interval_count = null
  where member_id = :'amid';

reset role;
do $$ begin
  begin
    insert into public.spend_rule (household_id, target_kind, allowance_member_id)
      values (current_setting('sm.hid')::uuid, 'allowance', current_setting('sm.amid')::uuid);
    raise exception 'FAIL: the owner aimed a rule at the allowance';
  exception when check_violation then
    assert sqlerrm = 'allowance_sole_member', sqlerrm;
  end;
end $$;

-- ── Carol joins: nothing converts back ───────────────────────────────────────

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"95000000-0000-0000-0000-000000000001","email":"sole-alice@example.com"}', true);
select invite_code as code from public.create_invite_code() \gset
select set_config('request.jwt.claims', '{"sub":"95000000-0000-0000-0000-000000000003","email":"sole-carol@example.com"}', true);
select public.join_household(:'code', 'Carol');
reset role;

-- Spend Alice posts after Carol joins.
insert into public.transactions
  (household_id, account_id, posted_at, amount_cents, description, kind, status, source, external_id, external_category)
  values
  (:'hid', current_setting('sm.alice_acc')::uuid, now() + interval '1 minute', -7_00, 'Bakery', 'expense', 'settled', 'up', 'sm-bakery', 'restaurants-and-cafes');
select set_config('sm.bakery', (select id::text from public.transactions where external_id = 'sm-bakery'), false);

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"95000000-0000-0000-0000-000000000001","email":"sole-alice@example.com"}', true);

do $$ begin
  assert (select count(*) = 2 and bool_and(amount_cents = 0) from public.member_allowance),
    'both members have zero allowances';
  assert (select allowance_member_id is null from public.budget_line where id = current_setting('sm.item')::uuid),
    'the converted item stays an ordinary item';
  assert (select budget_line_id = current_setting('sm.item')::uuid
          from public.spend_resolution(null, null, array[current_setting('sm.cafe')::uuid])),
    'Alice''s spend from before Carol joined stays on the item';
  assert (select target_kind = 'allowance' and allowance_member_id = current_setting('sm.amid')::uuid
          from public.spend_resolution(null, null, array[current_setting('sm.bakery')::uuid])),
    'Alice''s spend after Carol joined counts toward her allowance';
end $$;

-- Allowances work again.
update public.member_allowance set amount_cents = 100_00 where member_id = :'amid';
insert into public.budget_line (household_id, line_group, name, amount_cents, frequency, allowance_member_id)
  values (:'hid', 'discretionary', 'Comics', 10_00, 'monthly', :'amid');
select public.set_transaction_spend_target(current_setting('sm.bakery')::uuid, 'allowance', null, :'amid'::uuid);

-- ── A fully drawn allowance leaves no item ───────────────────────────────────

select set_config('request.jwt.claims', '{"sub":"95000000-0000-0000-0000-000000000004","email":"sole-dan@example.com"}', true);
select public.create_household('Dan Household', 'Dan') as dhid \gset
select set_config('sm.dhid', :'dhid', false);
select set_config('sm.dmid', (select id::text from public.members where household_id = :'dhid'::uuid), false);
reset role;

-- Seeded as the owner, as a two-member household would have left it.
set constraints all immediate;
alter table public.budget_line disable trigger allowance_sole_member;
alter table public.member_allowance disable trigger allowance_sole_member;
alter table public.spend_rule disable trigger allowance_sole_member;
alter table public.transaction_allocation disable trigger allowance_sole_member;
insert into public.accounts (household_id, owner_member_id, name, type, source, external_id) values
  (:'dhid', current_setting('sm.dmid')::uuid, 'Dan''s Spending', 'transaction', 'up', 'sm-acc-dan');
update public.member_allowance set amount_cents = 50_00, frequency = 'weekly'
  where member_id = current_setting('sm.dmid')::uuid;
insert into public.budget_line (household_id, line_group, name, amount_cents, frequency, allowance_member_id)
  values (:'dhid', 'discretionary', 'Lunches', 50_00, 'weekly', current_setting('sm.dmid')::uuid);
insert into public.transactions
  (household_id, account_id, posted_at, amount_cents, description, kind, status, source, external_id, external_category)
  select :'dhid'::uuid, id, '2026-10-05T01:00:00Z'::timestamptz, -12_00, 'Deli', 'expense'::public.transaction_kind, 'settled'::public.transaction_status, 'up'::public.ledger_source, 'sm-deli', 'restaurants-and-cafes'
  from public.accounts where external_id = 'sm-acc-dan'
  union all
  select :'dhid'::uuid, id, '2026-10-06T01:00:00Z'::timestamptz, -8_00, 'Kiosk', 'expense', 'settled', 'up', 'sm-kiosk', 'restaurants-and-cafes'
  from public.accounts where external_id = 'sm-acc-dan';
insert into public.spend_rule (id, household_id, target_kind, allowance_member_id) values
  ('95b00000-0000-0000-0000-000000000001', :'dhid', 'allowance', current_setting('sm.dmid')::uuid);
insert into public.transaction_allocation (household_id, transaction_id, target_kind, allowance_member_id, amount_cents, origin, member_id)
  select :'dhid', id, 'allowance', current_setting('sm.dmid')::uuid, 12_00, 'member_choice', current_setting('sm.dmid')::uuid
  from public.transactions where external_id = 'sm-deli';
set constraints all immediate;
alter table public.budget_line enable trigger allowance_sole_member;
alter table public.member_allowance enable trigger allowance_sole_member;
alter table public.spend_rule enable trigger allowance_sole_member;
alter table public.transaction_allocation enable trigger allowance_sole_member;

do $$ begin
  assert public.convert_sole_member_allowance(current_setting('sm.dhid')::uuid) is null,
    'a fully drawn allowance leaves no item';
  assert (select count(*) from public.budget_line where household_id = current_setting('sm.dhid')::uuid) = 1,
    'Dan keeps only his drawn item, ordinary now';
  assert (select target_kind = 'not_budgeted' and budget_line_id is null and allowance_member_id is null
          from public.spend_rule where id = '95b00000-0000-0000-0000-000000000001'),
    'a rule aimed at the allowance counts its spend as Not budgeted';
  assert (select target_kind = 'not_budgeted' from public.transaction_allocation
          where household_id = current_setting('sm.dhid')::uuid),
    'a choice aimed at the allowance counts as Not budgeted';
  assert (select amount_cents = 0 and remainder_budget_line_id is null
          from public.member_allowance where member_id = current_setting('sm.dmid')::uuid),
    'the allowance drops to zero with no item to remember';
  assert (select r.target_kind = 'not_budgeted'
          from public.household_spend_resolution(current_setting('sm.dhid')::uuid, false) r
          where r.transaction_id = (select id from public.transactions where external_id = 'sm-kiosk')),
    'nothing counts toward the allowance by default';
end $$;

rollback;
