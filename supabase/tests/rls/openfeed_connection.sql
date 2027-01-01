-- Assertions for a member's openfeed connection: household members read its
-- status and nothing else, no client reaches its tokens or RPCs, an attempt is
-- single use and bound to its member, a sync writes only under its lease, a
-- missing balance never overwrites a known one, and a revoked or disconnected
-- member's data is deleted.
--
-- Any failed assertion aborts the script (psql ON_ERROR_STOP). Wrapped in a
-- transaction and rolled back.

\set ON_ERROR_STOP on
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '71000000-0000-0000-0000-000000000001', 'authenticated', 'authenticated', 'openfeed-alice@example.com'),
  ('00000000-0000-0000-0000-000000000000', '71000000-0000-0000-0000-000000000002', 'authenticated', 'authenticated', 'openfeed-bob@example.com'),
  ('00000000-0000-0000-0000-000000000000', '71000000-0000-0000-0000-000000000003', 'authenticated', 'authenticated', 'openfeed-carol@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"71000000-0000-0000-0000-000000000001"}', true);
select public.create_household('Openfeed Household', 'Alice') as hid \gset
select set_config('request.jwt.claims', '{"sub":"71000000-0000-0000-0000-000000000003"}', true);
select public.create_household('Other Household', 'Carol') as other_hid \gset
reset role;
insert into public.members (household_id, user_id, name)
  values (:'hid', '71000000-0000-0000-0000-000000000002', 'Bob') returning id as bob \gset
select id as alice from public.members where household_id = :'hid' and name = 'Alice' \gset
select id as carol from public.members where household_id = :'other_hid' \gset
select set_config('test.hid', :'hid', false);
select set_config('test.alice', :'alice', false);
select set_config('test.bob', :'bob', false);
select set_config('test.carol', :'carol', false);

-- ── An attempt is bound to its member and state, and single use ──────────────

set local role service_role;
do $$
declare
  v_alice uuid := current_setting('test.alice')::uuid;
  v_bob uuid := current_setting('test.bob')::uuid;
begin
  perform public.begin_openfeed_connection(v_alice, 'state-1', 'verifier-1', 'https://nest.test/back', null);
  assert not exists (select 1 from public.take_openfeed_authorization(v_bob, 'state-1')),
    'another member must not consume the attempt';
  assert not exists (select 1 from public.take_openfeed_authorization(v_alice, 'state-2')),
    'a different state must not consume the attempt';
  assert (select code_verifier from public.take_openfeed_authorization(v_alice, 'state-1')) = 'verifier-1',
    'the member''s own state should consume the attempt';
  assert not exists (select 1 from public.take_openfeed_authorization(v_alice, 'state-1')),
    'an attempt must be single use';

  perform public.hold_openfeed_consent(v_alice, 'held-token');
  assert public.take_openfeed_consent(v_bob) is null, 'another member must not take a held token';
  assert public.take_openfeed_consent(v_alice) = 'held-token', 'the member should take their held token';
  assert public.take_openfeed_consent(v_alice) is null, 'a held token must be single use';
end $$;
reset role;

-- ── An expired attempt is refused and cleaned up ─────────────────────────────

select public.begin_openfeed_connection(:'alice', 'state-3', 'verifier-3', 'https://nest.test/back', null);
update public.openfeed_pending_connection set expires_at = now() - interval '1 second';
do $$ begin
  assert not exists (
    select 1 from public.take_openfeed_authorization(current_setting('test.alice')::uuid, 'state-3')),
    'an expired attempt must not be consumed';
end $$;
select public.hold_openfeed_consent(:'alice', 'expired-token');
update public.openfeed_pending_connection set expires_at = now() - interval '1 second';
select public.clear_expired_openfeed_attempts();
do $$ begin
  assert not exists (select 1 from public.openfeed_pending_connection), 'an expired attempt should be deleted';
  assert not exists (select 1 from vault.secrets where name like 'openfeed_pending_token:%'),
    'an expired attempt''s token should be deleted';
end $$;

-- ── One sync at a time, writing only under its lease ─────────────────────────

set local role service_role;
do $$
declare
  v_alice uuid := current_setting('test.alice')::uuid;
  v_first record;
  v_second record;
