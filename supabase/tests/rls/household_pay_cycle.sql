-- Assertions for the dated household pay cycle: a new household opens on
-- fortnightly, whichever path creates it; a member changes the cycle from today
-- or a coming day, replacing a same-day or pending change and keeping history;
-- invalid changes are refused; and nobody outside the household reads or writes it.
--
-- Any failed assertion aborts the script (psql ON_ERROR_STOP). Wrapped in a
-- transaction and rolled back.

\set ON_ERROR_STOP on
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '11900000-0000-0000-0000-000000000001', 'authenticated', 'authenticated', 'cycle-alice@example.com'),
  ('00000000-0000-0000-0000-000000000000', '11900000-0000-0000-0000-000000000002', 'authenticated', 'authenticated', 'cycle-mallory@example.com'),
  ('00000000-0000-0000-0000-000000000000', '11900000-0000-0000-0000-000000000003', 'authenticated', 'authenticated', 'cycle-bob@example.com'),
  ('00000000-0000-0000-0000-000000000000', '11900000-0000-0000-0000-000000000004', 'authenticated', 'authenticated', 'cycle-nobody@example.com');

-- The cycle rows of a household, as `valid_from cadence anchor`, days relative to today.
create function pg_temp.cycles(p_household_id uuid) returns text language sql as $$
  select string_agg(
    case when c.valid_from = '1970-01-01' then 'start'
      else (c.valid_from - public.household_today(p_household_id))::text end
    || ' ' || c.cadence || ' ' || coalesce(c.payday_anchor::text, '-'), ', ' order by c.valid_from)
  from public.household_pay_cycle c where c.household_id = p_household_id;
$$;
create function pg_temp.today() returns date language sql as $$
  select public.household_today(current_setting('pc.hid')::uuid);
$$;
grant execute on function public.household_today(uuid) to authenticated;

-- ── The backfill leaves no household without a cycle ──

do $$ begin
  assert not exists (
    select 1 from public.households h
    where not exists (select 1 from public.household_pay_cycle c where c.household_id = h.id)
  ), 'every household has a pay cycle';
end $$;

-- ── A new household opens on fortnightly ──

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11900000-0000-0000-0000-000000000002","email":"cycle-mallory@example.com"}', true);
select public.create_household('Elsewhere', 'Mallory') as mhid \gset
select set_config('pc.mhid', :'mhid', false);
select set_config('request.jwt.claims', '{"sub":"11900000-0000-0000-0000-000000000001","email":"cycle-alice@example.com"}', true);
select public.create_household('Home', 'Alice') as hid \gset
select set_config('pc.hid', :'hid', false);
do $$ begin
  assert pg_temp.cycles(current_setting('pc.hid')::uuid) = 'start fortnightly -',
    'a new household opens on fortnightly with no anchor';
end $$;

-- ── Changing the cycle ──

select public.set_household_pay_cycle('monthly', '2026-01-31');
do $$ begin
  assert pg_temp.cycles(current_setting('pc.hid')::uuid) = 'start fortnightly -, 0 monthly 2026-01-31',
    'a change starts today and keeps the cycle before it';
end $$;

select public.set_household_pay_cycle('weekly', '2026-01-02');
do $$ begin
  assert pg_temp.cycles(current_setting('pc.hid')::uuid) = 'start fortnightly -, 0 weekly 2026-01-02',
    'a second change the same day replaces the first';
end $$;

select public.set_household_pay_cycle('monthly', '2026-01-15', pg_temp.today() + 10);
select public.set_household_pay_cycle('monthly', '2026-01-20', pg_temp.today() + 30);
do $$ begin
  assert pg_temp.cycles(current_setting('pc.hid')::uuid)
    = 'start fortnightly -, 0 weekly 2026-01-02, 30 monthly 2026-01-20',
    'a later pending change replaces an earlier one';
end $$;
select public.set_household_pay_cycle('monthly', '2026-01-12', pg_temp.today() + 5);
do $$ begin
  assert pg_temp.cycles(current_setting('pc.hid')::uuid)
    = 'start fortnightly -, 0 weekly 2026-01-02, 5 monthly 2026-01-12',
    'an earlier pending change replaces a later one';
end $$;

