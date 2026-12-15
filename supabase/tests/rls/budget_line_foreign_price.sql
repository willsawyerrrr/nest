-- Assertions for budget lines priced in another currency.
--
-- Any failed assertion aborts the script (psql ON_ERROR_STOP). Wrapped in a
-- transaction and rolled back.

\set ON_ERROR_STOP on
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '3f000000-0000-0000-0000-000000000001', 'authenticated', 'authenticated', 'ada@example.com'),
  ('00000000-0000-0000-0000-000000000000', '3f000000-0000-0000-0000-000000000002', 'authenticated', 'authenticated', 'bea@example.com');

set local role service_role;
select public.apply_exchange_rates('{"USD": 0.6485, "JPY": 104.97}', '2026-12-14');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"3f000000-0000-0000-0000-000000000001","email":"ada@example.com"}', true);
select public.create_household('Home', 'Ada') as hid \gset
select set_config('fp.hid', :'hid', false);
select id as mid from public.members where household_id = :'hid' \gset
select set_config('fp.mid', :'mid', false);

insert into public.budget_line (household_id, line_group, name, amount_cents, frequency, foreign_currency, foreign_amount_cents)
  values (:'hid', 'wants', 'Supabase', 0, 'monthly', 'USD', 27_50)
  returning id as line \gset
select set_config('fp.line', :'line', false);

create function pg_temp.line() returns public.budget_line language sql as $$
  select * from public.budget_line where id = current_setting('fp.line')::uuid
$$;

-- ── Converting ───────────────────────────────────────────────────────────────

do $$
declare
  v_hid uuid := current_setting('fp.hid')::uuid;
  v_id uuid := current_setting('fp.line')::uuid;
  v_yen bigint;
begin
  assert (pg_temp.line()).amount_cents = 42_41, 'US$27.50 at 0.6485 is $42.41';

  insert into public.budget_line (household_id, line_group, name, amount_cents, frequency, foreign_currency, foreign_amount_cents)
    values (v_hid, 'wants', 'Manga', 1, 'monthly', 'JPY', 1_000_00) returning amount_cents into v_yen;
  assert v_yen = 9_53, 'a currency with no minor unit is held in hundredths too';

  update public.budget_line set name = 'Supabase Pro' where id = v_id;
  assert (pg_temp.line()).foreign_amount_cents = 27_50, 'an unrelated edit keeps the foreign price';

  update public.budget_line set foreign_amount_cents = 55_00 where id = v_id;
  assert (pg_temp.line()).amount_cents = 84_81, 'a changed foreign price converts again';

  update public.budget_line set amount_cents = 50_00 where id = v_id;
  assert (pg_temp.line()).amount_cents = 50_00 and (pg_temp.line()).foreign_currency is null
    and (pg_temp.line()).foreign_amount_cents is null, 'a typed AUD amount makes it an AUD line';

  update public.budget_line set foreign_currency = 'USD', foreign_amount_cents = 27_50 where id = v_id;
  assert (pg_temp.line()).amount_cents = 42_41, 'an AUD line takes a foreign price';
end $$;

-- ── Refusals ─────────────────────────────────────────────────────────────────

do $$
declare
  v_hid uuid := current_setting('fp.hid')::uuid;
  v_id uuid := current_setting('fp.line')::uuid;
begin
  begin
    update public.budget_line set foreign_amount_cents = null where id = v_id;
    raise exception 'expected a half-set price to be refused';
  exception when check_violation then null;
  end;
  begin
    update public.budget_line set foreign_amount_cents = -1 where id = v_id;
    raise exception 'expected a negative price to be refused';
  exception when check_violation then null;
  end;
  begin
    update public.budget_line set foreign_currency = 'XXX' where id = v_id;
    raise exception 'expected a currency with no rate to be refused';
  exception when foreign_key_violation then null;
  end;
  begin
    insert into public.budget_line (household_id, line_group, name, amount_cents, frequency, is_gift_line, foreign_currency, foreign_amount_cents)
      values (v_hid, 'wants', 'Gifts', 0, 'annual', true, 'USD', 1_00);
    raise exception 'expected a derived line to be refused a foreign price';
  exception when check_violation then null;
  end;
  begin
    insert into public.exchange_rate values ('EUR', 0.6, '2026-12-14');
    raise exception 'expected a member to be refused writing a rate';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.apply_exchange_rates('{"USD": 1}', '2026-12-15');
    raise exception 'expected a member to be refused applying rates';
  exception when insufficient_privilege then null;
  end;
  assert (select count(*) from public.exchange_rate) = 2, 'a member reads the rates';
end $$;

-- ── Changing from a date ─────────────────────────────────────────────────────

select set_config('fp.today', public.caller_household_today()::text, false);

do $$
declare
  v_hid uuid := current_setting('fp.hid')::uuid;
  v_today date := current_setting('fp.today')::date;
  v_old uuid;
  v_new public.budget_line;
