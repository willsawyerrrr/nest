-- Assertions for Temporary budget lines: existing `temporary_item` rows carried
-- over by the migration, the required and editable end, moves between Temporary
-- and another group, spending within the lifespan, rules and the default on an
-- ended line, planning mode, and what each kind of client reads.
--
-- Reruns the shipped migration (`\ir`) over a rebuilt `temporary_item` table.
-- Any failed assertion aborts the script (psql ON_ERROR_STOP). Wrapped in a
-- transaction and rolled back.

\set ON_ERROR_STOP on
\set MIGRATION ../../migrations/20261227010000_temporary_budget_lines.sql
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '12400000-0000-0000-0000-000000000001', 'authenticated', 'authenticated', 'temp-alice@example.com'),
  ('00000000-0000-0000-0000-000000000000', '12400000-0000-0000-0000-000000000002', 'authenticated', 'authenticated', 'temp-bob@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"12400000-0000-0000-0000-000000000002","email":"temp-bob@example.com"}', true);
select public.create_household('Bob Household', 'Bob') as bhid \gset
select set_config('tl.bhid', :'bhid', false);
select set_config('request.jwt.claims', '{"sub":"12400000-0000-0000-0000-000000000001","email":"temp-alice@example.com"}', true);
select public.create_household('Alice Household', 'Alice') as hid \gset
select set_config('tl.hid', :'hid', false);
reset role;
select set_config('tl.today', public.household_today(:'hid')::text, false);
create function pg_temp.today() returns date language sql as $$ select current_setting('tl.today')::date $$;

-- ── The migration carries existing items over ────────────────────────────────

drop view public.temporary_item;
drop function public.write_temporary_item();
drop policy "temporary lines need a client that reads them" on public.budget_line;
drop function public.request_reads_temporary_lines();
drop function public.budget_line_has_ended(uuid) cascade;
alter table public.budget_line drop constraint budget_line_temporary;
alter table public.breakdown drop constraint breakdown_not_temporary;

