-- Assertions for budget items' implicit spend rules (`item_spend_rules`, reason
-- `item_details`).
--
-- An active manual Needs, Wants or Discretionary item catches spend whose payee
-- contains its name (ignoring case), whose absolute amount is within 10% of its
-- amount (inclusive), and, when it has a funding account, that is on or covered
-- from that account. Member choices and explicit rules win; implicit rules beat the
-- default. Several matches pick the longest name, then the closest amount, then
-- the lowest id. Rules follow the item's current details and lifespan, count as
-- spend for the delete guard, and an allowance-drawn item's stays private to its
-- member. Savings and investments lines carry none.
--
-- Any failed assertion aborts the script (psql ON_ERROR_STOP). Wrapped in a
-- transaction and rolled back.

\set ON_ERROR_STOP on
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '87300000-0000-0000-0000-000000000001', 'authenticated', 'authenticated', 'isr-alice@example.com'),
  ('00000000-0000-0000-0000-000000000000', '87300000-0000-0000-0000-000000000002', 'authenticated', 'authenticated', 'isr-bob@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"87300000-0000-0000-0000-000000000001","email":"isr-alice@example.com"}', true);
select public.create_household('Item Rules Household', 'Alice') as hid \gset
select id as amid from public.members where household_id = :'hid'::uuid \gset
select set_config('isr.amid', :'amid', false);
select invite_code as code from public.create_invite_code() \gset

select set_config('request.jwt.claims', '{"sub":"87300000-0000-0000-0000-000000000002","email":"isr-bob@example.com"}', true);
select public.join_household(:'code', 'Bob');

reset role;

insert into public.accounts (household_id, owner_member_id, name, type, source, external_id) values
  (:'hid', null, 'Joint', 'transaction', 'up', 'isr-acc-joint'),
  (:'hid', null, 'Essentials', 'savings', 'up', 'isr-acc-essentials');
select id as joint from public.accounts where external_id = 'isr-acc-joint' \gset
select id as essentials from public.accounts where external_id = 'isr-acc-essentials' \gset

update public.member_allowance set amount_cents = 100_00, frequency = 'fortnightly' where member_id = :'amid';
insert into public.budget_line (household_id, line_group, name, amount_cents, frequency, destination_account_id, allowance_member_id, starts_on) values
  (:'hid', 'wants', 'Spotify', 22_99, 'monthly', :'essentials', null, '2026-01-01'),
  (:'hid', 'wants', 'Netflix', 20_00, 'monthly', null, null, '2026-01-01'),
  (:'hid', 'wants', 'Netflix Premium', 20_00, 'monthly', null, null, '2026-01-01'),
  (:'hid', 'needs', 'Gym', 50_00, 'monthly', null, null, '2026-01-01'),
  (:'hid', 'needs', ' gym ', 55_00, 'monthly', null, null, '2026-01-01'),
  (:'hid', 'discretionary', 'Cinema', 30_00, 'monthly', null, null, '2026-11-01'),
  (:'hid', 'discretionary', 'Audible', 15_00, 'monthly', null, :'amid', '2026-01-01'),
  (:'hid', 'discretionary', 'Bakery', 8_00, 'weekly', null, null, '2026-01-01');
insert into public.budget_line (household_id, line_group, name, amount_cents, frequency, starts_on) values
  (:'hid', 'savings', 'Holiday', 100_00, 'monthly', '2026-01-01');
select set_config('isr.spotify', (select id::text from public.budget_line where name = 'Spotify'), false);
select set_config('isr.netflix', (select id::text from public.budget_line where name = 'Netflix'), false);
select set_config('isr.premium', (select id::text from public.budget_line where name = 'Netflix Premium'), false);
select set_config('isr.gym50', (select id::text from public.budget_line where name = 'Gym'), false);
select set_config('isr.gym55', (select id::text from public.budget_line where name = ' gym '), false);
select set_config('isr.audible', (select id::text from public.budget_line where name = 'Audible'), false);
select set_config('isr.bakery', (select id::text from public.budget_line where name = 'Bakery'), false);
select set_config('isr.holiday', (select id::text from public.budget_line where name = 'Holiday'), false);

