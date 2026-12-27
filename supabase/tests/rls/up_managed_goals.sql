-- Assertions for the savings goals Up manages: `sync_up_goals` keeps one per
-- saver with a target; a member sees only their own individual savers' goals; no
-- client path, `commit_planning_changes` included, changes what Up owns; and a
-- goal leaves, or is handed back, without disturbing the budget lines funding it.
--
-- Any failed assertion aborts the script (psql ON_ERROR_STOP). Wrapped in a
-- transaction and rolled back.

\set ON_ERROR_STOP on
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '48000000-0000-0000-0000-000000000001', 'authenticated', 'authenticated', 'goals-alice@example.com'),
  ('00000000-0000-0000-0000-000000000000', '48000000-0000-0000-0000-000000000002', 'authenticated', 'authenticated', 'goals-bob@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"48000000-0000-0000-0000-000000000001","email":"goals-alice@example.com"}', true);
select public.create_household('Shared', 'Alice') as hid \gset
select invite_code as code from public.create_invite_code() \gset
select set_config('request.jwt.claims', '{"sub":"48000000-0000-0000-0000-000000000002","email":"goals-bob@example.com"}', true);
select public.join_household(:'code', 'Bob');
reset role;

select id as alice from public.members where user_id = '48000000-0000-0000-0000-000000000001' \gset
select id as bob from public.members where user_id = '48000000-0000-0000-0000-000000000002' \gset
select set_config('ug.hid', :'hid', false);
select set_config('ug.alice', :'alice', false);
select set_config('ug.bob', :'bob', false);

update public.members set up_connected_at = now() where household_id = :'hid';

insert into public.accounts (id, household_id, owner_member_id, name, type, source, external_id) values
  ('48100000-0000-0000-0000-000000000001', :'hid', :'alice', 'Car', 'savings', 'up', 'a-car'),
  ('48100000-0000-0000-0000-000000000002', :'hid', :'alice', 'Trip', 'savings', 'up', 'a-trip'),
  ('48100000-0000-0000-0000-000000000003', :'hid', :'bob', 'Ring', 'savings', 'up', 'b-ring'),
  ('48100000-0000-0000-0000-000000000004', :'hid', null, 'House', 'savings', 'up', 'j-house');

-- Trip has three goals linked by hand: an unfunded one, one funded by a retired
-- line, and a newer one a live line funds. A goal with no saver stands apart.
insert into public.savings_goal
  (id, household_id, name, target_amount_cents, linked_account_id, queue_position, planned_contribution_cents, annual_interest_bps, created_at) values
  ('48200000-0000-0000-0000-000000000001', :'hid', 'Trip idea', 1_000_00, '48100000-0000-0000-0000-000000000002', null, null, null, now() - interval '3 days'),
  ('48200000-0000-0000-0000-000000000002', :'hid', 'Old trip', 2_000_00, '48100000-0000-0000-0000-000000000002', null, null, null, now() - interval '2 days'),
  ('48200000-0000-0000-0000-000000000003', :'hid', 'Japan', 3_000_00, '48100000-0000-0000-0000-000000000002', 2, 50_00, 450, now() - interval '1 day'),
  ('48200000-0000-0000-0000-000000000004', :'hid', 'Manual', 4_000_00, null, 1, null, null, now());
insert into public.budget_line (id, household_id, line_group, name, amount_cents, frequency, goal_id) values
  ('48300000-0000-0000-0000-000000000001', :'hid', 'savings', 'Japan saving', 50_00, 'fortnightly', '48200000-0000-0000-0000-000000000003'),
  ('48300000-0000-0000-0000-000000000002', :'hid', 'savings', 'Old saving', 50_00, 'fortnightly', '48200000-0000-0000-0000-000000000002');
select set_config('nest.retiring_budget_line', '48300000-0000-0000-0000-000000000002', true);
update public.budget_line set starts_on = '2019-01-01', retired_on = '2020-01-01'
  where id = '48300000-0000-0000-0000-000000000002';

-- ── Only the service role syncs goals ────────────────────────────────────────

do $$ begin
  assert not has_function_privilege('authenticated', 'public.sync_up_goals(uuid, uuid, jsonb, text[], text[])', 'execute'),
    'members cannot call sync_up_goals';
  assert not has_function_privilege('anon', 'public.sync_up_goals(uuid, uuid, jsonb, text[], text[])', 'execute'),
    'anon cannot call sync_up_goals';
end $$;

-- ── A goal per saver with a target ───────────────────────────────────────────