begin
  for i in 1..4 loop
    insert into public.budget_line (household_id, line_group, name, amount_cents, frequency, starts_on, foreign_currency, foreign_amount_cents)
      values (v_hid, 'wants', 'Plan', 0, 'monthly', v_today - 30, 'USD', 27_50) returning id into v_old;
    v_old := public.change_budget_line_from(
      v_old, v_today, 'wants', 'Plan', case i when 2 then 60_00 else 42_41 end, 'monthly', null,
      case i
        when 3 then '{"foreign_currency": "USD", "foreign_amount_cents": 5500}'::jsonb
        when 4 then '{"foreign_currency": null, "foreign_amount_cents": null}'::jsonb
        else '{}'::jsonb
      end);
    select * into v_new from public.budget_line where id = v_old;
    case i
      when 1 then assert v_new.foreign_amount_cents = 27_50, 'an unchanged amount carries the foreign price';
      when 2 then assert v_new.foreign_currency is null and v_new.amount_cents = 60_00, 'a changed AUD amount drops it';
      when 3 then assert v_new.foreign_amount_cents = 55_00 and v_new.amount_cents = 84_81, 'a given price converts';
      when 4 then assert v_new.foreign_currency is null and v_new.amount_cents = 42_41, 'a null price is AUD';
    end case;
  end loop;
end $$;

-- ── Planning mode ────────────────────────────────────────────────────────────

select gen_random_uuid() as planned \gset
select set_config('fp.planned', :'planned', false);
select public.commit_planning_changes(
  p_budget_line_creates := jsonb_build_array(jsonb_build_object(
    'id', :'planned', 'household_id', :'hid', 'line_group', 'wants', 'name', 'Figma',
    'amount_cents', 1, 'frequency', 'monthly', 'foreign_currency', 'USD', 'foreign_amount_cents', 10_00)),
  p_budget_line_updates := jsonb_build_object(:'line', jsonb_build_object(
    'name', 'Supabase', 'amount_cents', 41_00, 'foreign_currency', 'USD', 'foreign_amount_cents', 27_50)));

do $$
begin
  assert (select amount_cents from public.budget_line where id = current_setting('fp.planned')::uuid) = 15_42,
    'a planned create converts';
  assert (pg_temp.line()).foreign_amount_cents = 27_50 and (pg_temp.line()).amount_cents = 42_41,
    'a held conversion at an earlier rate leaves the foreign price and its figure';
end $$;

select public.commit_planning_changes(
  p_budget_line_updates := jsonb_build_object(:'planned', jsonb_build_object(
    'amount_cents', 20_00, 'foreign_currency', null, 'foreign_amount_cents', null)));
do $$
begin
  assert (select amount_cents = 20_00 and foreign_currency is null from public.budget_line
    where id = current_setting('fp.planned')::uuid), 'a planned update returns a line to AUD';
end $$;

-- ── Refreshing the rates ─────────────────────────────────────────────────────

-- A second member, so Ada's allowance can be drawn from.
reset role;
insert into public.members (household_id, user_id, name, email)
  values (:'hid', '3f000000-0000-0000-0000-000000000002', 'Bea', 'bea@example.com');
set local role authenticated;
update public.member_allowance set amount_cents = 43_00, frequency = 'monthly' where member_id = :'mid';
insert into public.budget_line (household_id, line_group, name, amount_cents, frequency, allowance_member_id, foreign_currency, foreign_amount_cents)
  values (:'hid', 'discretionary', 'Game', 0, 'monthly', :'mid', 'USD', 27_50)
  returning id as drawn \gset
select set_config('fp.drawn', :'drawn', false);

do $$
begin
  update public.budget_line set foreign_amount_cents = 30_00 where id = current_setting('fp.drawn')::uuid;
  raise exception 'expected a foreign price past the allowance to be refused';
exception when check_violation then
  assert sqlerrm = 'allowance_overdrawn', sqlerrm;
end $$;

set local role service_role;
select public.apply_exchange_rates('{"USD": 0.6}', '2026-12-15');
select public.apply_exchange_rates('{"USD": 0.9}', '2026-12-13');
reset role;

do $$
begin
  assert (select units_per_aud from public.exchange_rate where currency = 'USD') = 0.6,
    'an older day never replaces a newer one';
  assert (pg_temp.line()).amount_cents = 45_83 and (pg_temp.line()).foreign_amount_cents = 27_50,
    'a new rate reprices a live line';
  assert (select amount_cents from public.budget_line where id = current_setting('fp.drawn')::uuid) = 42_41,
    'a line its allowance cannot cover keeps its last figure';
  assert (select bool_and(amount_cents = 42_41) from public.budget_line
    where household_id = current_setting('fp.hid')::uuid and retired_on is not null),
    'a retired line keeps the figure it was budgeted at';
end $$;

rollback;
