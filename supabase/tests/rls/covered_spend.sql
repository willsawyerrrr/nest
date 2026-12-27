-- Assertions for spending covered from a saver.
--
-- up-sync records Up's covers on a spending account through `record_up_covers`
-- (service_role only; `up_cover` is unreadable to members), and
-- `resolve_up_covers` pairs each with the newest uncovered purchase of the equal
-- and opposite amount created at or before it, an undo releasing the newest
-- cover of its amount from its saver. Pairing is idempotent, resolves a cover
-- read before its purchase once the purchase lands, ignores an account outside
-- the household, and a deleted cover is forgotten. A spend rule's account
-- condition matches a covered purchase on its saver, in `spend_resolution` and
-- `preview_spend_rule` alike, while the default still follows the real account.
--
-- Any failed assertion aborts the script (psql ON_ERROR_STOP). Wrapped in a
-- transaction and rolled back.

\set ON_ERROR_STOP on
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '93500000-0000-0000-0000-000000000001', 'authenticated', 'authenticated', 'cover-alice@example.com'),
  ('00000000-0000-0000-0000-000000000000', '93500000-0000-0000-0000-000000000002', 'authenticated', 'authenticated', 'cover-bob@example.com'),
  ('00000000-0000-0000-0000-000000000000', '93500000-0000-0000-0000-000000000003', 'authenticated', 'authenticated', 'cover-carol@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"93500000-0000-0000-0000-000000000001","email":"cover-alice@example.com"}', true);
select public.create_household('Cover Household', 'Alice') as hid \gset
select set_config('cs.hid', :'hid', false);
select id as amid from public.members where household_id = :'hid'::uuid \gset
select invite_code as code from public.create_invite_code() \gset

select set_config('request.jwt.claims', '{"sub":"93500000-0000-0000-0000-000000000002","email":"cover-bob@example.com"}', true);
select public.join_household(:'code', 'Bob');

select set_config('request.jwt.claims', '{"sub":"93500000-0000-0000-0000-000000000003","email":"cover-carol@example.com"}', true);
select public.create_household('Carol Household', 'Carol') as chid \gset
select set_config('cs.chid', :'chid', false);

reset role;

insert into public.accounts (household_id, owner_member_id, name, type, source, external_id) values
  (:'hid', null, '2Up Spending', 'transaction', 'up', 'cs-joint'),
  (:'hid', :'amid', 'Holidays', 'savings', 'up', 'cs-alice-saver'),
  (:'chid', null, 'Carol Spending', 'transaction', 'up', 'cs-carol');
select set_config('cs.joint', (select id::text from public.accounts where external_id = 'cs-joint'), false);
select set_config('cs.saver', (select id::text from public.accounts where external_id = 'cs-alice-saver'), false);
select set_config('cs.carol', (select id::text from public.accounts where external_id = 'cs-carol'), false);

insert into public.budget_line (household_id, line_group, name, amount_cents, frequency, starts_on) values
  (:'hid', 'wants', 'Holiday spend', 100_00, 'monthly', '2026-01-01'),
  (:'hid', 'discretionary', 'Discretionary spend', 100_00, 'fortnightly', '2026-01-01');
select set_config('cs.holiday', (select id::text from public.budget_line where name = 'Holiday spend'), false);
select set_config('cs.disc', (select id::text from public.budget_line where name = 'Discretionary spend'), false);

insert into public.transactions
  (household_id, account_id, posted_at, amount_cents, description, kind, status, source, external_id, external_category)
  values
  (:'hid', current_setting('cs.joint')::uuid, '2026-10-01T01:00:00Z', -30_00, 'Qantas', 'expense', 'settled', 'up', 'cs-p1', 'travel'),
  (:'hid', current_setting('cs.joint')::uuid, '2026-10-02T01:00:00Z', -30_00, 'Qantas', 'expense', 'settled', 'up', 'cs-p2', 'travel'),
  (:'hid', current_setting('cs.joint')::uuid, '2026-10-02T02:00:00Z', -30_00, 'Qantas', 'expense', 'settled', 'up', 'cs-later', 'travel'),
  (:'hid', current_setting('cs.joint')::uuid, '2026-10-03T01:00:00Z', -12_00, 'Uber', 'expense', 'settled', 'up', 'cs-uber', 'taxis-and-share-cars'),
  (:'chid', current_setting('cs.carol')::uuid, '2026-10-02T01:00:00Z', -30_00, 'Qantas', 'expense', 'settled', 'up', 'cs-carol-p', 'travel');

