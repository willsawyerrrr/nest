-- Assertions for Up Maybuys: `sync_up_goals` gives each a goal and one Temporary
-- budget line for its instalments; the line starts, changes, stops and is handed
-- back with the goal; no client path changes either or counts spending toward the
-- line; only its owner sees an individual Maybuy's goal, and the line never names
-- it; and a client that does not know Maybuys reads no Maybuy goal.
--
-- Any failed assertion aborts the script (psql ON_ERROR_STOP). Wrapped in a
-- transaction and rolled back.

\set ON_ERROR_STOP on
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '66000000-0000-0000-0000-000000000001', 'authenticated', 'authenticated', 'maybuy-alice@example.com'),
  ('00000000-0000-0000-0000-000000000000', '66000000-0000-0000-0000-000000000002', 'authenticated', 'authenticated', 'maybuy-bob@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"66000000-0000-0000-0000-000000000001","email":"maybuy-alice@example.com"}', true);
select public.create_household('Shared', 'Alice') as hid \gset
select invite_code as code from public.create_invite_code() \gset
select set_config('request.jwt.claims', '{"sub":"66000000-0000-0000-0000-000000000002","email":"maybuy-bob@example.com"}', true);
select public.join_household(:'code', 'Bob');
reset role;

select id as alice from public.members where user_id = '66000000-0000-0000-0000-000000000001' \gset
select id as bob from public.members where user_id = '66000000-0000-0000-0000-000000000002' \gset
select set_config('mb.hid', :'hid', false);
select set_config('mb.alice', :'alice', false);
select set_config('mb.today', public.household_today(:'hid')::text, false);

update public.members set up_connected_at = now() where household_id = :'hid';

insert into public.accounts (id, household_id, owner_member_id, name, type, source, external_id) values
  ('66100000-0000-0000-0000-000000000001', :'hid', :'alice', 'Console', 'savings', 'up', 'a-console'),
  ('66100000-0000-0000-0000-000000000002', :'hid', :'alice', 'Trip', 'savings', 'up', 'a-trip'),
  ('66100000-0000-0000-0000-000000000003', :'hid', null, 'Couch', 'savings', 'up', 'j-couch');

create function pg_temp.maybuy(
  p_external_id text, p_name text, p_status text, p_cents bigint, p_frequency text,
  p_remaining integer default null, p_next timestamptz default null
) returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object(
    'external_id', p_external_id, 'name', p_name, 'target_amount_cents', 539_01, 'target_date', null,
    'maybuy', jsonb_build_object(
      'status', p_status, 'instalment_cents', p_cents, 'instalment_frequency', p_frequency,
      'instalments_remaining', p_remaining, 'next_instalment_at', p_next, 'created_at', now()
    )
  ));
$$;
create function pg_temp.in_days(p_days integer) returns timestamptz language sql as $$
  select (current_setting('mb.today')::date + p_days + time '10:39')
    at time zone (select timezone from public.households where id = current_setting('mb.hid')::uuid);
$$;
create function pg_temp.goal(p_name text) returns public.savings_goal language sql as $$
  select g from public.savings_goal g where g.name = p_name;
$$;
grant execute on all functions in schema pg_temp to service_role, authenticated;

-- ── The last instalment ──────────────────────────────────────────────────────

do $$
declare
  v_from timestamptz := '2026-12-15T10:39:52+11:00';