create function pg_temp.target(p_external_id text, p_name text, p_cents bigint, p_date date default null)
returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object(
    'external_id', p_external_id, 'name', p_name, 'target_amount_cents', p_cents, 'target_date', p_date
  ));
$$;

set local role service_role;
-- Bob's saver is outside Alice's scope, so naming it with hers does nothing.
select public.sync_up_goals(:'hid', :'alice',
  pg_temp.target('a-car', 'Car', 12_000_00, '2027-04-30')
    || pg_temp.target('a-trip', 'Trip', 5_000_00)
    || pg_temp.target('b-ring', 'Leaked', 1_00),
  '{}');
select public.sync_up_goals(:'hid', :'bob', pg_temp.target('b-ring', 'Ring', 8_000_00), '{}');
select public.sync_up_goals(:'hid', null, pg_temp.target('j-house', 'House', 90_000_00), '{}');
-- A second run changes nothing.
select public.sync_up_goals(:'hid', null, pg_temp.target('j-house', 'House', 90_000_00), '{}');
reset role;

do $$
declare
  v_goal public.savings_goal;
begin
  assert (select count(*) from public.savings_goal where household_id = current_setting('ug.hid')::uuid) = 7,
    'three goals are made and one is taken over';
  select * into v_goal from public.savings_goal where linked_account_id = '48100000-0000-0000-0000-000000000001';
  assert (v_goal.name, v_goal.target_amount_cents, v_goal.target_date, v_goal.managed_by, v_goal.owner_member_id)
    = ('Car', 12_000_00, date '2027-04-30', 'up'::public.ledger_source, current_setting('ug.alice')::uuid),
    'an individual saver''s goal is its owner''s, with Up''s name, target and date';
  select * into v_goal from public.savings_goal where linked_account_id = '48100000-0000-0000-0000-000000000003';
  assert v_goal.name = 'Ring' and v_goal.owner_member_id = current_setting('ug.bob')::uuid,
    'one member''s sync never touches another''s saver';
  select * into v_goal from public.savings_goal where linked_account_id = '48100000-0000-0000-0000-000000000004';
  assert v_goal.managed_by = 'up' and v_goal.owner_member_id is null,
    'a joint saver''s goal is the household''s';

  select * into v_goal from public.savings_goal where id = '48200000-0000-0000-0000-000000000003';
  assert v_goal.managed_by = 'up' and v_goal.name = 'Trip' and v_goal.target_amount_cents = 5_000_00,
    'of several goals on a saver, the one a live line funds becomes Up''s';
  assert v_goal.queue_position = 2 and v_goal.planned_contribution_cents = 50_00 and v_goal.annual_interest_bps = 450,
    'a goal Up takes over keeps its planning settings';
  assert (select goal_id from public.budget_line where id = '48300000-0000-0000-0000-000000000001') = v_goal.id,
    'and its budget lines';
  assert (
    select count(*) from public.savings_goal
    where id in ('48200000-0000-0000-0000-000000000001', '48200000-0000-0000-0000-000000000002')
      and managed_by is null and owner_member_id is null and name in ('Trip idea', 'Old trip')
      and linked_account_id = '48100000-0000-0000-0000-000000000002'
  ) = 2, 'the saver''s other goals stay the household''s';
end $$;

-- ── Visibility ───────────────────────────────────────────────────────────────

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"48000000-0000-0000-0000-000000000002","email":"goals-bob@example.com"}', true);
do $$ begin
  assert (select array_agg(name order by name) from public.savings_goal) = array['House', 'Manual', 'Old trip', 'Ring', 'Trip idea'],
    'Bob sees the household''s goals and his own, never Alice''s savers';
  update public.savings_goal set queue_position = 9 where linked_account_id = '48100000-0000-0000-0000-000000000001';
  assert not found, 'nor can he change hers';
end $$;

-- ── What a member may change ─────────────────────────────────────────────────

select set_config('request.jwt.claims', '{"sub":"48000000-0000-0000-0000-000000000001","email":"goals-alice@example.com"}', true);
do $$
declare
  v_car uuid := (select id from public.savings_goal where name = 'Car');
  v_statement text;
  v_refused boolean;
