-- Assertions for renaming a household: a member renames their own household, a
-- blank or overlong name is refused, and a user outside the household cannot
-- rename it.
--
-- Any failed assertion aborts the script (psql ON_ERROR_STOP). Wrapped in a
-- transaction and rolled back.

\set ON_ERROR_STOP on
begin;

insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', '48000000-0000-0000-0000-000000000001', 'authenticated', 'authenticated', 'name-alice@example.com'),
  ('00000000-0000-0000-0000-000000000000', '48000000-0000-0000-0000-000000000002', 'authenticated', 'authenticated', 'name-mallory@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"48000000-0000-0000-0000-000000000002","email":"name-mallory@example.com"}', true);
select public.create_household('Elsewhere', 'Mallory');
select set_config('request.jwt.claims', '{"sub":"48000000-0000-0000-0000-000000000001","email":"name-alice@example.com"}', true);
select public.create_household('Home', 'Alice') as hid \gset
select set_config('hn.hid', :'hid', false);

-- A member renames their household.
update public.households set name = 'The Burrow' where id = :'hid';
do $$ begin
  assert (select name from public.households where id = current_setting('hn.hid')::uuid) = 'The Burrow',
    'a member renames their household';
end $$;

-- A blank name is refused.
do $$ begin
  update public.households set name = '   ' where id = current_setting('hn.hid')::uuid;
  assert false, 'a blank name is refused';
exception when check_violation then null;
end $$;

-- A name over 100 characters is refused; exactly 100 is kept.
do $$ begin
  update public.households set name = repeat('a', 101) where id = current_setting('hn.hid')::uuid;
  assert false, 'a name over 100 characters is refused';
exception when check_violation then null;
end $$;
update public.households set name = repeat('a', 100) where id = :'hid';

-- A user outside the household renames nothing.
select set_config('request.jwt.claims', '{"sub":"48000000-0000-0000-0000-000000000002","email":"name-mallory@example.com"}', true);
update public.households set name = 'Taken' where id = :'hid';
reset role;
do $$ begin
  assert (select name from public.households where id = current_setting('hn.hid')::uuid) = repeat('a', 100),
    'a user outside the household cannot rename it';
end $$;

rollback;