begin
  assert public.last_instalment_on(v_from, 'fortnightly', 3, null, 'Australia/Melbourne', '2026-12-01') = '2027-01-12',
    'fortnightly instalments are two weeks apart, the next one included';
  assert public.last_instalment_on(v_from, 'weekly', 1, null, 'Australia/Melbourne', '2026-12-01') = '2026-12-15',
    'the only one left is the next';
  assert public.last_instalment_on(v_from, 'daily', 3, null, 'Australia/Melbourne', '2026-12-01') = '2026-12-17',
    'daily';
  assert public.last_instalment_on('2026-12-14T14:00:00Z', 'weekly', 1, null, 'Australia/Melbourne', '2026-12-01') = '2026-12-15',
    'days are the household''s, not UTC''s';
  assert public.last_instalment_on(v_from, 'weekly', 2, null, 'Australia/Melbourne', '2026-12-20') = '2026-12-27',
    'an overdue instalment is due today';
  assert public.last_instalment_on('2027-01-31T00:00:00Z', 'monthly', 2, null, 'UTC', '2027-01-01') = '2027-02-28',
    'a month without the day takes its last';
  assert public.last_instalment_on('2027-01-31T00:00:00Z', 'monthly', 3, null, 'UTC', '2027-01-01') = '2027-03-31',
    'and the next returns to it';
  assert public.last_instalment_on('2027-02-28T00:00:00Z', 'monthly', 2, '2026-12-31T00:00:00Z', 'UTC', '2027-01-01') = '2027-03-31',
    'even when the next instalment is in the short month';
  assert public.last_instalment_on('2027-02-15T00:00:00Z', 'monthly', 12, '2026-12-31T00:00:00Z', 'UTC', '2027-01-01') = '2028-01-15',
    'a mid-month day keeps its own';
end $$;

-- ── A goal and a line each ───────────────────────────────────────────────────

do $$ begin
  assert not has_function_privilege('authenticated', 'public.sync_up_goals(uuid, uuid, jsonb, text[], text[])', 'execute'),
    'members cannot call sync_up_goals';
end $$;

set local role service_role;
select public.sync_up_goals(:'hid', :'alice',
  pg_temp.maybuy('a-console', 'Console', 'active', 50_00, 'weekly', 4, pg_temp.in_days(7))
    || jsonb_build_array(jsonb_build_object('external_id', 'a-trip', 'name', 'Trip', 'target_amount_cents', 5_000_00, 'target_date', null)),
  '{}');
select public.sync_up_goals(:'hid', null, pg_temp.maybuy('j-couch', 'Couch', 'active', 10_00, 'daily', 10, pg_temp.in_days(0)), '{}');
-- A second run changes nothing.
select public.sync_up_goals(:'hid', null, pg_temp.maybuy('j-couch', 'Couch', 'active', 10_00, 'daily', 10, pg_temp.in_days(0)), '{}');
reset role;

do $$
declare
  v_today date := current_setting('mb.today')::date;
  v_goal public.savings_goal := pg_temp.goal('Console');
  v_line public.budget_line;
begin
  assert (v_goal.managed_by, v_goal.owner_member_id, v_goal.target_amount_cents, v_goal.target_date,
      v_goal.maybuy_status, v_goal.instalment_cents, v_goal.instalment_frequency)
    = ('up'::public.ledger_source, current_setting('mb.alice')::uuid, 539_01::bigint, v_today + 28,
      'active'::public.maybuy_status, 50_00::bigint, 'weekly'::public.maybuy_instalment_frequency),
    'a Maybuy''s goal carries its price, last instalment and plan';
  select * into strict v_line from public.budget_line where goal_id = v_goal.id;
  assert (v_line.line_group, v_line.name, v_line.amount_cents, v_line.frequency, v_line.starts_on, v_line.retired_on, v_line.managed_by)
    = ('temporary'::public.budget_group, 'Maybuy instalments', 50_00::bigint, 'weekly'::public.frequency, v_today, v_today + 29, 'up'::public.ledger_source),
    'its line is the instalment, through the last one, without its name';

  v_goal := pg_temp.goal('Couch');
  select * into strict v_line from public.budget_line where goal_id = v_goal.id;
  assert v_goal.instalment_cents = 10_00 and v_goal.instalment_frequency = 'daily' and v_goal.target_date = v_today + 9,
    'a daily plan keeps its own cadence on the goal';
  assert (v_line.name, v_line.amount_cents, v_line.frequency) = ('Couch', 70_00::bigint, 'weekly'::public.frequency),
    'and is budgeted by the week; a joint Maybuy''s line names it';

  assert not exists (select 1 from public.budget_line where goal_id = (pg_temp.goal('Trip')).id),
    'an ordinary saver gets no line';
  assert not exists (select 1 from public.item_spend_rules r join public.budget_line b on b.id = r.budget_line_id where b.managed_by is not null),
    'a managed line has no implicit rule';
