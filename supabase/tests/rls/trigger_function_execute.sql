-- Assertions that no client role can execute a SECURITY DEFINER trigger function,
-- and that the triggers still fire on a signed-in member's writes.
--
-- The grants are asserted over the whole schema, so a trigger function added
-- without its revoke fails. Firing is read from Postgres's own call counts for the
-- transaction; what each trigger does is asserted by the suites that own it. The
-- migration is also rerun against a stand-in for `rls_auto_enable`, which only the
-- hosted project has.
--
-- Any failed assertion aborts the script (psql ON_ERROR_STOP). Wrapped in a
-- transaction and rolled back.

\set ON_ERROR_STOP on
begin;

-- ── The hosted project's event trigger function ──────────────────────────────

create function public.rls_auto_enable() returns event_trigger
  language plpgsql security definer set search_path = 'pg_catalog'
as $$ begin end $$;
\ir ../../migrations/20270110000000_revoke_trigger_function_execute.sql

-- ── No client role can execute one ───────────────────────────────────────────

do $$
declare v_bad text;
begin
  select string_agg(format('%s by %s', p.oid::regprocedure, r.role), ', ' order by p.proname, r.role)
    into v_bad
  from pg_proc p
  cross join unnest(array['public', 'anon', 'authenticated']) as r (role)
  where p.pronamespace = 'public'::regnamespace
    and p.prosecdef
    and p.prorettype in ('trigger'::regtype, 'event_trigger'::regtype)
    and has_function_privilege(r.role, p.oid, 'execute');
  assert v_bad is null, format('trigger functions a client role can execute: %s', v_bad);
  raise notice 'PASS: no client role can execute a SECURITY DEFINER trigger function';
end $$;

-- ── They still fire for a signed-in member ───────────────────────────────────

set local track_functions = 'all';

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '97000000-0000-0000-0000-000000000001', 'authenticated', 'authenticated', 'fire-alice@example.com'),
  ('00000000-0000-0000-0000-000000000000', '97000000-0000-0000-0000-000000000002', 'authenticated', 'authenticated', 'fire-bob@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"97000000-0000-0000-0000-000000000001","email":"fire-alice@example.com"}', true);
select public.create_household('Trigger House', 'Alice') as hid \gset
select id as alice from public.members where household_id = :'hid' \gset
-- An allowance needs a household of two.
select invite_code as code from public.create_invite_code() \gset
select set_config('request.jwt.claims', '{"sub":"97000000-0000-0000-0000-000000000002","email":"fire-bob@example.com"}', true);
select public.join_household(:'code', 'Bob');
select set_config('request.jwt.claims', '{"sub":"97000000-0000-0000-0000-000000000001","email":"fire-alice@example.com"}', true);

insert into public.accounts (household_id, name, type) values (:'hid', 'Joint', 'transaction');

insert into public.breakdown (household_id, name, line_group) values (:'hid', 'Meds', 'needs')
  returning id as meds \gset
insert into public.breakdown_item (household_id, breakdown_id, name, amount_cents, frequency)
  values (:'hid', :'meds', 'Script', 10_00, 'weekly');
update public.breakdown set name = 'Medicine' where id = :'meds';

insert into public.gift_recipient (household_id, name) values (:'hid', 'Mum') returning id as mum \gset
insert into public.gift_occasion (household_id, name) values (:'hid', 'Christmas') returning id as xmas \gset
insert into public.gift_budget (household_id, recipient_id, occasion_id, budgeted_amount_cents)
  values (:'hid', :'mum', :'xmas', 100_00);
insert into public.gift_discretionary_budget (household_id, budgeted_amount_cents)
  values (:'hid', 50_00) returning id as adhoc \gset
insert into public.gift_purchase
  (household_id, gift_discretionary_budget_id, recipient_id, amount_cents, description, purchased_on)
  values (:'hid', :'adhoc', :'mum', 20_00, 'Flowers', '2026-12-01');
set constraints public.gift_purchase_transaction_total immediate;
delete from public.gift_recipient where id = :'mum';

update public.member_allowance set amount_cents = 100_00, frequency = 'fortnightly' where member_id = :'alice';
insert into public.budget_line (household_id, line_group, name, amount_cents, frequency, allowance_member_id)
  values (:'hid', 'discretionary', 'Books', 10_00, 'fortnightly', :'alice');

reset role;

-- Members hold no delete grant on an allowance, so its guard meets only the owner.
-- The refusal is the proof: a call that raises goes uncounted.
do $$ begin
  delete from public.member_allowance;
  raise exception 'FAIL: the owner deleted an allowance';
exception when check_violation then
  raise notice 'PASS: the allowance delete guard fires';
end $$;

do $$
declare v_silent text;
begin
  select string_agg(f.name, ', ' order by f.name) into v_silent
  from unnest(array[
    'add_member_allowance',
    'add_member_gift_recipient',
    'budget_line_normalize_derived',
    'check_gift_purchase_transaction_total',
    'prevent_allowance_overdraw_by_allowance',
    'prevent_allowance_overdraw_by_line',
    'reconcile_on_account',
    'reconcile_on_breakdown',
    'reconcile_on_breakdown_item',
    'reconcile_on_gift_budget',
    'reconcile_on_gift_discretionary_budget',
    'reconcile_on_gift_recipient',
    'reconcile_on_member'
  ]) as f (name)
  where not exists (
    select 1 from pg_stat_xact_user_functions s
    where s.schemaname = 'public' and s.funcname = f.name and s.calls > 0
  );
  assert v_silent is null, format('trigger functions that did not fire: %s', v_silent);
  raise notice 'PASS: every other trigger fires for a signed-in member';
end $$;

rollback;
