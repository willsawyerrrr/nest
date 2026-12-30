-- Assertions for payee_categories, which counts the Up categories a payee's
-- transactions hold so the transaction-review prompt can suggest likely ones.
--
-- A payee matches trimmed and ignoring case. Counts are per account, for the
-- household and payees asked about, never a transaction flagged as wrongly
-- categorised or one a gift purchase links. service_role alone may call it.
--
-- Any failed assertion aborts the script (psql ON_ERROR_STOP). Wrapped in a
-- transaction and rolled back.

\set ON_ERROR_STOP on
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '87900000-0000-0000-0000-000000000001', 'authenticated', 'authenticated', 'history-alice@example.com'),
  ('00000000-0000-0000-0000-000000000000', '87900000-0000-0000-0000-000000000002', 'authenticated', 'authenticated', 'history-carol@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"87900000-0000-0000-0000-000000000001","email":"history-alice@example.com"}', true);
select public.create_household('History Household', 'Alice') as hid \gset
select set_config('history.hid', :'hid', false);
select id as amid from public.members where household_id = :'hid'::uuid \gset

select set_config('request.jwt.claims', '{"sub":"87900000-0000-0000-0000-000000000002","email":"history-carol@example.com"}', true);
select public.create_household('Carol History Household', 'Carol') as chid \gset

reset role;

insert into public.accounts (household_id, owner_member_id, name, type, source, external_id) values
  (:'hid', null, 'Joint', 'transaction', 'up', 'history-joint'),
  (:'hid', :'amid', 'Alice''s Spending', 'transaction', 'up', 'history-alice'),
  (:'chid', null, 'Carol''s Spending', 'transaction', 'up', 'history-carol');

insert into public.transactions
  (household_id, account_id, posted_at, amount_cents, description, kind, source, external_id,
   external_category, category_flagged_wrong_at)
  select a.household_id, a.id, now(), -10_00, v.description,
    'expense', 'up', 'history-tx-' || v.n, v.category, case when v.flagged then now() end
  from (values
    (1, 'history-joint', 'Servo', 'fuel', false),
    (2, 'history-joint', ' SERVO ', 'fuel', false),
    (3, 'history-joint', 'Servo', 'groceries', false),
    (4, 'history-alice', 'Servo', 'takeaway', false),
    (5, 'history-joint', 'Servo', 'booze', true),
    (6, 'history-joint', 'Servo', null, false),
    (7, 'history-joint', 'Servo', 'gifts-and-charity', false),
    (8, 'history-joint', 'Servo North', 'pets', false),
    (9, 'history-carol', 'Servo', 'hobbies', false)
  ) as v (n, account, description, category, flagged)
  join public.accounts a on a.external_id = v.account;

insert into public.gift_discretionary_budget (household_id, budgeted_amount_cents)
  values (:'hid', 100_00);
insert into public.gift_purchase
  (household_id, gift_discretionary_budget_id, amount_cents, description, purchased_on, transaction_id)
  select :'hid', gdb.id, 10_00, 'Present', current_date, t.id
  from public.gift_discretionary_budget gdb, public.transactions t
  where gdb.household_id = :'hid' and t.external_id = 'history-tx-7';

-- ── service_role counts the payee's categories, per account ──────────────────

set local role service_role;
do $$
declare
  v_rows text;
begin
  select string_agg(a.external_id || ':' || h.external_category || '=' || h.uses, ',' order by a.external_id, h.external_category)
    into v_rows
    from public.payee_categories(current_setting('history.hid')::uuid, array['servo ']) h
    join public.accounts a on a.id = h.account_id;
  assert v_rows = 'history-alice:takeaway=1,history-joint:fuel=2,history-joint:groceries=1',
    format('expected the payee''s own categories alone, got %s', v_rows);
end;
$$;
reset role;

-- ── nobody else may call it ──────────────────────────────────────────────────

do $$ begin
  assert not has_function_privilege('authenticated', 'public.payee_categories(uuid, text[])', 'execute'),
    'authenticated must not execute payee_categories';
  assert not has_function_privilege('anon', 'public.payee_categories(uuid, text[])', 'execute'),
    'anon must not execute payee_categories';
end $$;

rollback;