end $$;

select set_config('mb.console', (pg_temp.goal('Console')).id::text, false);
select set_config('mb.line', (select id::text from public.budget_line where goal_id = current_setting('mb.console')::uuid), false);

-- ── Who reads what ───────────────────────────────────────────────────────────

set local role authenticated;
select set_config('request.headers', '{"x-client-info":"nest-test temporary-lines maybuy-goals"}', true);
do $$ begin
  assert (select array_agg(name order by name) from public.savings_goal) = array['Couch'],
    'a co-member never sees an individual Maybuy''s goal';
  assert (select array_agg(name order by name) from public.budget_line where managed_by is not null) = array['Couch', 'Maybuy instalments'],
    'but sees what it takes from the plan, unnamed';
end $$;
select set_config('request.jwt.claims', '{"sub":"66000000-0000-0000-0000-000000000001","email":"maybuy-alice@example.com"}', true);
do $$ begin
  assert (select array_agg(name order by name) from public.savings_goal) = array['Console', 'Couch', 'Trip'],
    'its owner sees it';
end $$;
select set_config('request.headers', '{"x-client-info":"nest-test temporary-lines"}', true);
do $$ begin
  assert (select array_agg(name order by name) from public.savings_goal) = array['Trip'],
    'a client that does not know Maybuys reads none';
  assert (select count(*) from public.budget_line where managed_by is not null) = 2,
    'and still reads their lines';
end $$;
select set_config('request.headers', '{"x-client-info":"nest-test"}', true);
do $$ begin
  assert (select count(*) from public.budget_line where managed_by is not null) = 0,
    'one older still reads no managed line';
  perform set_config('request.path', '/temporary_item', true);
  assert (select count(*) from public.temporary_item) = 2, 'but each as a temporary item';
  perform set_config('request.path', '', true);
end $$;

-- ── Read-only on every client path ───────────────────────────────────────────

select set_config('request.headers', '{"x-client-info":"nest-test temporary-lines maybuy-goals"}', true);
do $$
declare
  v_case record;
  v_refused text;
