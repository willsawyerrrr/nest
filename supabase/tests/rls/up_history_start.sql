-- Where a member's Up history starts: stored with the token, never by a client,
-- and read again from when it reaches further back than what an account holds.

\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email) values
  ('66000000-0000-0000-0000-000000000001', 'hist-alice@example.com'),
  ('66000000-0000-0000-0000-000000000002', 'hist-bob@example.com'),
  ('66000000-0000-0000-0000-000000000003', 'hist-carol@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"66000000-0000-0000-0000-000000000001","email":"hist-alice@example.com"}', true);
select public.create_household('History Household', 'Alice') as hid \gset
select id as alice from public.members where household_id = :'hid' \gset
select set_config('request.jwt.claims', '{"sub":"66000000-0000-0000-0000-000000000003","email":"hist-carol@example.com"}', true);
select public.create_household('Other History Household', 'Carol') as other_hid \gset
reset role;
insert into public.members (household_id, user_id, name)
  values (:'hid', '66000000-0000-0000-0000-000000000002', 'Bob') returning id as bob \gset
select set_config('test.alice', :'alice', true), set_config('test.bob', :'bob', true);

insert into public.accounts (household_id, owner_member_id, name, type, source, external_id, ledger_read_through) values
  (:'hid', :'alice', 'Alice spending', 'transaction', 'up', 'hist-alice', '2026-11-01'),
  (:'hid', :'bob', 'Bob spending', 'transaction', 'up', 'hist-bob', '2026-11-01'),
  (:'hid', null, 'Joint', 'transaction', 'up', 'hist-joint', '2026-11-01'),
  (:'hid', :'alice', 'Alice unread', 'transaction', 'up', 'hist-unread', null),
  (:'other_hid', null, 'Other joint', 'transaction', 'up', 'hist-other', '2026-11-01');

create function pg_temp.pending() returns text language sql as $$
  select coalesce(string_agg(external_id, ',' order by external_id), '')
  from public.accounts where external_id like 'hist-%' and ledger_resync_pending
$$;
create function pg_temp.settle() returns void language sql as $$
  update public.accounts set ledger_resync_pending = false where external_id like 'hist-%'
$$;

-- ── A first start re-reads the member's own and joint accounts already read ──

select public.store_up_token(:'alice', 'alice-token', '2026-07-01');
do $$ begin
  assert (select up_history_start from public.members where id = current_setting('test.alice')::uuid) = '2026-07-01',
    'the start should be stored with the token';
  assert pg_temp.pending() = 'hist-alice,hist-joint',
    format('only accounts the member reads should be read again, got %s', pg_temp.pending());
end $$;
select pg_temp.settle();

-- ── A later, equal or absent start re-reads nothing ──────────────────────────

select public.store_up_token(:'alice', 'alice-token', '2026-07-01');
select public.store_up_token(:'alice', 'alice-token');
do $$ begin
  assert pg_temp.pending() = '', format('nothing should be read again, got %s', pg_temp.pending());
  assert (select up_history_start from public.members where id = current_setting('test.alice')::uuid) = '2026-07-01',
    'a token stored without a start should keep the stored one';
end $$;

-- ── A partner's start reaches the joint account only when it is earlier ──────

select public.store_up_token(:'bob', 'bob-token', '2026-10-01');
do $$ begin
  assert pg_temp.pending() = 'hist-bob',
    format('a later partner start should leave the joint account, got %s', pg_temp.pending());
end $$;
select pg_temp.settle();
select public.clear_up_token(:'bob');
select public.store_up_token(:'bob', 'bob-token', '1970-01-01');
do $$ begin
  assert pg_temp.pending() = 'hist-bob,hist-joint',
    format('an earlier partner start should re-read the joint account, got %s', pg_temp.pending());
end $$;
select pg_temp.settle();

-- ── A disconnected partner's start covers nothing ────────────────────────────

select public.clear_up_token(:'bob');
select public.store_up_token(:'alice', 'alice-token', '2026-01-01');
do $$ begin
  assert pg_temp.pending() = 'hist-alice,hist-joint',
    format('a disconnected partner should not count, got %s', pg_temp.pending());
end $$;

-- ── A client can neither write the start nor call the RPC ────────────────────

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"66000000-0000-0000-0000-000000000001","email":"hist-alice@example.com"}', true);
do $$ begin
  update public.members set up_history_start = '1970-01-01' where id = current_setting('test.alice')::uuid;
  raise exception 'FAIL: a client wrote up_history_start';
exception when insufficient_privilege then null;
end $$;
do $$ begin
  perform public.store_up_token(current_setting('test.alice')::uuid, 'forged', '1970-01-01');
  raise exception 'FAIL: a client called store_up_token';
exception when insufficient_privilege then null;
end $$;
reset role;

rollback;