select public.set_household_pay_cycle('weekly', '2026-01-02');
do $$ begin
  assert pg_temp.cycles(current_setting('pc.hid')::uuid) = 'start fortnightly -, 0 weekly 2026-01-02',
    'a pending change is cancelled by setting the cycle in force';
end $$;
select public.set_household_pay_cycle('fortnightly');
do $$ begin
  assert pg_temp.cycles(current_setting('pc.hid')::uuid) = 'start fortnightly -',
    'undoing a same-day change leaves no row behind';
end $$;

-- ── Refusals ──

do $$
declare
  v_bad text;
begin
  foreach v_bad in array array['quarterly', 'annual', 'every_n_weeks'] loop
    begin
      perform public.set_household_pay_cycle(v_bad::public.frequency);
      assert false, v_bad || ' is refused';
    exception when check_violation then
      assert sqlerrm = 'pay_cycle_cadence_invalid', sqlerrm;
    end;
  end loop;
end $$;
do $$ begin
  perform public.set_household_pay_cycle('monthly', null, pg_temp.today() - 1);
  assert false, 'a change before today is refused';
exception when check_violation then
  assert sqlerrm = 'pay_cycle_from_past', sqlerrm;
end $$;

-- The table is written only through the function.
do $$ begin
  insert into public.household_pay_cycle (household_id, valid_from, cadence)
    values (current_setting('pc.hid')::uuid, '2026-01-01', 'weekly');
  assert false, 'a member cannot insert directly';
exception when insufficient_privilege then null;
end $$;
do $$ begin
  update public.household_pay_cycle set cadence = 'weekly';
  assert false, 'a member cannot update directly';
exception when insufficient_privilege then null;
end $$;
do $$ begin
  delete from public.household_pay_cycle;
  assert false, 'a member cannot delete directly';
exception when insufficient_privilege then null;
end $$;

-- ── Another household ──

select set_config('request.jwt.claims', '{"sub":"11900000-0000-0000-0000-000000000002","email":"cycle-mallory@example.com"}', true);
select public.set_household_pay_cycle('weekly');
do $$ begin
  assert (select count(distinct household_id) from public.household_pay_cycle) = 1
    and pg_temp.cycles(current_setting('pc.hid')::uuid) is null,
    'a member reads only their own household''s cycle';
  assert pg_temp.cycles(current_setting('pc.mhid')::uuid) = 'start fortnightly -, 0 weekly -',
    'a member changes their own household''s cycle';
end $$;

select set_config('request.jwt.claims', '{"sub":"11900000-0000-0000-0000-000000000004","email":"cycle-nobody@example.com"}', true);
do $$
declare
  v_refused boolean := false;
begin
  begin
    perform public.set_household_pay_cycle('weekly');
  exception when raise_exception then v_refused := true;
  end;
  assert v_refused, 'a user with no household changes nothing';
end $$;

-- ── A second member shares the cycle, and leaving opens a new one ──

select set_config('request.jwt.claims', '{"sub":"11900000-0000-0000-0000-000000000001","email":"cycle-alice@example.com"}', true);
select invite_code as code from public.create_invite_code() \gset
select set_config('request.jwt.claims', '{"sub":"11900000-0000-0000-0000-000000000003","email":"cycle-bob@example.com"}', true);
select public.join_household(:'code', 'Bob');
select public.set_household_pay_cycle('monthly', '2026-01-15');
select set_config('request.jwt.claims', '{"sub":"11900000-0000-0000-0000-000000000001","email":"cycle-alice@example.com"}', true);
do $$ begin
  assert pg_temp.cycles(current_setting('pc.hid')::uuid) = 'start fortnightly -, 0 monthly 2026-01-15',
    'every member sees a change any of them makes';
end $$;
select set_config('request.jwt.claims', '{"sub":"11900000-0000-0000-0000-000000000003","email":"cycle-bob@example.com"}', true);
select public.leave_household();
do $$ begin
  assert (select string_agg(cadence::text, ',') from public.household_pay_cycle) = 'fortnightly',
    'the household a leaver opens starts on fortnightly';
end $$;

reset role;
do $$ begin
  assert pg_temp.cycles(current_setting('pc.mhid')::uuid) = 'start fortnightly -, 0 weekly -'
    and pg_temp.cycles(current_setting('pc.hid')::uuid) = 'start fortnightly -, 0 monthly 2026-01-15',
    'no change crosses households';
end $$;

rollback;