create table public.temporary_item (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households on delete cascade,
  name text not null,
  contribution_cents bigint not null,
  target_date date not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
insert into public.temporary_item (id, household_id, name, contribution_cents, target_date, created_at, updated_at) values
  -- 20:00 UTC on the 1st is the 2nd in Sydney.
  ('12400000-0000-0000-0001-000000000001', :'hid', 'Sofa', 150_00, pg_temp.today() + 60, '2026-08-01T20:00:00Z', '2026-08-02T00:00:00Z'),
  ('12400000-0000-0000-0001-000000000002', :'hid', 'Bond', 80_00, '2026-10-31', '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z'),
  ('12400000-0000-0000-0001-000000000003', :'hid', 'Entered late', 10_00, '2026-06-30', '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z'),
  ('12400000-0000-0000-0001-000000000004', :'hid', 'Ends today', 20_00, pg_temp.today(), '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z'),
  ('12400000-0000-0000-0001-000000000005', :'bhid', 'Bob''s car', 0, '2027-12-31', '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z');

\ir :MIGRATION

-- Dropped with the function it reads.
grant select on public.current_spend_rules to authenticated;

do $$
declare
  v_line public.budget_line;
begin
  assert (select count(*) from public.budget_line where line_group = 'temporary') = 5, 'every item is carried over';
  assert (select relkind from pg_class where oid = 'public.temporary_item'::regclass) = 'v', 'temporary_item is a view';

  select * into v_line from public.budget_line where id = '12400000-0000-0000-0001-000000000001';
  assert v_line.household_id = current_setting('tl.hid')::uuid and v_line.name = 'Sofa'
    and v_line.amount_cents = 150_00 and v_line.frequency = 'fortnightly' and v_line.interval_count is null
    and v_line.retired_on = pg_temp.today() + 61 and v_line.starts_on = '2026-08-02'
    and v_line.created_at = '2026-08-01T20:00:00Z' and v_line.updated_at = '2026-08-02T00:00:00Z',
    'an item keeps its id, name, amount, cadence, end and timestamps';
  assert (select retired_on = '2026-11-01' from public.budget_line where id = '12400000-0000-0000-0001-000000000002'),
    'an ended item keeps its last active day';
  assert (select starts_on = '2026-06-30' and retired_on = '2026-07-01' from public.budget_line
    where id = '12400000-0000-0000-0001-000000000003'), 'an item created after its end still has a lifespan';
end $$;

-- ── What each client reads ───────────────────────────────────────────────────

set local role authenticated;
do $$
begin
  assert (select count(*) from public.budget_line) = 0, 'an unmarked read of budget_line has no Temporary line';
  assert (select count(*) from public.temporary_item) = 0, 'and neither does an unmarked read through the view''s policy';
end $$;

select set_config('request.path', '/temporary_item', true);
do $$
declare
  v_id uuid;
begin
  assert (select count(*) from public.temporary_item) = 4, 'the view lists the household''s items alone';
  assert (select contribution_cents = 150_00 and target_date = pg_temp.today() + 60
    from public.temporary_item where name = 'Sofa'), 'the view states the contribution and last day';

  insert into public.temporary_item (household_id, name, contribution_cents, target_date)
    values (current_setting('tl.hid')::uuid, 'Added through the view', 25_00, pg_temp.today() + 30)
    returning id into v_id;
  assert (select line_group = 'temporary' and amount_cents = 25_00 and frequency = 'fortnightly'
      and starts_on = pg_temp.today() and retired_on = pg_temp.today() + 31
    from public.budget_line where id = v_id), 'an insert through the view adds a Temporary line';

  update public.budget_line set amount_cents = 100_00, frequency = 'monthly' where id = v_id;
  assert (select contribution_cents = 46_15 from public.temporary_item where id = v_id),
    'another cadence reads as its fortnightly equivalent';
  update public.temporary_item set name = 'Renamed', target_date = pg_temp.today() + 40 where id = v_id;
  assert (select name = 'Renamed' and amount_cents = 100_00 and frequency = 'monthly' and retired_on = pg_temp.today() + 41
    from public.budget_line where id = v_id), 'an update that keeps the contribution keeps the cadence';
  update public.temporary_item set contribution_cents = 50_00 where id = v_id;
  assert (select amount_cents = 50_00 and frequency = 'fortnightly' from public.budget_line where id = v_id),
    'a changed contribution is fortnightly';
  delete from public.temporary_item where id = v_id;
  assert not exists (select 1 from public.budget_line where id = v_id), 'a delete through the view deletes the line';

  begin
    insert into public.temporary_item (household_id, name, contribution_cents, target_date)
      values (current_setting('tl.bhid')::uuid, 'Not theirs', 1_00, pg_temp.today());
    raise exception 'an insert into another household must be refused';
  exception when insufficient_privilege then null;
  end;
  update public.temporary_item set name = 'Taken' where id = '12400000-0000-0000-0001-000000000005';
  delete from public.temporary_item where id = '12400000-0000-0000-0001-000000000005';
end $$;
reset role;
do $$ begin
  assert (select name from public.budget_line where id = '12400000-0000-0000-0001-000000000005') = 'Bob''s car',
    'another household''s item is out of reach';
end $$;

select set_config('request.path', '/budget_line', true);
select set_config('request.headers', '{"x-client-info":"supabase-js/2 temporary-lines"}', true);
set local role authenticated;
do $$
begin
  assert (select count(*) from public.budget_line) = 4, 'a client that reads Temporary lines gets them from budget_line';
end $$;

-- ── The end is required, editable, and Temporary's alone ─────────────────────

insert into public.budget_line (household_id, line_group, name, amount_cents, frequency, interval_count, starts_on, retired_on)
  values (:'hid', 'temporary', 'Flights', 300_00, 'every_n_weeks', 3, pg_temp.today() - 30, pg_temp.today() + 10)
  returning id as flights \gset
select set_config('tl.flights', :'flights', false);
insert into public.budget_line (household_id, line_group, name, amount_cents, frequency, starts_on)
  values (:'hid', 'needs', 'Rent', 500_00, 'monthly', '2026-01-01') returning id as rent \gset
select set_config('tl.rent', :'rent', false);
insert into public.budget_line (household_id, line_group, name, amount_cents, frequency, starts_on)
  values (:'hid', 'wants', 'Gym', 20_00, 'monthly', '2026-01-01') returning id as gym \gset
select set_config('tl.gym', :'gym', false);

create function pg_temp.line(p text) returns public.budget_line language sql as
  $$ select b from public.budget_line b where b.id = current_setting('tl.' || p)::uuid $$;

create function pg_temp.refused(p_sql text, p_expected text) returns void language plpgsql as $$
begin
  execute p_sql;
  raise exception 'expected % from: %', p_expected, p_sql using errcode = 'triggered_action_exception';
exception when check_violation then
  assert sqlerrm like '%' || p_expected || '%', format('%s, not %s', sqlerrm, p_expected);
end;
$$;

do $$
declare
  f text := quote_literal(current_setting('tl.flights'));
  r text := quote_literal(current_setting('tl.rent'));
  h text := quote_literal(current_setting('tl.hid'));
begin
  perform pg_temp.refused(format('insert into public.budget_line (household_id, line_group, name, amount_cents, frequency)
    values (%s, ''temporary'', ''No end'', 1, ''weekly'')', h), 'budget_line_temporary');
  perform pg_temp.refused(format('insert into public.budget_line (household_id, line_group, name, amount_cents, frequency, retired_on)
    values (%s, ''wants'', ''Ends'', 1, ''weekly'', ''2099-01-01'')', h), 'budget_line_retired_on_immutable');
  perform pg_temp.refused(format('update public.budget_line set retired_on = null where id = %s', f), 'budget_line_temporary');
  perform pg_temp.refused(format('update public.budget_line set retired_on = starts_on where id = %s', f), 'budget_line_lifespan');
  perform pg_temp.refused(format('update public.budget_line set line_group = ''temporary'' where id = %s', r), 'budget_line_temporary');
  perform pg_temp.refused(format('update public.budget_line set retired_on = ''2099-01-01'' where id = %s', r), 'budget_line_retired_on_immutable');
  perform pg_temp.refused(format('insert into public.breakdown (household_id, name, line_group)
    values (%s, ''Trip'', ''temporary'')', h), 'breakdown_not_temporary');

  update public.budget_line set retired_on = pg_temp.today() + 20 where id = current_setting('tl.flights')::uuid;
  assert (pg_temp.line('flights')).retired_on = pg_temp.today() + 20, 'the end can be changed';
end $$;

-- ── Moving between groups ────────────────────────────────────────────────────

do $$
declare
  v_new uuid;
begin
  update public.budget_line set line_group = 'temporary', retired_on = pg_temp.today() + 5 where id = current_setting('tl.gym')::uuid;
  assert (pg_temp.line('gym')).retired_on = pg_temp.today() + 5, 'a line joins Temporary with an end';
  update public.budget_line set line_group = 'wants' where id = current_setting('tl.gym')::uuid;
  assert (pg_temp.line('gym')).retired_on is null, 'a line leaving Temporary early is open-ended';

  update public.budget_line set line_group = 'temporary', retired_on = pg_temp.today() where id = current_setting('tl.gym')::uuid;
  update public.budget_line set line_group = 'wants', retired_on = null where id = current_setting('tl.gym')::uuid;
  assert (pg_temp.line('gym')).retired_on = pg_temp.today(), 'an ended line stays ended when it leaves';
  perform pg_temp.refused(format('update public.budget_line set line_group = ''temporary'', retired_on = ''2099-01-01'' where id = %L',
    current_setting('tl.gym')), 'budget_line_retired_on_immutable');
  perform pg_temp.refused(format('update public.budget_line set line_group = ''temporary'' where id = %L',
    current_setting('tl.gym')), 'budget_line_retired_on_immutable');

  v_new := public.change_budget_line_from(current_setting('tl.rent')::uuid, pg_temp.today(), 'temporary', 'Rent', 600_00, 'monthly',
    null, jsonb_build_object('retired_on', pg_temp.today() + 90));
  assert (select retired_on = pg_temp.today() + 90 and starts_on = pg_temp.today() from public.budget_line where id = v_new),
    'a change from a date into Temporary states the end';
  perform set_config('tl.rent', v_new::text, false);
  perform pg_temp.refused(format('select public.change_budget_line_from(%L, %L, ''temporary'', ''Rent'', 1, ''weekly'', null, ''{"retired_on": null}'')',
    v_new, pg_temp.today() + 1), 'budget_line_temporary');
  v_new := public.change_budget_line_from(v_new, pg_temp.today() + 1, 'temporary', 'Rent', 650_00, 'monthly');
  assert (select retired_on from public.budget_line where id = v_new) = pg_temp.today() + 90, 'and otherwise keeps it';
  v_new := public.change_budget_line_from(v_new, pg_temp.today() + 2, 'needs', 'Rent', 650_00, 'monthly');
  assert (select retired_on is null from public.budget_line where id = v_new), 'a change out of Temporary is open-ended';
end $$;

-- ── Spending, rules and the default ──────────────────────────────────────────

reset role;
insert into public.accounts (household_id, owner_member_id, name, type, source, external_id)
  values (:'hid', null, 'Joint', 'transaction', 'up', 'tl-joint') returning id as joint \gset
-- 23:30 on the last active day and 00:30 on the next, in Sydney.
insert into public.transactions
  (household_id, account_id, posted_at, amount_cents, description, kind, status, source, external_id)
  values
  (:'hid', :'joint', (pg_temp.today() - 6 + time '23:30') at time zone 'Australia/Sydney', -300_00, 'Flights Co', 'expense', 'settled', 'up', 'tl-last'),
  (:'hid', :'joint', (pg_temp.today() - 5 + time '00:30') at time zone 'Australia/Sydney', -300_00, 'Flights Co', 'expense', 'settled', 'up', 'tl-after'),
  (:'hid', :'joint', (pg_temp.today() - 6 + time '12:00') at time zone 'Australia/Sydney', -9_00, 'Airport coffee', 'expense', 'settled', 'up', 'tl-coffee'),
  (:'hid', :'joint', (pg_temp.today() - 6 + time '13:00') at time zone 'Australia/Sydney', -7_00, 'Kiosk', 'expense', 'settled', 'up', 'tl-kiosk');
create function pg_temp.counts(p text) returns text language sql as $$
  select r.reason || ':' || coalesce(r.budget_line_id::text, '-')
  from public.spend_resolution() r join public.transactions t on t.id = r.transaction_id where t.external_id = p
$$;
set local role authenticated;

update public.budget_line set destination_account_id = :'joint' where id = :'flights';
select public.set_household_default_budget_line(:'flights', pg_temp.today() - 20);
select public.create_spend_rule('budget_line', :'flights', p_description_pattern => 'coffee', p_apply_from => pg_temp.today() - 20) as coffee \gset
select public.create_spend_rule('budget_line', (pg_temp.line('rent')).id, p_description_pattern => 'landlord') as landlord \gset

do $$
declare
  f text := current_setting('tl.flights');
begin
  assert (select count(*) from public.current_spend_rules where budget_line_id = f::uuid) = 1, 'a live Temporary line''s rule is in force';
  update public.budget_line set retired_on = pg_temp.today() - 5 where id = f::uuid;
  assert pg_temp.counts('tl-last') = 'item_details:' || f, 'spend on the last active day counts by the item''s details';
  assert pg_temp.counts('tl-after') = 'default:-', 'spend after it is not budgeted';
  assert pg_temp.counts('tl-coffee') = 'rule:' || f, 'spend stays on an ended item by its rule';
  assert pg_temp.counts('tl-kiosk') = 'default:' || f, 'and by the default';
  assert (select count(*) from public.current_spend_rules where budget_line_id = f::uuid) = 0, 'an ended line''s rule is not in force';
  perform pg_temp.refused(format('select public.create_spend_rule(''budget_line'', %L, p_description_pattern => ''x'')', f), 'spend_target_inactive');
  perform pg_temp.refused(format('select public.set_household_default_budget_line(%L, %L)', f, pg_temp.today()), 'default_budget_line_invalid');
  perform pg_temp.refused(format('delete from public.budget_line where id = %L', f), 'budget_line_has_spend');
  perform pg_temp.refused(format('select public.retire_budget_line(%L)', f), 'budget_line_retired');
end $$;

-- The live rules reorder without the ended line's.
select public.reorder_spend_rules(array[:'landlord']::uuid[]);

do $$
begin
  update public.budget_line set retired_on = pg_temp.today() + 20 where id = current_setting('tl.flights')::uuid;
  perform public.set_household_default_budget_line(null);
  perform public.retire_budget_line(current_setting('tl.flights')::uuid);
  assert (pg_temp.line('flights')).retired_on = pg_temp.today(), 'a Temporary line can be stopped before its end';
end $$;

-- ── Planning mode ────────────────────────────────────────────────────────────

select public.commit_planning_changes(p_budget_line_creates := jsonb_build_array(jsonb_build_object(
  'id', '12400000-0000-0000-0002-000000000001', 'household_id', :'hid', 'line_group', 'temporary', 'name', 'Planned',
  'amount_cents', 10_00, 'frequency', 'weekly', 'starts_on', pg_temp.today() + 7, 'retired_on', pg_temp.today() + 28)));
select public.commit_planning_changes(p_budget_line_updates := jsonb_build_object(
  '12400000-0000-0000-0002-000000000001', jsonb_build_object('retired_on', pg_temp.today() + 35),
  '12400000-0000-0000-0001-000000000004', jsonb_build_object('line_group', 'needs')));
do $$
begin
  assert (select starts_on = pg_temp.today() + 7 and retired_on = pg_temp.today() + 35 from public.budget_line
    where id = '12400000-0000-0000-0002-000000000001'), 'a planned Temporary line carries its dates';
  assert (select line_group = 'needs' and retired_on is null from public.budget_line
    where id = '12400000-0000-0000-0001-000000000004'), 'a planned move out of Temporary clears the end';
end $$;

select set_config('request.path', '/temporary_item', true);
do $$
begin
  assert not exists (select 1 from public.temporary_item where name = 'Planned'), 'the view leaves out an item yet to start';
end $$;

-- service_role reads Temporary lines whatever the request says.
reset role;
select set_config('request.headers', '', true), set_config('request.path', '', true);
set local role service_role;
do $$
begin
  assert exists (select 1 from public.budget_line where line_group = 'temporary'), 'service_role reads Temporary lines';
  assert exists (select 1 from public.temporary_item), 'and the view';
end $$;

rollback;