create temp view covered as
  select external_id, covered_from_account_id from public.transactions where external_id like 'cs-%';
grant select on covered to service_role, authenticated;
create temp view covers as select external_id, transaction_id from public.up_cover;
grant select on covers to service_role;

-- ── Members can neither read covers nor record them ───────────────────────────

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"93500000-0000-0000-0000-000000000001","email":"cover-alice@example.com"}', true);
do $$ begin
  begin
    perform 1 from public.up_cover;
    raise exception 'members must not read up_cover';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.record_up_covers(current_setting('cs.hid')::uuid, current_setting('cs.joint')::uuid, '[]');
    raise exception 'members must not record covers';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.resolve_up_covers(current_setting('cs.joint')::uuid);
    raise exception 'members must not resolve covers';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- ── Pairing ───────────────────────────────────────────────────────────────────

set local role service_role;
do $$
declare
  v_saver uuid := current_setting('cs.saver')::uuid;
  v_cover jsonb := jsonb_build_object('external_id', 'cs-c1', 'from_external_account_id', 'cs-alice-saver',
    'amount_cents', 30_00, 'posted_at', '2026-10-02T01:05:00Z');
begin
  perform public.record_up_covers(current_setting('cs.hid')::uuid, current_setting('cs.joint')::uuid, jsonb_build_array(v_cover));
  assert (select covered_from_account_id from covered where external_id = 'cs-p2') = v_saver,
    'a cover takes the newest purchase of its amount created at or before it';
  assert (select count(*) from covered where covered_from_account_id is not null) = 1, 'and only that one';

  perform public.record_up_covers(current_setting('cs.hid')::uuid, current_setting('cs.joint')::uuid, jsonb_build_array(v_cover));
  assert (select array_agg(external_id) from covered where covered_from_account_id is not null) = array['cs-p2'],
    'reading a cover again changes nothing';

  perform public.record_up_covers(current_setting('cs.hid')::uuid, current_setting('cs.joint')::uuid, jsonb_build_array(
    jsonb_build_object('external_id', 'cs-c2', 'from_external_account_id', 'cs-alice-saver',
      'amount_cents', 30_00, 'posted_at', '2026-10-02T01:10:00Z')));
  assert (select array_agg(external_id order by external_id) from covered where covered_from_account_id = v_saver) = array['cs-p1', 'cs-p2'],
    'a second cover takes the newest purchase no cover holds';

  perform public.record_up_covers(current_setting('cs.hid')::uuid, current_setting('cs.joint')::uuid, jsonb_build_array(
    jsonb_build_object('external_id', 'cs-u1', 'from_external_account_id', 'cs-alice-saver',
      'amount_cents', -30_00, 'posted_at', '2026-10-02T01:15:00Z')));
  assert (select array_agg(external_id) from covered where covered_from_account_id is not null) = array['cs-p2'],
    'an undo releases the newest cover of its amount from its saver';
  assert (select transaction_id from covers where external_id = 'cs-u1')
    = (select id from public.transactions where external_id = 'cs-p1'), 'the undo names what it uncovered';

  -- Read before its purchase lands.
  perform public.record_up_covers(current_setting('cs.hid')::uuid, current_setting('cs.joint')::uuid, jsonb_build_array(
    jsonb_build_object('external_id', 'cs-c3', 'from_external_account_id', 'cs-alice-saver',
      'amount_cents', 45_00, 'posted_at', '2026-10-04T01:01:00Z')));
  assert (select transaction_id from covers where external_id = 'cs-c3') is null, 'a cover with no purchase yet waits';
  perform public.sync_up_transactions(current_setting('cs.hid')::uuid, jsonb_build_array(jsonb_build_object(
    'account_id', current_setting('cs.joint'), 'member_id', null, 'external_id', 'cs-p4',
    'external_category', 'travel', 'external_parent_category', 'transport', 'is_categorizable', true,
    'transaction_type', 'Purchase', 'deep_link_url', 'up://transaction/cs-p4', 'up_message', null,
    'up_note', null, 'performing_customer_name', null, 'posted_at', '2026-10-04T01:00:00Z',
    'amount_cents', -45_00, 'description', 'Airbnb', 'kind', 'expense', 'status', 'settled')));
  perform public.record_up_covers(current_setting('cs.hid')::uuid, current_setting('cs.joint')::uuid, '[]');
  assert (select covered_from_account_id from covered where external_id = 'cs-p4') = v_saver,
    'the purchase is covered once it lands';

  -- Another household's account is ignored.
  perform public.record_up_covers(current_setting('cs.hid')::uuid, current_setting('cs.carol')::uuid, jsonb_build_array(
    jsonb_build_object('external_id', 'cs-c-carol', 'from_external_account_id', 'cs-alice-saver',
      'amount_cents', 30_00, 'posted_at', '2026-10-02T01:05:00Z')));
  assert not exists (select 1 from covers where external_id = 'cs-c-carol'), 'a foreign account records nothing';
  assert (select covered_from_account_id from covered where external_id = 'cs-carol-p') is null, 'and covers nothing';

  -- Each household records its own copy of a joint account's cover.
  perform public.record_up_covers(current_setting('cs.chid')::uuid, current_setting('cs.carol')::uuid, jsonb_build_array(
    jsonb_build_object('external_id', 'cs-c1', 'from_external_account_id', 'cs-alice-saver',
      'amount_cents', 30_00, 'posted_at', '2026-10-02T01:05:00Z')));
  assert (select count(*) from covers where external_id = 'cs-c1') = 2, 'both households hold the cover';
  assert (select covered_from_account_id from covered where external_id = 'cs-carol-p') is null,
    'a saver in another household covers nothing here';
  perform public.delete_up_transactions(current_setting('cs.chid')::uuid, array['cs-c1']);
  assert (select count(*) from covers where external_id = 'cs-c1') = 1, 'the other household keeps its copy';
