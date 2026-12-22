-- Assertions for the cadence a pay split is confirmed for: a confirmation keeps
-- its amount and cadence beside a true fortnightly equivalent; a client that
-- writes only the fortnightly amount confirms a fortnightly split, on a new row
-- and over a monthly one; and nobody confirms a split outside their household.
--
-- Any failed assertion aborts the script (psql ON_ERROR_STOP). Wrapped in a
-- transaction and rolled back.

\set ON_ERROR_STOP on
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '12000000-0000-0000-0000-000000000001', 'authenticated', 'authenticated', 'split-alice@example.com'),
  ('00000000-0000-0000-0000-000000000000', '12000000-0000-0000-0000-000000000002', 'authenticated', 'authenticated', 'split-mallory@example.com'),
  ('00000000-0000-0000-0000-000000000000', '12000000-0000-0000-0000-000000000003', 'authenticated', 'authenticated', 'split-nobody@example.com');

-- The account's confirmation, as `fortnightly cadence cents`.
create function pg_temp.split() returns text language sql as $$
  select s.confirmed_fortnightly_cents || ' ' || s.confirmed_cadence || ' ' || coalesce(s.confirmed_cents::text, '-')
  from public.pay_split s where s.account_id = '12000000-0000-0000-0000-0000000000a1';
$$;
-- The upsert PostgREST runs for a client that knows only the fortnightly amount.
create function pg_temp.old_client_confirms(p_cents bigint) returns void language sql as $$
  insert into public.pay_split (household_id, account_id, confirmed_fortnightly_cents, confirmed_at)
    values (current_setting('ps.hid')::uuid, '12000000-0000-0000-0000-0000000000a1', p_cents, now())
    on conflict (household_id, account_id) do update set
      household_id = excluded.household_id, account_id = excluded.account_id,
      confirmed_fortnightly_cents = excluded.confirmed_fortnightly_cents,
      confirmed_at = excluded.confirmed_at;
$$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"12000000-0000-0000-0000-000000000002","email":"split-mallory@example.com"}', true);
select public.create_household('Elsewhere', 'Mallory');
select set_config('request.jwt.claims', '{"sub":"12000000-0000-0000-0000-000000000001","email":"split-alice@example.com"}', true);
select public.create_household('Home', 'Alice') as hid \gset
select set_config('ps.hid', :'hid', false);

reset role;
insert into public.accounts (id, household_id, name, type, source)
  values ('12000000-0000-0000-0000-0000000000a1', :'hid', 'Bills', 'transaction', 'manual');
set local role authenticated;

-- ── A client that writes only the fortnightly amount ──

select pg_temp.old_client_confirms(40000);
do $$ begin
  assert pg_temp.split() = '40000 fortnightly -', 'a fortnightly amount alone confirms a fortnightly split';
end $$;

-- ── Confirming for a cadence ──

select public.confirm_pay_split('12000000-0000-0000-0000-0000000000a1', 87000, 'monthly');
do $$ begin
  assert pg_temp.split() = '40154 monthly 87000', 'a monthly split keeps its amount beside its fortnightly equivalent';
end $$;
select public.confirm_pay_split('12000000-0000-0000-0000-0000000000a1', 87000, 'monthly');
do $$ begin
  assert pg_temp.split() = '40154 monthly 87000', 'confirming again keeps the cadence';
end $$;
select public.confirm_pay_split('12000000-0000-0000-0000-0000000000a1', 20000, 'weekly');
do $$ begin
  assert pg_temp.split() = '40000 weekly 20000', 'a weekly split is half its fortnightly equivalent';
end $$;
select public.confirm_pay_split('12000000-0000-0000-0000-0000000000a1', 40500, 'fortnightly');
do $$ begin
  assert pg_temp.split() = '40500 fortnightly -', 'a fortnightly split holds its amount once';
end $$;

-- ── A fortnightly-only client over a monthly confirmation ──

select public.confirm_pay_split('12000000-0000-0000-0000-0000000000a1', 87000, 'monthly');
select pg_temp.old_client_confirms(40500);
do $$ begin
  assert pg_temp.split() = '40500 fortnightly -', 'a fortnightly write over a monthly split confirms a fortnightly one';
end $$;
select public.confirm_pay_split('12000000-0000-0000-0000-0000000000a1', 87000, 'monthly');
select pg_temp.old_client_confirms(40154);
do $$ begin
  assert pg_temp.split() = '40154 fortnightly -', 'so does one writing the equivalent already stored';
end $$;

-- ── Refusals ──

do $$ begin
  perform public.confirm_pay_split('12000000-0000-0000-0000-0000000000a1', 100, 'annual');
  assert false, 'an unsupported cadence is refused';
exception when check_violation then
  assert sqlerrm = 'pay_split_cadence_invalid', 'refused with its own code';
end $$;
do $$ begin
  update public.pay_split set confirmed_cadence = 'monthly';
  assert false, 'a monthly cadence without its amount is refused';
exception when check_violation then null;
end $$;

select set_config('request.jwt.claims', '{"sub":"12000000-0000-0000-0000-000000000002","email":"split-mallory@example.com"}', true);
do $$ begin
  perform public.confirm_pay_split('12000000-0000-0000-0000-0000000000a1', 100, 'monthly');
  assert false, 'another household''s account is refused';
exception when foreign_key_violation then null;
end $$;

select set_config('request.jwt.claims', '{"sub":"12000000-0000-0000-0000-000000000003","email":"split-nobody@example.com"}', true);
do $$ begin
  perform public.confirm_pay_split('12000000-0000-0000-0000-0000000000a1', 100, 'monthly');
  assert false, 'a caller with no household is refused';
exception when raise_exception then
  assert sqlerrm = 'caller has no household', 'refused with its own message';
end $$;

reset role;
do $$ begin
  assert pg_temp.split() = '40154 fortnightly -', 'the household''s own split is untouched';
  assert not has_function_privilege('anon', 'public.confirm_pay_split(uuid,bigint,public.frequency)', 'execute'),
    'signed-out callers cannot confirm a split';
end $$;

rollback;