begin
  perform public.store_openfeed_connection(v_alice, 'token-1', 'grant-1');
  select * into v_first from public.claim_openfeed_connection(v_alice);
  assert v_first.refresh_token = 'token-1' and v_first.grant_id = 'grant-1' and v_first.member_name = 'Alice',
    'a claim should return the token, grant and member';
  assert not exists (select 1 from public.claim_openfeed_connection(v_alice)),
    'a held connection must not be claimed again';
  assert public.rotate_openfeed_token(v_alice, v_first.lease_id, 'token-2'), 'the holder should rotate the token';

  -- Reconnecting takes the connection from the sync that held it.
  perform public.store_openfeed_connection(v_alice, 'token-3', 'grant-1');
  assert not public.rotate_openfeed_token(v_alice, v_first.lease_id, 'stale'), 'a lost lease must not rotate the token';
  assert not public.save_openfeed_accounts(v_alice, v_first.lease_id, '[]', '{}'), 'a lost lease must not save';
  assert not public.end_openfeed_sync(v_alice, v_first.lease_id, 'revoked'), 'a lost lease must not end the sync';
  select * into v_second from public.claim_openfeed_connection(v_alice);
  assert v_second.refresh_token = 'token-3', 'the reconnected token should be kept';

  assert public.save_openfeed_accounts(v_alice, v_second.lease_id, '[
    {"external_id": "a", "name": "Alice''s ANZ Everyday", "type": "transaction", "currency": "AUD", "balance_cents": 10000},
    {"external_id": "b", "name": "ANZ Saver", "type": "savings", "currency": "AUD", "balance_cents": 20000},
    {"external_id": "c", "name": "ING Loan", "type": "home_loan", "currency": "AUD", "balance_cents": null}
  ]', '{ANZ,ING}'), 'the holder should save';
end $$;
reset role;

do $$ begin
  assert (select count(*) from public.accounts where source = 'openfeed'
      and owner_member_id = current_setting('test.alice')::uuid) = 3,
    'every account should belong to the connecting member';
  assert (select count(*) from public.account_balance b join public.accounts a on a.id = b.account_id
      where a.source = 'openfeed') = 2,
    'an account with no balance read should have none, not zero';
  assert (select (balances_unavailable, status, institution_names, lease_id is null, last_synced_at is not null)
      = (1, 'active', '{ANZ,ING}'::text[], true, true) from public.openfeed_connection),
    'a save should record the sync and release the lease';
end $$;

-- An expired lease can be claimed.
select public.claim_openfeed_connection(:'alice');
update public.openfeed_connection set lease_expires_at = now() - interval '1 second';
do $$ begin
  assert exists (select 1 from public.claim_openfeed_connection(current_setting('test.alice')::uuid)),
    'an expired lease should be claimable';
end $$;
select lease_id as lease from public.openfeed_connection \gset

-- ── A partial read keeps known balances; a co-member's account is left alone ─

select public.save_openfeed_accounts(:'alice', :'lease', '[
  {"external_id": "a", "name": "Alice''s ANZ Everyday", "type": "transaction", "currency": "AUD", "balance_cents": null},
  {"external_id": "b", "name": "ANZ Saver", "type": "savings", "currency": "AUD", "balance_cents": 25000}
]', '{ANZ}');
select public.store_openfeed_connection(:'bob', 'bob-token', 'grant-bob');
select lease_id as bob_lease from public.claim_openfeed_connection(:'bob') \gset
select public.save_openfeed_accounts(:'bob', :'bob_lease', '[
  {"external_id": "a", "name": "Bob''s Everyday", "type": "transaction", "currency": "AUD", "balance_cents": 1}
]', '{ANZ}');
do $$ begin
  assert (select balance_cents from public.account_balance b join public.accounts a on a.id = b.account_id
      where a.external_id = 'a' and a.source = 'openfeed') = 10000,
    'an unavailable balance must keep the known one, and a co-member must not overwrite it';
  assert (select balance_cents from public.account_balance b join public.accounts a on a.id = b.account_id
      where a.external_id = 'b' and a.source = 'openfeed') = 25000, 'a read balance should be updated';
  assert not exists (select 1 from public.accounts where external_id = 'c' and source = 'openfeed'),
    'an account no longer shared and used by nothing should be deleted';
end $$;

-- An empty read deletes nothing.
select lease_id as lease from public.claim_openfeed_connection(:'alice') \gset
select public.save_openfeed_accounts(:'alice', :'lease', '[]', '{}');
do $$ begin
  assert (select count(*) from public.accounts where source = 'openfeed'
      and owner_member_id = current_setting('test.alice')::uuid) = 2,
    'an empty read must not delete accounts';
