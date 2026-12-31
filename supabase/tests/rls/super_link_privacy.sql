-- Assertions that a member cannot reveal a co-member's private account by linking
-- it from a super profile: a link needs an account the caller owns or a joint one,
-- while saving a profile that keeps its existing link stays open to the household.
--
-- Any failed assertion aborts the script (psql ON_ERROR_STOP). Wrapped in a
-- transaction and rolled back.

\set ON_ERROR_STOP on
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '34000000-0000-0000-0000-000000000001', 'authenticated', 'authenticated', 'super-alice@example.com'),
  ('00000000-0000-0000-0000-000000000000', '34000000-0000-0000-0000-000000000002', 'authenticated', 'authenticated', 'super-bob@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"34000000-0000-0000-0000-000000000001","email":"super-alice@example.com"}', true);
select public.create_household('Super Household', 'Alice') as hid \gset
select set_config('super.hid', :'hid', true);
select id as amid from public.members where household_id = :'hid'::uuid \gset
select set_config('super.amid', :'amid', true);
select invite_code as code from public.create_invite_code() \gset

select set_config('request.jwt.claims', '{"sub":"34000000-0000-0000-0000-000000000002","email":"super-bob@example.com"}', true);
select public.join_household(:'code', 'Bob');
select id as bmid from public.members where household_id = :'hid'::uuid and id <> :'amid'::uuid \gset
select set_config('super.bmid', :'bmid', true);

-- Alice holds an everyday account, a saver, and a super account; one saver is joint.
reset role;
insert into public.accounts (id, household_id, owner_member_id, name, type, source) values
  ('34100000-0000-0000-0000-000000000001', :'hid', :'amid', 'Alice Everyday', 'transaction', 'manual'),
  ('34100000-0000-0000-0000-000000000002', :'hid', :'amid', 'Alice Saver', 'savings', 'manual'),
  ('34100000-0000-0000-0000-000000000003', :'hid', :'amid', 'Alice Super', 'savings', 'manual'),
  ('34100000-0000-0000-0000-000000000004', :'hid', null, 'Joint Saver', 'savings', 'manual');
insert into public.account_balance (account_id, household_id, balance_cents)
  select id, household_id, 123_45 from public.accounts where household_id = :'hid';
set local role authenticated;

create function pg_temp.act_as(p_user int) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object(
    'sub', '34000000-0000-0000-0000-00000000000' || p_user)::text, true);
$$;

-- Tries to link p_account from p_member's profile the way the apps save one.
create function pg_temp.link_refused(p_member uuid, p_account uuid) returns boolean
language plpgsql as $$
begin
  insert into public.super_profile (household_id, member_id, financial_year, linked_account_id)
    values (current_setting('super.hid')::uuid, p_member, 2027, p_account)
    on conflict (member_id, financial_year) do update set linked_account_id = excluded.linked_account_id;
  return false;
exception when check_violation then
  return sqlerrm = 'super_account_not_yours';
end;
$$;

-- ── A co-member's private account cannot be linked ───────────────────────────
select pg_temp.act_as(2);
do $$
declare
  v_account uuid;
begin
  assert (select count(*) from public.account_balance) = 1, 'Bob sees only the joint balance to begin with';
  foreach v_account in array array[
    '34100000-0000-0000-0000-000000000001', '34100000-0000-0000-0000-000000000002']::uuid[]
  loop
    assert pg_temp.link_refused(current_setting('super.bmid')::uuid, v_account),
      'Bob must not link Alice''s account from his own profile';
    assert pg_temp.link_refused(current_setting('super.amid')::uuid, v_account),
      'Bob must not link Alice''s account from her profile';
  end loop;

  insert into public.super_profile (household_id, member_id, financial_year)
    values (current_setting('super.hid')::uuid, current_setting('super.bmid')::uuid, 2027);
  begin
    update public.super_profile set linked_account_id = '34100000-0000-0000-0000-000000000001'
      where member_id = current_setting('super.bmid')::uuid;
    raise exception 'FAIL: Bob repointed his profile at Alice''s account';
  exception when check_violation then
    assert sqlerrm = 'super_account_not_yours', sqlerrm;
  end;
  assert (select count(*) from public.account_balance) = 1, 'Bob still sees only the joint balance';
end $$;

-- ── A joint account and one's own can be ─────────────────────────────────────
do $$ begin
  assert not pg_temp.link_refused(current_setting('super.bmid')::uuid, '34100000-0000-0000-0000-000000000004'),
    'Bob may link the joint account';
end $$;

select pg_temp.act_as(1);
do $$ begin
  assert not pg_temp.link_refused(current_setting('super.amid')::uuid, '34100000-0000-0000-0000-000000000003'),
    'Alice may link her own account';
end $$;

-- ── A co-member may still save a profile that keeps its link ─────────────────
select pg_temp.act_as(2);
do $$ begin
  assert (select count(*) from public.account_balance) = 2, 'Bob sees the balance Alice linked as super';
  insert into public.super_profile (household_id, member_id, financial_year, fund_name, linked_account_id)
    values (current_setting('super.hid')::uuid, current_setting('super.amid')::uuid, 2027, 'New Fund',
      '34100000-0000-0000-0000-000000000003')
    on conflict (member_id, financial_year)
      do update set fund_name = excluded.fund_name, linked_account_id = excluded.linked_account_id;
  assert (select fund_name from public.super_profile where member_id = current_setting('super.amid')::uuid) = 'New Fund',
    'Bob may rename the fund on Alice''s profile';

  -- Unlinking is open to the household; linking it back is not.
  update public.super_profile set linked_account_id = null where member_id = current_setting('super.amid')::uuid;
  assert pg_temp.link_refused(current_setting('super.amid')::uuid, '34100000-0000-0000-0000-000000000003'),
    'Bob must not relink the account once nothing links it';
end $$;

rollback;