begin
  for v_case in select * from (values
    ('update public.budget_line set name = ''Mine'' where id = $1', 'budget_line_managed'),
    ('update public.budget_line set amount_cents = 1 where id = $1', 'budget_line_managed'),
    ('update public.budget_line set retired_on = retired_on + 1 where id = $1', 'budget_line_managed'),
    ('update public.budget_line set line_group = ''needs'' where id = $1', 'budget_line_managed'),
    ('update public.budget_line set goal_id = null where id = $1', 'budget_line_managed'),
    ('update public.budget_line set managed_by = null where id = $1', 'budget_line_managed'),
    ('delete from public.budget_line where id = $1', 'budget_line_managed'),
    ('insert into public.budget_line (household_id, line_group, name, amount_cents, frequency, retired_on, managed_by)
      select household_id, ''temporary'', ''Forged'', 1, ''weekly'', retired_on, ''up'' from public.budget_line where id = $1', 'budget_line_managed'),
    ('select public.commit_planning_changes(p_budget_line_updates := jsonb_build_object($1::text, jsonb_build_object(''amount_cents'', 1)))', 'budget_line_managed'),
    ('select public.commit_planning_changes(p_budget_line_deletes := array[$1])', 'budget_line_managed'),
    ('update public.temporary_item set contribution_cents = 1 where id = $1', 'budget_line_managed'),
    ('delete from public.temporary_item where id = $1', 'budget_line_managed'),
    ('select public.retire_budget_line($1, current_setting(''mb.today'')::date + 1)', 'budget_line_managed'),
    ('select public.change_budget_line_from($1, current_setting(''mb.today'')::date + 1, ''temporary'', ''X'', 1::bigint, ''weekly'')', 'budget_line_managed'),
    ('select public.create_spend_rule(''budget_line'', $1, p_description_pattern := ''shop'')', 'spend_target_invalid'),
    ('select public.set_household_default_budget_line($1)', 'default_budget_line_invalid'),
    ('update public.savings_goal set instalment_cents = 1 where id = current_setting(''mb.console'')::uuid and $1 is not null', 'savings_goal_managed'),
    ('update public.savings_goal set maybuy_status = ''saved'' where id = current_setting(''mb.console'')::uuid and $1 is not null', 'savings_goal_managed'),
    ('update public.savings_goal set target_date = null where id = current_setting(''mb.console'')::uuid and $1 is not null', 'savings_goal_managed'),
    ('delete from public.savings_goal where id = current_setting(''mb.console'')::uuid and $1 is not null', 'savings_goal_managed'),
    ('insert into public.budget_line (household_id, line_group, name, amount_cents, frequency, goal_id)
      select household_id, ''savings'', ''Extra'', 1, ''weekly'', goal_id from public.budget_line where id = $1', 'savings_goal_funded_by_up')
  ) as c(statement, refusal) loop
    v_refused := null;
    begin
      execute v_case.statement using current_setting('mb.line')::uuid;
    exception when check_violation then
      v_refused := sqlerrm;
    end;
    assert v_refused = v_case.refusal, format('%s: %s', v_case.statement, coalesce(v_refused, 'allowed'));
  end loop;

  -- A household's own Temporary items are untouched, and carry no goal.
  insert into public.budget_line (id, household_id, line_group, name, amount_cents, frequency, retired_on, goal_id)
  values ('66300000-0000-0000-0000-000000000001', current_setting('mb.hid')::uuid, 'temporary', 'Loan', 20_00, 'weekly',
    current_setting('mb.today')::date + 30, (pg_temp.goal('Trip')).id);
  assert (select goal_id is null from public.budget_line where name = 'Loan'), 'members link no Temporary line';
  update public.budget_line set amount_cents = 25_00 where name = 'Loan';
  assert found, 'and still edit their own';
end $$;
reset role;

insert into public.transactions (id, household_id, account_id, source, external_id, description, amount_cents, posted_at, kind)
  values ('66400000-0000-0000-0000-000000000001', :'hid', '66100000-0000-0000-0000-000000000003', 'up', 'tx-1', 'Maybuy instalments', -50_00, now(), 'expense');
set local role authenticated;
do $$
declare
  v_refused boolean := false;
begin
  begin
    perform public.set_transaction_spend_target('66400000-0000-0000-0000-000000000001', 'budget_line', current_setting('mb.line')::uuid);
  exception when check_violation then
    assert sqlerrm = 'spend_target_invalid', sqlerrm;
    v_refused := true;
  end;
  assert v_refused, 'no transaction counts toward a managed line';
end $$;
reset role;

-- ── The line follows the plan ────────────────────────────────────────────────

-- It has applied since last month.
update public.budget_line set starts_on = current_setting('mb.today')::date - 30 where id = current_setting('mb.line')::uuid;

set local role service_role;
select public.sync_up_goals(:'hid', :'alice', pg_temp.maybuy('a-console', 'Console', 'active', 60_00, 'fortnightly', 2, pg_temp.in_days(3)), null);
reset role;
do $$ begin
  assert (select amount_cents = 60_00 and frequency = 'fortnightly' and retired_on = current_setting('mb.today')::date + 18
      and starts_on = current_setting('mb.today')::date - 30
    from public.budget_line where id = current_setting('mb.line')::uuid),
    'a changed plan changes the line in place';
end $$;

-- Failed, partial and unreadable reads leave both alone.
set local role service_role;
select public.sync_up_goals(:'hid', :'alice', '[]', null);
select public.sync_up_goals(:'hid', :'alice', '[]', array['a-console', 'a-trip']);
reset role;
do $$ begin
  assert (pg_temp.goal('Console')).maybuy_status = 'active'
    and exists (select 1 from public.budget_line where id = current_setting('mb.line')::uuid and retired_on > current_setting('mb.today')::date),
    'an unread Maybuy keeps its goal and line';
end $$;

set local role service_role;
select public.sync_up_goals(:'hid', :'alice', pg_temp.maybuy('a-console', 'Console', 'paused', 60_00, 'fortnightly'), array['a-trip']);
reset role;
do $$ begin
  assert (pg_temp.goal('Console')).target_date is null, 'a paused Maybuy has no last instalment';
  assert (select retired_on = current_setting('mb.today')::date and managed_by = 'up'
    from public.budget_line where id = current_setting('mb.line')::uuid),
    'and its line stops today, keeping its past';
end $$;

set local role service_role;
select public.sync_up_goals(:'hid', :'alice', pg_temp.maybuy('a-console', 'Console', 'active', 60_00, 'fortnightly', 2, pg_temp.in_days(3)), array['a-trip']);
reset role;
do $$ begin
  assert (select count(*) from public.budget_line where goal_id = current_setting('mb.console')::uuid) = 2
    and (select count(*) from public.budget_line where goal_id = current_setting('mb.console')::uuid and retired_on > current_setting('mb.today')::date) = 1,
    'resuming starts another line';
end $$;

set local role service_role;
select public.sync_up_goals(:'hid', :'alice', pg_temp.maybuy('a-console', 'Console', 'saved', 60_00, 'fortnightly'), array['a-trip']);
reset role;
do $$ begin
  assert (pg_temp.goal('Console')).managed_by = 'up', 'a saved Maybuy stays a goal';
  assert (select array_agg(id) from public.budget_line where goal_id = current_setting('mb.console')::uuid)
    = array[current_setting('mb.line')::uuid],
    'with no further instalments, and a line begun today leaves no trace';
end $$;

-- ── Disappearing ─────────────────────────────────────────────────────────────

update public.budget_line set starts_on = current_setting('mb.today')::date - 5 where name = 'Couch';
set local role service_role;
select public.sync_up_goals(:'hid', :'alice', '[]', '{}', array['a-console', 'a-trip']);
select public.sync_up_goals(:'hid', null, '[]', '{}');
reset role;
do $$ begin
  assert pg_temp.goal('Console') is null, 'a Maybuy with no saver leaves Goals';
  assert (pg_temp.goal('Trip')).managed_by = 'up', 'an ordinary saver missing from the list keeps its goal';
  assert (select managed_by = 'up' and goal_id is null and retired_on = current_setting('mb.today')::date
    from public.budget_line where name = 'Couch'), 'a gone Maybuy''s line ends and stays Up''s';
end $$;

-- ── Taking over, and handing back ────────────────────────────────────────────

insert into public.savings_goal (id, household_id, name, target_amount_cents, linked_account_id) values
  ('66200000-0000-0000-0000-000000000001', :'hid', 'Console by hand', 500_00, '66100000-0000-0000-0000-000000000001');
insert into public.budget_line (id, household_id, line_group, name, amount_cents, frequency, goal_id) values
  ('66300000-0000-0000-0000-000000000002', :'hid', 'savings', 'Console saving', 50_00, 'weekly', '66200000-0000-0000-0000-000000000001');
set local role service_role;
select public.sync_up_goals(:'hid', :'alice', pg_temp.maybuy('a-console', 'Console', 'active', 50_00, 'monthly', 3, pg_temp.in_days(3)), array['a-trip']);
reset role;
do $$ begin
  assert (pg_temp.goal('Console')).id = '66200000-0000-0000-0000-000000000001', 'a goal made by hand is taken over';
  assert (select goal_id is null and retired_on is null from public.budget_line where name = 'Console saving'),
    'the line funding it is unlinked, not ended';
end $$;

update public.members set up_connected_at = null where id = :'alice';
do $$
declare
  v_goal public.savings_goal := pg_temp.goal('Console');
begin
  assert v_goal.managed_by is null and v_goal.maybuy_status is null and v_goal.instalment_cents is null,
    'disconnecting hands back an ordinary goal';
  assert (select managed_by is null and retired_on > current_setting('mb.today')::date
    from public.budget_line where goal_id = v_goal.id),
    'and an ordinary Temporary line, still linked';
end $$;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"66000000-0000-0000-0000-000000000001","email":"maybuy-alice@example.com"}', true);
update public.budget_line set amount_cents = 45_00, goal_id = null where goal_id = '66200000-0000-0000-0000-000000000001';
reset role;
do $$ begin
  assert (select amount_cents from public.budget_line where goal_id = '66200000-0000-0000-0000-000000000001') = 45_00,
    'which its members edit, keeping the link';
end $$;

update public.members set up_connected_at = now() where id = :'alice';
set local role service_role;
select public.sync_up_goals(:'hid', :'alice', pg_temp.maybuy('a-console', 'Console', 'active', 50_00, 'monthly', 3, pg_temp.in_days(3)), array['a-trip']);
reset role;
do $$ begin
  assert (select count(*) = 1 and bool_and(managed_by = 'up' and amount_cents = 50_00)
    from public.budget_line where goal_id = '66200000-0000-0000-0000-000000000001'),
    'reconnecting leaves one line, Up''s';
end $$;

-- ── Leaving the household ────────────────────────────────────────────────────

update public.budget_line set starts_on = current_setting('mb.today')::date - 5 where goal_id = '66200000-0000-0000-0000-000000000001';
set local role authenticated;
select public.leave_household();
reset role;
set constraints all immediate;
select set_config('mb.new_hid', (select household_id::text from public.members where id = :'alice'), false);
do $$ begin
  assert (pg_temp.goal('Console')).household_id = current_setting('mb.new_hid')::uuid, 'the goal moves with its owner';
  assert (select count(*) = 1 and bool_and(managed_by = 'up' and starts_on = current_setting('mb.today')::date)
    from public.budget_line where household_id = current_setting('mb.new_hid')::uuid and goal_id = '66200000-0000-0000-0000-000000000001'),
    'and its instalments are budgeted there from today';
  assert (select count(*) from public.budget_line
    where household_id = current_setting('mb.hid')::uuid and managed_by = 'up' and name = 'Maybuy instalments'
      and goal_id is null and retired_on = current_setting('mb.today')::date) >= 1,
    'having ended in the household left behind';
  assert not exists (select 1 from public.budget_line
    where household_id = current_setting('mb.hid')::uuid and managed_by = 'up' and retired_on > current_setting('mb.today')::date),
    'with none still counted';
end $$;

-- ── Deleting an account and a member ────────────────────────────────────────

delete from public.accounts where external_id = 'a-console';
do $$ begin
  assert pg_temp.goal('Console') is null and not exists (
    select 1 from public.budget_line where household_id = current_setting('mb.new_hid')::uuid and managed_by = 'up'
  ), 'deleting a Maybuy''s account ends both';
end $$;

insert into public.accounts (household_id, owner_member_id, name, type, source, external_id)
  values (current_setting('mb.new_hid')::uuid, :'alice', 'Bike', 'savings', 'up', 'a-bike');
set local role service_role;
select public.sync_up_goals(current_setting('mb.new_hid')::uuid, :'alice', pg_temp.maybuy('a-bike', 'Bike', 'active', 50_00, 'weekly', 3, pg_temp.in_days(3)), '{}');
reset role;
update public.budget_line set starts_on = current_setting('mb.today')::date - 5 where goal_id = (pg_temp.goal('Bike')).id;
delete from public.members where id = :'alice';
do $$ begin
  assert pg_temp.goal('Bike') is null and exists (
    select 1 from public.budget_line where household_id = current_setting('mb.new_hid')::uuid
      and managed_by = 'up' and goal_id is null and retired_on = current_setting('mb.today')::date
  ), 'so does deleting its owner, whose household keeps the line''s past';
end $$;

rollback;