insert into public.transactions
  (household_id, account_id, posted_at, amount_cents, description, kind, status, source, external_id, external_category)
  values
  (:'hid', :'essentials', '2026-10-01T02:00:00Z', -22_99, 'Spotify P1234', 'expense', 'settled', 'up', 'isr-sp', 'tv-and-music'),
  (:'hid', :'essentials', '2026-10-02T02:00:00Z', -25_28, 'SPOTIFY', 'expense', 'pending', 'up', 'isr-sp-hi', 'tv-and-music'),
  (:'hid', :'essentials', '2026-10-02T03:00:00Z', -25_29, 'spotify', 'expense', 'settled', 'up', 'isr-sp-over', 'tv-and-music'),
  (:'hid', :'essentials', '2026-10-02T04:00:00Z', -20_70, 'Spotify', 'expense', 'settled', 'up', 'isr-sp-lo', 'tv-and-music'),
  (:'hid', :'essentials', '2026-10-02T05:00:00Z', -20_69, 'Spotify', 'expense', 'settled', 'up', 'isr-sp-under', 'tv-and-music'),
  (:'hid', :'essentials', '2026-10-03T02:00:00Z', 22_99, 'Spotify P1234', 'income', 'settled', 'up', 'isr-sp-refund', 'tv-and-music'),
  (:'hid', :'joint', '2026-10-04T02:00:00Z', -22_99, 'Spotify P1234', 'expense', 'settled', 'up', 'isr-sp-joint', 'tv-and-music'),
  (:'hid', :'joint', '2026-10-05T02:00:00Z', -20_00, 'NETFLIX PREMIUM.COM', 'expense', 'settled', 'up', 'isr-nf', 'tv-and-music'),
  (:'hid', :'joint', '2026-10-06T02:00:00Z', -54_00, 'Gym Co', 'expense', 'settled', 'up', 'isr-gym', 'fitness'),
  (:'hid', :'joint', '2026-10-06T03:00:00Z', -52_50, 'Gym Co', 'expense', 'settled', 'up', 'isr-gym-tie', 'fitness'),
  (:'hid', :'joint', '2026-10-07T02:00:00Z', -30_00, 'Cinema City', 'expense', 'settled', 'up', 'isr-cinema', 'entertainment'),
  (:'hid', :'joint', '2026-11-07T02:00:00Z', -30_00, 'Cinema City', 'expense', 'settled', 'up', 'isr-cinema-late', 'entertainment'),
  (:'hid', :'joint', '2026-10-08T02:00:00Z', -15_00, 'Audible AU', 'expense', 'settled', 'up', 'isr-audible', 'news-magazines-and-books'),
  (:'hid', :'joint', '2026-10-09T02:00:00Z', -100_00, 'Holiday Inn', 'expense', 'settled', 'up', 'isr-holiday', 'holidays-and-travel'),
  (:'hid', :'joint', '2026-10-10T02:00:00Z', -8_00, 'Bakery Lane', 'expense', 'settled', 'up', 'isr-bakery', 'restaurants-and-cafes'),
  (:'hid', :'joint', '2026-10-10T03:00:00Z', -8_00, 'Bakery Lane', 'expense', 'settled', 'up', 'isr-bakery-chosen', 'restaurants-and-cafes');

insert into public.transactions
  (household_id, account_id, covered_from_account_id, posted_at, amount_cents, description, kind, status, source,
    external_id, external_category)
  values (:'hid', :'joint', :'essentials', '2026-10-04T03:00:00Z', -22_99, 'Spotify P1234', 'expense', 'settled',
    'up', 'isr-sp-covered', 'tv-and-music');

-- ── Alice ────────────────────────────────────────────────────────────────────

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"87300000-0000-0000-0000-000000000001","email":"isr-alice@example.com"}', true);

create temporary view isr_resolution as
  select t.external_id, r.target_kind, r.budget_line_id, r.allowance_member_id, r.reason, r.rule_id, r.amount_cents
  from public.spend_resolution('2026-09-01', '2026-12-31') r
  join public.transactions t on t.id = r.transaction_id;
grant select on isr_resolution to authenticated;

do $$
declare
  v_row record;