begin
  update public.savings_goal
  set annual_interest_bps = 500, queue_position = 3, planned_contribution_cents = 75_00, name = name
  where id = v_car;
  assert (select queue_position from public.savings_goal where id = v_car) = 3,
    'the planning settings are the member''s to change';
  perform public.commit_planning_changes(
    p_savings_goal_updates := jsonb_build_object(v_car::text, jsonb_build_object('queue_position', 4))
  );
  assert (select queue_position from public.savings_goal where id = v_car) = 4,
    'and a plan saves them';

  foreach v_statement in array array[
    'update public.savings_goal set name = ''Mine'' where id = $1',
    'update public.savings_goal set target_amount_cents = 1 where id = $1',
    'update public.savings_goal set target_date = null where id = $1',
    'update public.savings_goal set current_balance_cents = 1 where id = $1',
    'update public.savings_goal set linked_account_id = ''48100000-0000-0000-0000-000000000004'' where id = $1',
    'update public.savings_goal set managed_by = null where id = $1',
    'update public.savings_goal set owner_member_id = null where id = $1',
    'delete from public.savings_goal where id = $1',
    'select public.commit_planning_changes(p_savings_goal_updates := jsonb_build_object($1::text, jsonb_build_object(''target_amount_cents'', 1)))',
    'select public.commit_planning_changes(p_savings_goal_deletes := array[$1])',
    'insert into public.savings_goal (household_id, name, target_amount_cents, linked_account_id, managed_by)
      select household_id, ''Forged'', 1, ''48100000-0000-0000-0000-000000000004'', ''up'' from public.savings_goal where id = $1',
    'insert into public.savings_goal (household_id, name, target_amount_cents, owner_member_id)
      select household_id, ''Hidden'', 1, owner_member_id from public.savings_goal where id = $1'
  ] loop
    v_refused := false;
    begin
      execute v_statement using v_car;
    exception when check_violation then
      assert sqlerrm = 'savings_goal_managed', sqlerrm;
      v_refused := true;
    end;
    assert v_refused, 'should be refused: ' || v_statement;
  end loop;

  update public.savings_goal set name = 'Renamed', target_amount_cents = 5_000_00 where name = 'Manual';
  delete from public.savings_goal where name = 'Renamed';
  assert found, 'a goal the household made stays fully editable';
end $$;
reset role;

-- ── Up's changes, and unread savers ──────────────────────────────────────────

set local role service_role;
-- Trip's target went unread, so only Car changes.
select public.sync_up_goals(:'hid', :'alice', pg_temp.target('a-car', 'New car', 15_000_00), array['a-trip']);
-- The joint read was partial, so nothing is removed.
select public.sync_up_goals(:'hid', null, '[]', null);
reset role;

do $$ begin
  assert (
    select (name, target_amount_cents, target_date, queue_position) is not distinct from ('New car', 15_000_00::bigint, null::date, 4)
    from public.savings_goal where linked_account_id = '48100000-0000-0000-0000-000000000001'
  ), 'a goal follows its saver''s name, target and date, keeping its settings';
  assert exists (select 1 from public.savings_goal where id = '48200000-0000-0000-0000-000000000003'),
    'a saver Up did not report keeps its goal';
  assert exists (select 1 from public.savings_goal where name = 'House'),
    'a partial read removes nothing';
end $$;

-- ── A cleared target ─────────────────────────────────────────────────────────

update public.budget_line set goal_id = '48200000-0000-0000-0000-000000000003'
  where id = '48300000-0000-0000-0000-000000000002';
set local role service_role;
select public.sync_up_goals(:'hid', :'alice', pg_temp.target('a-car', 'New car', 15_000_00), '{}');
reset role;

do $$ begin
  assert not exists (select 1 from public.savings_goal where id = '48200000-0000-0000-0000-000000000003'),
    'a saver with no target loses its goal';
  assert (
    select count(*) from public.budget_line
    where id in ('48300000-0000-0000-0000-000000000001', '48300000-0000-0000-0000-000000000002')
      and goal_id is null and amount_cents = 50_00
  ) = 2, 'the lines that funded it stay, live or retired, unlinked';
  assert (select count(*) from public.savings_goal where linked_account_id = '48100000-0000-0000-0000-000000000002') = 2,
    'the household''s own goals on the saver stay';
end $$;

-- ── A closed saver ───────────────────────────────────────────────────────────

-- An account deleted while Up still manages its goal takes the goal with it.
insert into public.accounts (id, household_id, owner_member_id, name, type, source, external_id)
  values ('48100000-0000-0000-0000-000000000005', :'hid', :'alice', 'Gone', 'savings', 'up', 'a-gone');
set local role service_role;
select public.sync_up_goals(:'hid', :'alice', pg_temp.target('a-gone', 'Gone', 1_000_00), null);
reset role;
delete from public.accounts where external_id = 'a-gone';
do $$ begin
  assert not exists (select 1 from public.savings_goal where name = 'Gone'),
    'deleting a saver''s account deletes the goal made for it';