end $$;
reset role;

-- ── Spend rules match a covered purchase on its saver ─────────────────────────

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"93500000-0000-0000-0000-000000000001","email":"cover-alice@example.com"}', true);
do $$
declare
  r record;
  v_moved uuid[];
begin
  perform public.set_household_default_budget_line(current_setting('cs.disc')::uuid, '2026-01-01');

  select array_agg(transaction_id order by transaction_id) into v_moved
    from public.preview_spend_rule(p_target_kind => 'budget_line', p_budget_line_id => current_setting('cs.holiday')::uuid,
      p_description_pattern => 'qantas', p_account_ids => array[current_setting('cs.saver')::uuid], p_apply_from => '2026-09-01');
  assert v_moved = array[(select id from public.transactions where external_id = 'cs-p2')],
    'the preview moves only the covered purchase';

  perform public.create_spend_rule('budget_line', current_setting('cs.holiday')::uuid,
    p_description_pattern => 'qantas', p_account_ids => array[current_setting('cs.saver')::uuid], p_apply_from => '2026-09-01');

  select * into r from public.spend_resolution(p_transaction_ids => array[(select id from public.transactions where external_id = 'cs-p2')]);
  assert r.reason = 'rule' and r.budget_line_id = current_setting('cs.holiday')::uuid,
    'a covered purchase matches a rule on its saver';
  select * into r from public.spend_resolution(p_transaction_ids => array[(select id from public.transactions where external_id = 'cs-p1')]);
  assert r.reason = 'default' and r.budget_line_id = current_setting('cs.disc')::uuid,
    'an uncovered purchase does not';
  select * into r from public.spend_resolution(p_transaction_ids => array[(select id from public.transactions where external_id = 'cs-p4')]);
  assert r.reason = 'default' and r.target_kind = 'budget_line' and r.budget_line_id = current_setting('cs.disc')::uuid,
    'the default follows the real account, not the saver''s owner';
end $$;

select set_config('request.jwt.claims', '{"sub":"93500000-0000-0000-0000-000000000002","email":"cover-bob@example.com"}', true);
do $$
declare r record;
begin
  select * into r from public.spend_resolution(p_transaction_ids => array[(select id from public.transactions where external_id = 'cs-p2')]);
  assert r.reason = 'rule' and r.budget_line_id = current_setting('cs.holiday')::uuid,
    'a joint covered purchase resolves the same for the co-member';
end $$;
reset role;

-- ── Deleting a cover forgets it ───────────────────────────────────────────────

set local role service_role;
do $$ begin
  perform public.delete_up_transactions(current_setting('cs.hid')::uuid, array['cs-c3']);
  assert not exists (select 1 from covers where external_id = 'cs-c3'), 'the cover is deleted';
  assert (select covered_from_account_id from covered where external_id = 'cs-p4') is null, 'and its purchase uncovered';

  perform public.delete_up_transactions(current_setting('cs.hid')::uuid, array['cs-p2']);
  assert (select transaction_id from covers where external_id = 'cs-c1')
    = (select id from public.transactions where external_id = 'cs-p1'), 'a deleted purchase''s cover is replayed onto the next one';
  assert not exists (select 1 from covered where covered_from_account_id is not null), 'which the undo then releases';
end $$;
reset role;

rollback;