begin
  select * into strict v_row from isr_resolution where external_id = 'isr-sp';
  assert v_row.reason = 'item_details' and v_row.target_kind = 'budget_line'
    and v_row.budget_line_id = current_setting('isr.spotify')::uuid and v_row.rule_id is null,
    'payee contains the name, amount matches, on the funding account';
  assert (select budget_line_id from isr_resolution where external_id = 'isr-sp-hi') = current_setting('isr.spotify')::uuid,
    '10% over matches, case ignored, pending included';
  assert (select budget_line_id from isr_resolution where external_id = 'isr-sp-lo') = current_setting('isr.spotify')::uuid,
    '10% under matches';
  assert (select reason from isr_resolution where external_id = 'isr-sp-over') = 'default', 'past 10% over falls through';
  assert (select reason from isr_resolution where external_id = 'isr-sp-under') = 'default', 'past 10% under falls through';
  select * into strict v_row from isr_resolution where external_id = 'isr-sp-refund';
  assert v_row.reason = 'item_details' and v_row.amount_cents = -22_99, 'a refund nets off the item it matches';
  assert (select reason from isr_resolution where external_id = 'isr-sp-joint') = 'default',
    'spend off the item''s funding account falls through';
  assert (select budget_line_id from isr_resolution where external_id = 'isr-sp-covered')
    = current_setting('isr.spotify')::uuid, 'spend covered from the funding account matches';

  assert (select budget_line_id from isr_resolution where external_id = 'isr-nf') = current_setting('isr.premium')::uuid,
    'the longest matching name wins';
  assert (select budget_line_id from isr_resolution where external_id = 'isr-gym') = current_setting('isr.gym55')::uuid,
    'then the closest amount, the name compared trimmed';
  assert (select budget_line_id from isr_resolution where external_id = 'isr-gym-tie')
    = least(current_setting('isr.gym50')::uuid, current_setting('isr.gym55')::uuid), 'then the lowest id';

  assert (select reason from isr_resolution where external_id = 'isr-cinema') = 'default',
    'an item not yet started catches nothing';
  assert (select budget_line_id from isr_resolution where external_id = 'isr-cinema-late') is not null,
    'it catches spend once started';
  assert (select reason from isr_resolution where external_id = 'isr-holiday') = 'default', 'a savings line has no implicit rule';

  select * into strict v_row from isr_resolution where external_id = 'isr-audible';
  assert v_row.reason = 'item_details' and v_row.budget_line_id = current_setting('isr.audible')::uuid,
    'her own allowance-drawn item catches its spend for her';

  assert (select count(*) from public.item_spend_rules) = 8, 'every eligible item has an implicit rule, savings excluded';
  select * into strict v_row from public.item_spend_rules where budget_line_id = current_setting('isr.spotify')::uuid;
  assert v_row.description_pattern = 'Spotify' and v_row.amount_min_cents = 20_70 and v_row.amount_max_cents = 25_28
    and v_row.account_id is not null, 'the view states each rule''s conditions';

  assert (select spent_cents from public.payee_spend('2026-10-01') where payee = 'bakery lane' and reason = 'item_details') = 16_00,
    'payee_spend reports the reason';
end $$;

-- Member choices and explicit rules win over implicit rules.
do $$
begin
  perform public.set_transaction_spend_target((select id from public.transactions where external_id = 'isr-bakery-chosen'),
    'not_budgeted');
  perform public.create_spend_rule('not_budgeted', p_description_pattern => 'Netflix', p_apply_from => '2026-09-01');
  assert (select reason from isr_resolution where external_id = 'isr-bakery-chosen') = 'member_choice', 'a member choice wins';
  assert (select reason from isr_resolution where external_id = 'isr-bakery') = 'item_details', 'others still match';
  assert (select reason from isr_resolution where external_id = 'isr-nf') = 'rule', 'an explicit rule wins';
end $$;

-- Rules follow the item's current details.
do $$
begin
  update public.budget_line set name = 'Bread' where id = current_setting('isr.bakery')::uuid;
  assert (select reason from isr_resolution where external_id = 'isr-bakery') = 'default', 'a renamed item stops matching';
  update public.budget_line set name = 'Bakery', amount_cents = 10_00 where id = current_setting('isr.bakery')::uuid;
  assert (select reason from isr_resolution where external_id = 'isr-bakery') = 'default', 'a re-priced item stops matching';
  update public.budget_line set amount_cents = 8_00 where id = current_setting('isr.bakery')::uuid;
end $$;

-- Implicit-rule spend counts for the delete guard.
do $$
begin
  assert current_setting('isr.spotify')::uuid in (select public.budget_lines_with_counted_spend()),
    'an item its details caught spend for has counted spend';
  begin
    delete from public.budget_line where id = current_setting('isr.spotify')::uuid;
    assert false, 'delete should be refused';
  exception when check_violation then
    assert sqlerrm = 'budget_line_has_spend', sqlerrm;
  end;
end $$;

-- ── Bob: Alice's allowance-drawn item stays hers ───────────────────────────────

select set_config('request.jwt.claims', '{"sub":"87300000-0000-0000-0000-000000000002","email":"isr-bob@example.com"}', true);
do $$
declare
  v_row record;
begin
  select * into strict v_row from isr_resolution where external_id = 'isr-audible';
  assert v_row.target_kind = 'allowance' and v_row.allowance_member_id = current_setting('isr.amid')::uuid
    and v_row.budget_line_id is null and v_row.reason = 'item_details',
    'a co-member''s drawn item reads as their allowance, unnamed';
  assert not exists (select 1 from public.item_spend_rules where budget_line_id = current_setting('isr.audible')::uuid),
    'a co-member''s drawn item''s implicit rule is not listed';
  assert (select count(*) from public.item_spend_rules) = 7, 'the shared items are';
end $$;

rollback;