end $$;

-- A sync finding the saver closed drops its goal first, so the reconcile deletes
-- the account rather than flagging it.
set local role service_role;
select public.sync_up_goals(:'hid', :'alice', '[]', '{}');
select public.reconcile_source_accounts(:'hid', :'alice', 'up', array['a-trip']);
reset role;
do $$ begin
  assert not exists (select 1 from public.accounts where external_id = 'a-car'),
    'a goal Up manages does not keep a closed saver';
end $$;

-- ── Disconnecting ────────────────────────────────────────────────────────────

update public.members set up_connected_at = null where id = :'bob';
do $$ begin
  assert (select managed_by is null and owner_member_id = current_setting('ug.bob')::uuid
    from public.savings_goal where name = 'Ring'),
    'disconnecting hands a member their goals, still private';
  assert (select managed_by = 'up' from public.savings_goal where name = 'House'),
    'a joint goal stays Up''s while another member syncs it';
end $$;

set local role service_role;
select public.sync_up_goals(:'hid', :'bob', pg_temp.target('b-ring', 'Ring', 9_000_00), '{}');
reset role;
do $$ begin
  assert (select managed_by is null and target_amount_cents = 8_000_00 from public.savings_goal where name = 'Ring'),
    'a sync finishing after a disconnect changes nothing';
end $$;

set local role authenticated;
update public.savings_goal set target_amount_cents = 8_500_00 where name = 'Ring';
select set_config('request.jwt.claims', '{"sub":"48000000-0000-0000-0000-000000000002","email":"goals-bob@example.com"}', true);
update public.savings_goal set target_amount_cents = 8_600_00 where name = 'Ring';
reset role;
do $$ begin
  assert (select target_amount_cents = 8_600_00 from public.savings_goal where name = 'Ring'),
    'only its owner edits a goal handed back';
end $$;

update public.members set up_connected_at = now() where id = :'bob';
set local role service_role;
select public.sync_up_goals(:'hid', :'bob', pg_temp.target('b-ring', 'Ring', 9_000_00), '{}');
reset role;
do $$ begin
  assert (select count(*) = 1 and bool_and(managed_by = 'up' and target_amount_cents = 9_000_00)
    from public.savings_goal where linked_account_id = '48100000-0000-0000-0000-000000000003'),
    'reconnecting takes the same goal back';
end $$;

-- ── Leaving the household ────────────────────────────────────────────────────

update public.savings_goal set queue_position = 7 where name = 'Ring';
insert into public.budget_line (id, household_id, line_group, name, amount_cents, frequency, goal_id)
  select '48300000-0000-0000-0000-000000000003', :'hid', 'savings', 'Ring saving', 20_00, 'fortnightly', id
  from public.savings_goal where name = 'Ring';

set local role authenticated;
select public.leave_household();
reset role;
set constraints all immediate;
select set_config('ug.bob_hid', (select household_id::text from public.members where id = :'bob'), false);

do $$ begin
  assert (
    select household_id = current_setting('ug.bob_hid')::uuid and managed_by = 'up' and queue_position = 7
      and linked_account_id = '48100000-0000-0000-0000-000000000003'
    from public.savings_goal where name = 'Ring'
  ), 'a leaver''s goals move with their savers, settings and all';
  assert (select household_id = current_setting('ug.hid')::uuid and goal_id is null
    from public.budget_line where id = '48300000-0000-0000-0000-000000000003'),
    'the shared line that funded one stays, unlinked';
  assert (select household_id = current_setting('ug.hid')::uuid and managed_by = 'up'
    from public.savings_goal where name = 'House' and household_id = current_setting('ug.hid')::uuid),
    'the joint goal stays with the household';
  assert (select g.managed_by = 'up' and a.household_id = g.household_id
    from public.savings_goal g join public.accounts a on a.id = g.linked_account_id
    where g.name = 'House' and g.household_id = current_setting('ug.bob_hid')::uuid),
    'the leaver takes a copy of it on their copy of its saver, still managed by Up';
end $$;

-- ── Deleting a member and a household ────────────────────────────────────────

update public.members set up_connected_at = null where id = :'alice';
do $$ begin
  assert (select managed_by is null from public.savings_goal
    where name = 'House' and household_id = current_setting('ug.hid')::uuid),
    'a joint goal is handed back once nobody syncs it';
end $$;
delete from public.households where id = current_setting('ug.bob_hid')::uuid;
do $$ begin
  assert not exists (select 1 from public.savings_goal where name = 'Ring'),
    'a household''s goals go with it';
end $$;

rollback;