end $$;

-- ── A member's own name for an account outlasts a sync ──────────────────────

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"71000000-0000-0000-0000-000000000001"}', true);
update public.accounts set name = 'Bills' where external_id = 'a' and source = 'openfeed';
select set_config('request.jwt.claims', '{"sub":"71000000-0000-0000-0000-000000000002"}', true);
update public.accounts set name = 'Not yours' where external_id = 'a' and source = 'openfeed';
reset role;
select lease_id as lease from public.claim_openfeed_connection(:'alice') \gset
select public.save_openfeed_accounts(:'alice', :'lease', '[
  {"external_id": "a", "name": "Alice''s ANZ Plus", "institution_name": "ANZ", "type": "transaction", "currency": "AUD", "balance_cents": null},
  {"external_id": "b", "name": "ANZ Plus Saver", "type": "savings", "currency": "AUD", "balance_cents": null}
]', '{ANZ}');
do $$ begin
  assert (select (name, source_name) = ('Bills', 'Alice''s ANZ Plus') from public.accounts
      where external_id = 'a' and source = 'openfeed'),
    'a renamed account should keep its name, which a co-member cannot change, and take the bank''s new one aside';
  assert (select (name, source_name) = ('ANZ Plus Saver', 'ANZ Plus Saver') from public.accounts
      where external_id = 'b' and source = 'openfeed'),
    'an account not renamed should follow the bank''s name';
  assert (select institution_name from public.accounts where external_id = 'a' and source = 'openfeed') = 'ANZ',
    'a sync should record the bank an account comes from';
end $$;

-- Restoring the bank's name follows it again.
update public.accounts set name = source_name where external_id = 'a' and source = 'openfeed';
select lease_id as lease from public.claim_openfeed_connection(:'alice') \gset
select public.save_openfeed_accounts(:'alice', :'lease', '[
  {"external_id": "a", "name": "Alice''s ANZ Everyday", "type": "transaction", "currency": "AUD", "balance_cents": null},
  {"external_id": "b", "name": "ANZ Saver", "type": "savings", "currency": "AUD", "balance_cents": null}
]', '{ANZ}');
do $$ begin
  assert (select name from public.accounts where external_id = 'a' and source = 'openfeed') = 'Alice''s ANZ Everyday',
    'an account given back the bank''s name should follow it';
  assert (select institution_name from public.accounts_with_balance where external_id = 'a' and source = 'openfeed') = 'ANZ',
    'a read naming no bank should keep the known one';
end $$;

-- ── Ending a sync that landed nothing ────────────────────────────────────────

update public.households set pay_account_id =
  (select id from public.accounts where external_id = 'a' and source = 'openfeed') where id = :'hid';
do $$
declare
  v_alice uuid := current_setting('test.alice')::uuid;
  v_lease uuid;
begin
  select lease_id into v_lease from public.claim_openfeed_connection(v_alice);
  perform public.end_openfeed_sync(v_alice, v_lease, 'failed');
  assert (select status from public.openfeed_connection where member_id = v_alice) = 'active',
    'a failed sync should leave the status';

  select lease_id into v_lease from public.claim_openfeed_connection(v_alice);
  perform public.end_openfeed_sync(v_alice, v_lease, 'paused');
  assert (select status from public.openfeed_connection where member_id = v_alice) = 'paused', 'should pause';

  select lease_id into v_lease from public.claim_openfeed_connection(v_alice);
  assert v_lease is not null, 'a paused connection should still be tried';
  perform public.end_openfeed_sync(v_alice, v_lease, 'token_refused');
  assert (select count(*) from public.accounts where source = 'openfeed' and owner_member_id = v_alice) = 2
    and not exists (select 1 from vault.secrets where name = 'openfeed_token:' || v_alice),
    'a refused token should be deleted, its accounts kept';
  assert not exists (select 1 from public.claim_openfeed_connection(v_alice)),
    'a connection needing reconnection must not be claimed';

  perform public.store_openfeed_connection(v_alice, 'token-4', 'grant-1');
  select lease_id into v_lease from public.claim_openfeed_connection(v_alice);
  perform public.end_openfeed_sync(v_alice, v_lease, 'revoked');
  assert (select status = 'needs_reconnect' and grant_id is null from public.openfeed_connection
      where member_id = v_alice), 'revocation should need reconnecting';
  assert not exists (select 1 from public.account_balance b join public.accounts a on a.id = b.account_id
      where a.source = 'openfeed' and a.owner_member_id = v_alice), 'revocation should delete every balance';
  assert (select array_agg(external_id) from public.accounts
      where source = 'openfeed' and owner_member_id = v_alice and deleted_from_source_at is not null) = '{a}',
    'revocation should keep only the account the plan uses, stamped';

  begin
    perform public.end_openfeed_sync(v_alice, gen_random_uuid(), 'other');
    raise exception 'FAIL: an unknown outcome was accepted';
  exception when check_violation then null;
  end;
end $$;

-- Reconnecting restores the kept account.
select public.store_openfeed_connection(:'alice', 'token-5', 'grant-2');
select lease_id as lease from public.claim_openfeed_connection(:'alice') \gset
select public.save_openfeed_accounts(:'alice', :'lease', '[
  {"external_id": "a", "name": "Alice''s ANZ Everyday", "type": "transaction", "currency": "AUD", "balance_cents": 300}
]', '{ANZ}');
do $$ begin
  assert (select a.deleted_from_source_at is null and b.balance_cents = 300
      from public.accounts a join public.account_balance b on b.account_id = a.id
      where a.external_id = 'a' and a.source = 'openfeed'), 'reconnecting should restore the account';
end $$;

-- ── Members read the status, never the grant, lease, attempts or tokens ──────

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"71000000-0000-0000-0000-000000000002"}', true);
do $$ begin
  assert (select count(member_id) from public.openfeed_connection) = 2,
    'a member should see their own and a co-member''s connection';
  begin
    perform grant_id from public.openfeed_connection;
    raise exception 'FAIL: authenticated read grant_id';
  exception when insufficient_privilege then null;
  end;
  begin
    perform lease_id from public.openfeed_connection;
    raise exception 'FAIL: authenticated read lease_id';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.openfeed_pending_connection;
    raise exception 'FAIL: authenticated read an attempt';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.openfeed_connection set status = 'active';
    raise exception 'FAIL: authenticated updated a connection';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.openfeed_connection;
    raise exception 'FAIL: authenticated deleted a connection';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.openfeed_connection (member_id) values (current_setting('test.bob')::uuid);
    raise exception 'FAIL: authenticated inserted a connection';
  exception when insufficient_privilege then null;
  end;
end $$;
select set_config('request.jwt.claims', '{"sub":"71000000-0000-0000-0000-000000000003"}', true);
do $$ begin
  assert (select count(member_id) from public.openfeed_connection) = 0,
    'another household must not see a connection';
end $$;
reset role;

do $$
declare
  f record;
begin
  for f in
    select p.oid, p.proname from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.proname like '%openfeed%'
  loop
    assert not has_function_privilege('authenticated', f.oid, 'execute')
      and not has_function_privilege('anon', f.oid, 'execute'),
      format('no client may execute %s', f.proname);
  end loop;
end $$;

-- ── Disconnecting returns what to revoke and deletes the rest ────────────────

set local role service_role;
do $$ begin
  assert (select (refresh_token, grant_id) = ('token-5', 'grant-2')
      from public.clear_openfeed_connection(current_setting('test.alice')::uuid)),
    'disconnecting should return the token and grant';
end $$;
reset role;
do $$ begin
  assert not exists (select 1 from public.openfeed_connection where member_id = current_setting('test.alice')::uuid)
    and not exists (select 1 from vault.secrets where name = 'openfeed_token:' || current_setting('test.alice')),
    'disconnecting should delete the connection and token';
  assert not exists (select 1 from public.account_balance b join public.accounts a on a.id = b.account_id
      where a.source = 'openfeed' and a.owner_member_id = current_setting('test.alice')::uuid),
    'disconnecting should delete every balance';
  assert exists (select 1 from vault.secrets where name = 'openfeed_token:' || current_setting('test.bob')),
    'a co-member''s token should be untouched';
end $$;

-- Deleting a member deletes their tokens.
select public.hold_openfeed_consent(:'bob', 'bob-held');
delete from public.members where id = :'bob';
do $$ begin
  assert not exists (select 1 from vault.secrets where name like 'openfeed\_%:' || current_setting('test.bob')),
    'deleting a member should delete their openfeed tokens';
end $$;

rollback;
